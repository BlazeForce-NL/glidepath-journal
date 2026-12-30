import { randomUUID } from "node:crypto";
import { inTransaction, type Db } from "./db.ts";
import { deleteEntry } from "./logbook.ts";
import { markBasalDeleted } from "./basal-schedule.ts";
import { RefDataError } from "./reference.ts";

const stale = () => new RefDataError("moment_changed", 409);
const undoWindow = 30_000;

export function logVersion(db: Db, id: number) {
  return db.prepare(`SELECT l.updated_at AS version, w.id AS workoutLink, b.status AS basalStatus
    FROM log_entry l LEFT JOIN workout_link w ON w.log_entry_id=l.id
    LEFT JOIN basal_day b ON b.log_entry_id=l.id WHERE l.id=?`).get(id);
}

export function checkLogVersion(db: Db, id: number, body: Record<string, unknown>) {
  const v = logVersion(db, id);
  if (!v || v.version !== body.version || v.workoutLink !== (body.workoutLink ?? null) ||
      v.basalStatus !== (body.basalStatus ?? null)) throw stale();
}

export function checkJournalVersion(db: Db, id: number, version: unknown) {
  const row = db.prepare(`SELECT COALESCE(updated_at,created_at) AS version FROM journal_entry
     WHERE id=? AND deleted_at IS NULL`).get(id);
  if (!row || row.version !== version) throw stale();
}

// Restore the exact captured row, including historical recipe snapshots. Only
// values read by the server can be restored. Nothing goes into local storage.
function remove(db: Db, id: number, body: Record<string, unknown>, at: number) {
  return inTransaction(db, () => {
    checkLogVersion(db, id, body);
    const entry = db.prepare("SELECT * FROM log_entry WHERE id=?").get(id)!;
    const link = db.prepare("SELECT * FROM workout_link WHERE log_entry_id=?").get(id);
    const notes = link ? db.prepare("SELECT * FROM workout_link_note WHERE link_id=? ORDER BY libre_record_id").all(link.id!) : [];
    const basal = db.prepare("SELECT * FROM basal_day WHERE log_entry_id=?").get(id);
    // Keep an independent watch + Libre association intact when only the
    // handwritten part is removed. Otherwise the FK releases the sources.
    const retained = !!(link?.activity_id && link.libre_record_id);
    if (retained) db.prepare("UPDATE workout_link SET log_entry_id=NULL WHERE id=?").run(link!.id!);
    const meal=db.prepare("SELECT * FROM meal_context WHERE meal_id=?").get(id);
    const doses=db.prepare("SELECT * FROM meal_injection WHERE meal_id=? OR injection_id=?").all(id,id);
    const run=db.prepare("SELECT * FROM trial_run WHERE log_entry_id=?").get(id);
    const rating=db.prepare("SELECT * FROM meal_rating WHERE log_entry_id=?").get(id);
    markBasalDeleted(db, id, at);
    deleteEntry(db, id);
    return { entry, link, notes, basal, retained, at, id, meal, doses, run, rating };
  });
}

type Removal = ReturnType<typeof remove>;

