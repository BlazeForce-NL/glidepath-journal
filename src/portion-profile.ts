import { randomUUID } from "node:crypto";
import type { Db } from "./db.ts";
import { recipeLink } from "./meal-ai.ts";
import { SettingsError } from "./settings.ts";

type Vessel = {
  id: string; kind: string; name: string; diameter: number; capacity: number | null; preferred: boolean;
};
type Series = { id: string; source: string; title: string; vessel: string; fill: string; grams: number[] };
type Profile = { vessels: Vessel[]; weights: Series[] };

const types = ["bowl", "plate", "glass"];
const key = "portionProfile";
const between = (v: unknown, min: number, max: number): v is number =>
  typeof v === "number" && Number.isInteger(v) && v >= min && v <= max;
function invalid(): never { throw new SettingsError("invalid portion profile"); }

export function portionProfile(db: Db): Profile {
  const row = db.prepare("SELECT value_json FROM app_setting WHERE key=?").get(key);
  return row ? JSON.parse(String(row.value_json)) : { vessels: [], weights: [] };
}

// Mutate one item at a time in the single-user store. Never infer a measurement
// from a meal save, a provider response or a previously suggested portion.
export function changePortionProfile(db: Db, input: Record<string, unknown>, now = Date.now()): Profile {
  const p = portionProfile(db);
  const fields = (...names: string[]) => {
    if (Object.keys(input).length !== names.length + 1 || names.some(k => !Object.hasOwn(input,k))) invalid();
  };
  const { action, id, kind, name, diameter, capacity, preferred, vessel, fill, source, title, grams } = input;
  switch (action) {
    case "save": {
      fields("id", "kind", "name", "diameter", "capacity", "preferred");
      if (typeof name !== "string" || !name.trim() || name.length > 40 || /[\u0000-\u001f]/u.test(name) ||
          typeof kind !== "string" || !types.includes(kind) || typeof preferred !== "boolean" ||
          typeof diameter !== "number" || !between(diameter * 10, kind === "plate" ? 150 : 30, 400) ||
          (kind === "plate" ? capacity !== null : !between(capacity, 30, 3000))) invalid();
      const old = p.vessels.find(v => v.id === id);
      if (!old && (id !== null || p.vessels.length >= 20)) invalid();
      if (old && (old.kind !== kind || old.diameter !== diameter || old.capacity !== capacity)) {
        // A physically different vessel must not inherit calibration. Keep old
        // samples until the user explicitly forgets them or removes the item.
        if (p.weights.some(w => w.vessel === old.id)) invalid();
      }
      if (preferred) for (const v of p.vessels) if (v.kind === kind) v.preferred = false;
      const item: Vessel = { id: old?.id ?? randomUUID(), kind, name:name.trim(), diameter, capacity: typeof capacity === "number" ? capacity : null, preferred };
      if (old) Object.assign(old, item);
      else p.vessels.push(item);
      break;
    }
    case "remove": {
      fields("id");
      if (!p.vessels.some(v => v.id === id)) invalid();
      p.vessels = p.vessels.filter(v => v.id !== id);
      p.weights = p.weights.filter(w => w.vessel !== id);
      break;
    }
    case "weigh": {
      fields("source", "title", "vessel", "fill", "grams");
      if (typeof source !== "string" || recipeLink(source) !== source ||
          typeof title !== "string" || !title.trim() || title.length > 90 ||
          typeof vessel !== "string" || (!types.includes(vessel) && !p.vessels.some(v => v.id === vessel)) ||
          typeof fill !== "string" || !["light","regular","full","unknown"].includes(fill) ||
          !between(grams,1,5000)) invalid();
      const old = p.weights.find(w => w.source === source && w.vessel === vessel && w.fill === fill);
      const item = old ?? { id:randomUUID(), source, title:title.trim(), vessel, fill, grams:[] as number[] };
      item.grams = [...item.grams, grams].slice(-5);
      p.weights = [item,...p.weights.filter(w => w !== item)].slice(0,50);
      break;
    }
    case "forget":
      fields("id");
      if (!p.weights.some(w => w.id === id)) invalid();
      p.weights = p.weights.filter(w => w.id !== id);
      break;
    default: invalid();
  }
  db.prepare("INSERT INTO app_setting(key,value_json,updated_at) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json,updated_at=excluded.updated_at")
    .run(key, JSON.stringify(p), now);
  return p;
}
