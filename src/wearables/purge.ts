import { inTransaction, type Db } from "../db.ts";
import { removeWatchFile } from "./files.ts";
import { PROVIDERS, type Provider } from "./providers.ts";
import { resolveWatches } from "./resolve.ts";

/**
 * Removes everything one brand delivered, after the owner typed its name (docs/garmin.md). Other brands, own
 * notes and choices stay; a training that was hidden as a copy counts again. Copies in backups stay until those expire.
 */
export function purgeProvider(db: Db, tz: string, rawDir: string, provider: Provider): Record<string, number> {
  // Suunto also has original import files; removing those goes per period on the Data screen.
  if (provider === "suunto") throw new Error("not supported for this brand");
  const removed: Record<string, number> = {};
  const files = inTransaction(db, () => {
    const run = (name: string, sql: string, ...args: string[]) => { removed[name] = (removed[name] ?? 0) + Number(db.prepare(sql).run(...args).changes); };
    const own = "SELECT id FROM activity_all WHERE provider=?";
    const names = (db.prepare(`SELECT file_name f FROM activity_file WHERE file_name IS NOT NULL AND activity_id IN (${own})`).all(provider) as { f: string }[]).map((r) => r.f);
    for (const t of ["workout_link", "hr_sample", "activity_stream", "activity_file"]) run(t, `DELETE FROM ${t} WHERE activity_id IN (${own})`, provider);
    for (const t of ["activity", "sleep_session", "daily_wellness", "wellness_hour", "wellness_hr_sample", "watch_sample"]) run(t, `DELETE FROM ${t}_all WHERE provider=?`, provider);
    for (const t of ["wearable_metric", "wearable_sample", "wearable_dataset", "watch_choice"]) run(t, `DELETE FROM ${t} WHERE provider=?`, provider);
    db.prepare("DELETE FROM journal_revision WHERE entry_id IN (SELECT id FROM journal_entry WHERE source=?)").run(provider);
    run("journal_entry", "DELETE FROM journal_entry WHERE source=?", provider);
    for (const type of PROVIDERS[provider].imports) {
      run("source_record", "DELETE FROM source_record WHERE source_type=?", type);
      run("import_job", "DELETE FROM import_job WHERE source_type=?", type);
    }
    db.exec("DELETE FROM watch_day");
    for (const t of ["sleep_session", "daily_wellness", "wellness_hour", "wellness_hr_sample", "watch_sample"]) db.exec(`UPDATE ${t}_all SET active=1 WHERE active=0`);
    db.exec("UPDATE activity_all SET duplicate_of=NULL WHERE duplicate_of IS NOT NULL");
    resolveWatches(db, tz);
    return names;
  });
  for (const f of files) removeWatchFile(rawDir, f);
  return removed;
}