function restore(db: Db, snapshot: Removal, now: number) {
  const { entry, link, notes, basal, retained, at, id } = snapshot;
  inTransaction(db, () => {
    // SQLite can reuse the last id. Never overwrite another entry, day or link.
    if (db.prepare("SELECT 1 FROM log_entry WHERE id=?").get(id)) throw stale();
    const keepId = retained ? link!.id! : -1;
    if (entry.libre_record_id && db.prepare(`SELECT 1 FROM workout_link WHERE libre_record_id=? AND id<>?
        UNION ALL SELECT 1 FROM workout_link_note WHERE libre_record_id=? AND link_id<>?`)
        .get(entry.libre_record_id, keepId, entry.libre_record_id, keepId)) throw stale();
    const columns = Object.keys(entry);
    db.prepare(`INSERT INTO log_entry (${columns.join(",")}) VALUES (${columns.map(() => "?").join(",")})`)
      .run(...columns.map(name => name === "updated_at" ? now : entry[name]!));
    if (basal && !db.prepare(`UPDATE basal_day SET status=?,log_entry_id=?,updated_at=?
          WHERE date=? AND log_entry_id IS NULL AND updated_at=? AND status='skipped'`)
        .run(basal.status!, id, now, basal.date!, at).changes) throw stale();
    const meal=snapshot.meal;
    if(meal)db.prepare("INSERT INTO meal_context VALUES(?,?,?,?)").run(id,meal.context!,meal.main_utc!,meal.no_bolus!);
    for(const d of snapshot.doses){
      if(d.injection_id===id){
        if(d.meal_id && db.prepare("SELECT 1 FROM meal_context WHERE meal_id=? AND no_bolus=1").get(d.meal_id)) throw stale();
        db.prepare("INSERT INTO meal_injection VALUES(?,?,?,?,?,?)")
          .run(id,d.meal_id!,d.context!,d.anchor!,d.agreement_id!,d.agreement_version!);
      }else if(!db.prepare("UPDATE meal_injection SET meal_id=? WHERE injection_id=? AND meal_id IS NULL").run(id,d.injection_id!).changes)throw stale();
    }
    const rating=snapshot.rating;
    if(rating)db.prepare("INSERT INTO meal_rating(log_entry_id,score,complaints_json,updated_at) VALUES(?,?,?,?)").run(id,rating.score!,rating.complaints_json!,now);
    // The experiment may have been closed or deleted meanwhile; the meal itself is still restored.
    const run=snapshot.run;
    if(run && db.prepare("SELECT 1 FROM trial WHERE id=? AND closed_at IS NULL").get(run.trial_id!))
      db.prepare("INSERT INTO trial_run(id,trial_id,log_entry_id,planned,variant,excluded,created_at) VALUES(?,?,?,?,?,?,?)")
        .run(run.id!,run.trial_id!,id,run.planned!,run.variant!,run.excluded!,run.created_at!);
    if (!link) return;
    if (retained) {
      if (!db.prepare(`UPDATE workout_link SET log_entry_id=? WHERE id=? AND log_entry_id IS NULL
          AND activity_id=? AND libre_record_id=? AND start_utc=?`)
        .run(id, link.id!, link.activity_id!, link.libre_record_id!, link.start_utc!).changes) throw stale();
    } else {
      for (const source of [link.libre_record_id, ...notes.map(n => n.libre_record_id)]) {
        if (source && db.prepare(`SELECT 1 FROM log_entry WHERE libre_record_id=?
           UNION ALL SELECT 1 FROM workout_link WHERE libre_record_id=?
           UNION ALL SELECT 1 FROM workout_link_note WHERE libre_record_id=?`).get(source,source,source)) throw stale();
      }
      db.prepare(`INSERT INTO workout_link(id,activity_id,log_entry_id,libre_record_id,start_utc)
        VALUES (?,?,?,?,?)`).run(link.id!,link.activity_id!,id,link.libre_record_id!,link.start_utc!);
      for (const n of notes) db.prepare("INSERT INTO workout_link_note(libre_record_id,link_id) VALUES (?,?)").run(n.libre_record_id!, link.id!);
    }
  });
}

/** Short-lived, one-use undo, local to this database and server process.
 * A privacy purge must also invalidate any pending restores. */
export function createLogRemoval(db: Db) {
  const pending = new Map<string, Removal>();
  return {
    remove(id: number, body: Record<string, unknown>, now = Date.now()) {
      if (pending.size >= 64) throw new RefDataError("too_many_removals", 429);
      const token = randomUUID();
      pending.set(token, remove(db, id, body, now));
      setTimeout(() => pending.delete(token), undoWindow + 5_000).unref();
      return { ok:true, undo:token };
    },
    restore(id: number, token: unknown, now = Date.now()) {
      if (typeof token !== "string") throw stale();
      const saved = pending.get(token);
      if (!saved || saved.id !== id || now - saved.at > undoWindow + 5_000) throw stale();
      try { restore(db, saved, now); }
      catch (err) {
        if (err instanceof Error && /constraint/i.test(err.message)) throw stale();
        throw err;
      }
      pending.delete(token);
      return { ok:true };
    },
    clear() { pending.clear(); },
  };
}
