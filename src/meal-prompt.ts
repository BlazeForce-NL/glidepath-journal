import type { Ctx } from "./analytics/dashboard.ts";
import { loadEvents } from "./analytics/events.ts";
import { localStartUtc, toLocal } from "./analytics/time.ts";
import { mealCarbs } from "./reference.ts";
import { hhmmToMinutes } from "./settings.ts";

const moments = { breakfast:"ontbijt", lunch:"lunch", dinner:"avondeten" };

// The current calendar day, regardless of which part of the graph is open.
// A notification is never a log entry, and never invokes the dose helper.
export function mealPrompt({db,tz,settings}:Ctx,now=Date.now()) {
  const {date,minute}=toLocal(now,tz);
  for(const part of ["breakfast","lunch","dinner"] as const) {
    const name=settings.defaultMeals[part], slot=settings.mealWindows[part];
    if(!name || !slot.enabled || minute<hhmmToMinutes(slot.from) || minute>=hhmmToMinutes(slot.to)) continue;
    const id=Number(db.prepare("SELECT id FROM meal WHERE name=?").get(name)?.id);
    const meal=id && mealCarbs(db,id);
    if (!meal) return null;
    const start=localStartUtc(date,tz), from=localStartUtc(date,tz,hhmmToMinutes(slot.from));
    const logged=db.prepare(`SELECT 1 FROM log_entry WHERE occurred_utc BETWEEN ? AND ? AND moment IN (?,?)
      AND (meal_name IS NOT NULL OR carbs_extra_g IS NOT NULL OR carbs_meal_g IS NOT NULL)`)
      .get(start,now,"Voor "+moments[part],"Na "+moments[part]);
    if (logged) return null;
    const events=loadEvents(db,tz,from,now+1,{includeLibre:true,insulinUse:()=>null});
    const snacks=new Set(db.prepare("SELECT id FROM log_entry WHERE occurred_utc BETWEEN ? AND ? AND moment='Tussendoor'")
      .all(from,now).map(r=>r.id));
    if (events.some(e=>e.kind==="meal" && !e.sameAs && !snacks.has(e.logEntryId))) return null;
    const time=String(Math.floor(minute/60)).padStart(2,"0")+":"+String(minute%60).padStart(2,"0");
    return {part,id,name,date,time,until:slot.to,carbs:meal.carbs,complete:meal.complete,
      estimated:meal.items.some(i=>i.estimated)};
  }
  return null;
}
