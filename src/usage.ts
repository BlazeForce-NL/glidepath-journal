import type { Db } from "./db.ts";
import { addDays, toLocal } from "./analytics/time.ts";
import { RefDataError } from "./reference.ts";

/** Every screen of the app. Only these fixed names are ever counted. */
export const SCREENS = [
  "vandaag", "controles", "leven", "terugblik", "voorraad", "noodkaart", "logboek", "inzichten", "onderzoek", "proeven", "dashboard", "momenten", "vergelijken", "dagen", "rapport",
  "experiment", "kracht", "trainingen", "sport-glucose", "sport", "coach", "lichaam", "maaltijden", "ingredienten", "voedingsdata", "insuline", "factoren",
  "gegevens", "broncontrole", "instellingen", "uitleg",
] as const;
const PERIOD = 28, KEEP = 180;

const enabled = (db: Db) =>
  (db.prepare("SELECT value_json v FROM app_setting WHERE key='screen_use'").get() as { v: string } | undefined)?.v !== "false";

/** How often each screen was opened per local day, on this server only: no times, search text, dates or device. */
export function screenUse(db: Db, tz: string, now = Date.now()) {
  const today = toLocal(now, tz).date, from = addDays(today, 1 - PERIOD);
  const rows = db.prepare("SELECT screen,SUM(opens) opens,COUNT(*) days,MAX(day) last FROM screen_use WHERE day>=? GROUP BY screen").all(from) as
    { screen: string; opens: number; days: number; last: string }[];
  const found = new Map(rows.map((r) => [r.screen, r]));
  const first = (db.prepare("SELECT MIN(day) d FROM screen_use").get() as { d: string | null }).d;
  return {
    enabled: enabled(db), days: PERIOD, since: first,
    screens: SCREENS.map((screen) => found.get(screen) ?? { screen, opens: 0, days: 0, last: null }).sort((a, b) => b.days - a.days || b.opens - a.opens),
  };
}

export function changeScreenUse(db: Db, tz: string, b: Record<string, unknown>, now = Date.now()) {
  const keys = Object.keys(b);
  if (keys.length !== 1) throw new RefDataError("Ongeldige keuze");
  if (typeof b.screen === "string" && (SCREENS as readonly string[]).includes(b.screen)) {
    if (!enabled(db)) return;
    const today = toLocal(now, tz).date;
    db.prepare("INSERT INTO screen_use(day,screen,opens) VALUES(?,?,1) ON CONFLICT(day,screen) DO UPDATE SET opens=opens+1").run(today, b.screen);
    db.prepare("DELETE FROM screen_use WHERE day<?").run(addDays(today, -KEEP));
  } else if (typeof b.enabled === "boolean") {
    db.prepare("INSERT INTO app_setting(key,value_json,updated_at) VALUES('screen_use',?,?) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json,updated_at=excluded.updated_at")
      .run(JSON.stringify(b.enabled), now);
  } else if (b.clear === true) db.prepare("DELETE FROM screen_use").run();
  else throw new RefDataError("Ongeldige keuze");
}
