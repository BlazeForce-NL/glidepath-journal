import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { loadConfig } from "./config.ts";
import { openDb } from "./db.ts";
import { verifyBackup } from "./backup.ts";
import { importFile } from "./importers/index.ts";
import { createLluClient, importLluGraph } from "./importers/librelinkup.ts";

const USAGE = `Usage:
  glidepath import <file> [<file> ...]   Import LibreView CSV or Suunto workout JSON files
  glidepath backup <target.db>           Write a consistent copy of the database (encrypt it afterwards)
  glidepath verify-backup <copy.db> [rawDir] [manifest]
                                         Check a database copy and that every raw export it references is present
                                         with the right SHA-256; optionally write a sha256sum manifest. Exit 1 on any problem.
  glidepath stats                        Show record counts
  glidepath llu-poll                     Fetch LibreLinkUp once (needs GLIDEPATH_LLU_* env) and import new readings`;

async function lluPoll(): Promise<number> {
  const cfg = loadConfig();
  if (!cfg.llu) {
    console.error("Set GLIDEPATH_LLU_EMAIL and GLIDEPATH_LLU_PASSWORD first");
    return 2;
  }
  const db = openDb(cfg.dbPath);
  try {
    const client = createLluClient(cfg.llu);
    const r = importLluGraph(db, await client.fetchGraph(), cfg.rawDir, cfg.timeZone);
    console.log(`librelinkup (region ${client.region}): ${r.rowsNew} new, ${r.rowsDuplicate} known, ${r.rowsRejected} rejected`);
    return 0;
  } catch (err) {
    console.error(`librelinkup failed: ${(err as Error).message}`);
    return 1;
  } finally {
    db.close();
  }
}

function main(argv: string[]): number {
  const [cmd, ...args] = argv;
  const cfg = loadConfig();

  if (cmd === "import") {
    if (args.length === 0) {
      console.error(USAGE);
      return 2;
    }
    const db = openDb(cfg.dbPath);
    let failed = 0;
    for (const file of args) {
      try {
        const s = importFile(db, resolve(file), { rawDir: cfg.rawDir, timeZone: cfg.timeZone });
        // Counts and line numbers only; no health values are printed.
        console.log(
          `${s.fileName}: ${s.sourceType}, job ${s.jobId}, ${s.status}. ` +
            `rows ${s.rowsTotal}, new ${s.rowsNew}, duplicate ${s.rowsDuplicate}, rejected ${s.rowsRejected}`,
        );
        const r = s.report as { rejected?: { line: number; reason: string }[]; warnings?: { line: number; reason: string }[] };
        for (const x of r.rejected ?? []) console.log(`  rejected line ${x.line}: ${x.reason}`);
        for (const x of r.warnings ?? []) console.log(`  warning line ${x.line}: ${x.reason}`);
      } catch (err) {
        failed++;
        console.error(`${file}: import failed: ${(err as Error).message}`);
      }
    }
    db.close();
    return failed > 0 ? 1 : 0;
  }

  if (cmd === "backup") {
    const target = args[0];
    if (!target) {
      console.error(USAGE);
      return 2;
    }
    mkdirSync(dirname(resolve(target)), { recursive: true });
    const db = openDb(cfg.dbPath);
    // VACUUM INTO produces a consistent, compacted copy while the app keeps running.
    db.prepare("VACUUM INTO ?").run(resolve(target));
    db.close();
    console.log(`Backup written to ${target}`);
    return 0;
  }

  if (cmd === "verify-backup") {
    const [copy, rawDir = cfg.rawDir, manifest] = args;
    if (!copy) {
      console.error(USAGE);
      return 2;
    }
    const r = verifyBackup(resolve(copy), resolve(rawDir));
    if (manifest) writeFileSync(manifest, r.manifest.join("\n") + (r.manifest.length ? "\n" : ""), { mode: 0o600 });
    for (const p of r.problems) console.error(`backup problem: ${p}`);
    console.log(`verify-backup: integrity ${r.integrity}, raw files ok ${r.rawFiles}, problems ${r.problems.length}`);
    return r.ok ? 0 : 1;
  }

  if (cmd === "stats") {
    const db = openDb(cfg.dbPath);
    for (const table of ["import_job", "source_record", "glucose_reading", "activity", "hr_sample"]) {
      const { n } = db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number };
      console.log(`${table}: ${n}`);
    }
    db.close();
    return 0;
  }

  console.error(USAGE);
  return cmd ? 2 : 0;
}

if (process.argv[2] === "llu-poll") process.exitCode = await lluPoll();
else process.exitCode = main(process.argv.slice(2));
