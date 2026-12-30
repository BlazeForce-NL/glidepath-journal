import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { DatabaseSync } from "node:sqlite";

/**
 * Backup verification (review GP-026). A backup only counts when the database copy is intact and
 * every raw export it references is present with the same SHA-256, so the data can be rebuilt from
 * the originals after a restore. Prints no health values: only counts, file names and hashes.
 */
export interface BackupCheck {
  ok: boolean;
  integrity: string;
  rawFiles: number;
  problems: string[];
  /** "sha256  file" lines (sha256sum -c format), relative to the raw folder. */
  manifest: string[];
}

export function verifyBackup(dbPath: string, rawDir: string): BackupCheck {
  const problems: string[] = [];
  const db = new DatabaseSync(dbPath, { readOnly: true });
  let integrity = "unknown";
  const manifest: string[] = [];
  try {
    integrity = (db.prepare("PRAGMA integrity_check").get() as { integrity_check: string }).integrity_check;
    if (integrity !== "ok") problems.push(`integrity_check: ${integrity}`);
    // Files removed on purpose (deleting a period for good) are not expected in the backup.
    const deliberate = (db.prepare("SELECT 1 FROM pragma_table_info('import_job') WHERE name = 'raw_deleted_at'").get() !== undefined)
      ? "WHERE raw_deleted_at IS NULL" : "";
    const jobs = db.prepare(`SELECT DISTINCT raw_path AS p, file_sha256 AS sha FROM import_job ${deliberate} ORDER BY id`).all() as { p: string; sha: string }[];
    for (const j of jobs) {
      const name = basename(j.p);
      const file = join(rawDir, name);
      if (!existsSync(file)) {
        problems.push(`missing raw file ${name}`);
        continue;
      }
      const actual = createHash("sha256").update(readFileSync(file)).digest("hex");
      if (actual !== j.sha) problems.push(`hash mismatch for ${name}`);
      else manifest.push(`${actual}  ${name}`);
    }
    return { ok: problems.length === 0, integrity, rawFiles: manifest.length, problems, manifest };
  } finally {
    db.close();
  }
}
