import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import type { Db } from "./db.ts";

const MAX_AGE = 30 * 86400000;
const LIMIT = 128;

// This server has one personal library. Keep only the validated proposal, never
// the image, input, API credentials or provider transcript. The lookup ID and
// AES key are separate halves of a domain-separated digest. The same submitted
// pixels and name are needed again to read a row. This is not a substitute for
// access control: public photos and names can also be known to others.
function identity(model: string, dish: string, jpeg: string) {
  const name = dish.normalize("NFC").toLowerCase().trim().replace(/\s+/gu," ")
    .replace(/\bbruine[ -]?bonen[ -]?soep\b/g, "bruinebonensoep");
  const digest = createHash("sha512").update(JSON.stringify(["glidepath/photo-recipe/v1", model, name]))
    .update(Buffer.from(jpeg,"base64")).digest();
  return { id:digest.subarray(0,32), key:digest.subarray(32) };
}

export function photoRecipeCache(db: Db) {
  let generation = 0;
  const expire = db.prepare("DELETE FROM photo_recipe_cache WHERE created_at <= ? OR created_at > ?");
  const prune = (now:number) => expire.run(now-MAX_AGE, now);
  prune(Date.now());
  function clear() {
    generation++;
    db.exec("DELETE FROM photo_recipe_cache");
  }
  function entry(model:string, dish:string, jpeg:string, now:number) {
    const {id,key} = identity(model,dish,jpeg);
    const started = generation;
    function read(): Record<string,unknown> | undefined {
      prune(now);
      const row = db.prepare("SELECT packet FROM photo_recipe_cache WHERE fingerprint=?").get(id);
      if (!row) return;
      try {
        const bytes = Buffer.from(row.packet as Uint8Array);
        const decoder = createDecipheriv("aes-256-gcm",key,bytes.subarray(0,12));
        decoder.setAuthTag(bytes.subarray(12,28));
        return JSON.parse(Buffer.concat([decoder.update(bytes.subarray(28)),decoder.final()]).toString("utf8"));
      } catch {
        db.prepare("DELETE FROM photo_recipe_cache WHERE fingerprint=?").run(id);
        return;
      }
    }
    function write(result: Record<string,unknown>) {
      if (started !== generation) return;
      const iv = randomBytes(12);
      const encoder = createCipheriv("aes-256-gcm",key,iv);
      const bytes = Buffer.concat([encoder.update(JSON.stringify(result),"utf8"),encoder.final()]);
      db.prepare("INSERT OR REPLACE INTO photo_recipe_cache(fingerprint,created_at,packet) VALUES (?,?,?)")
        .run(id,now,Buffer.concat([iv,encoder.getAuthTag(),bytes]));
      db.prepare(`DELETE FROM photo_recipe_cache WHERE rowid IN
        (SELECT rowid FROM photo_recipe_cache ORDER BY created_at DESC, rowid DESC LIMIT -1 OFFSET ?)`).run(LIMIT);
    }
    return {read,write};
  }
  return {entry,clear};
}
