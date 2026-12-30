// The training that is running now, without any screen: what to do next, what is stored on this device and what
// goes to the server. Kept apart from the view so it can be tested (test/strength-session.test.ts).
export const STORE = "glidepath.strength";
export const PLATES = [25, 20, 15, 10, 5, 2.5, 1.25];
const ITEM = ["exercise", "sets", "min", "max", "rest", "kg", "rir", "note"];
const clean = item => Object.fromEntries(ITEM.filter(k => item[k] !== undefined && item[k] !== null).map(k => [k, item[k]]));

/** What to do with an exercise that is not in the programme. */
export function defaultItem(e) {
  const [sets, min, max, rest] = e.muscle === "cardio" ? [1, 300, 600, 0] : e.load === "time" ? [3, 30, 60, 60] : e.load === "body" ? [3, 8, 15, 60] : [3, 8, 12, 90];
  return { exercise: e.key, sets, min, max, rest };
}
/** An exercise without a place in the programme starts from what the server suggests after last time. */
function fromLast(e, item, last) {
  const timed = e.load === "time";
  return { kg: last?.kg ?? item.kg ?? null, reps: timed ? null : item.min, seconds: timed ? item.min : null, why: last?.why ?? "first", last: last?.sets ? last : null };
}
/** About 45 seconds per set of repetitions, or the time itself, plus the rest. The server counts the same way (dayMinutes). */
function seconds(i, known) { const e = known.get(i.exercise); return i.sets * ((e?.load === "time" ? i.max * (e.side ? 2 : 1) : 45) + i.rest); }
/** Minutes for a training, to the nearest five. */
export const minutes = (items, known) => Math.max(5, Math.round(items.reduce((sum, i) => sum + seconds(i, known), 0) / 300) * 5);
/** Minutes still to go: the sets that are left, with the rest in between. */
export function remaining(d, known) {
  const left = d.entries.filter(e => !e.skipped).map(e => ({ ...e.item, exercise: e.exercise, sets: Math.max(0, e.item.sets - working(e).length) }));
  return Math.ceil(left.reduce((sum, i) => sum + seconds(i, known), 0) / 60);
}
export const entry = (e, item, target, last) => ({ exercise: e.key, item: clean(item), target: target ?? fromLast(e, item, last), sets: [], skipped: false, extra: false });

export function begin({ key, now, program = null, day = null, name, exercises, last = {}, past = null }) {
  const d = program && day !== null ? program.days[day] : null, find = new Map(exercises.map(e => [e.key, e]));
  return { v: 1, key, id: null, programId: d ? program.id : null, day: d ? day : null, place: d ? d.place ?? "gym" : null, name: d?.name ?? name, start: past?.start ?? now, end: past?.end ?? null, past: !!past,
    activityId: past?.activityId ?? null, effort: null, note: "", at: 0, rest: null, clock: null, pending: false,
    plan: d ? d.items.map(clean) : [], pain: [], thumbs: { all: null, by: {} }, entries: d ? d.items.filter(i => find.has(i.exercise)).map(i => entry(find.get(i.exercise), i, program.targets[day]?.[d.items.indexOf(i)], last[i.exercise])) : [] };
}

/** Continue a session from the server: after a refresh on another device, or to correct a finished one. */
export function fromSession(s, exercises, last = {}) {
  const find = new Map(exercises.map(e => [e.key, e]));
  const order = [...s.plan, ...[...new Set(s.sets.map(x => x.exercise))].filter(k => !s.plan.some(i => i.exercise === k)).map(k => defaultItem(find.get(k) ?? { key: k, load: "kg" }))];
  const entries = order.filter(i => find.has(i.exercise)).map((item, i) => ({ ...entry(find.get(item.exercise), item, null, last[item.exercise]),
    // An exercise that is planned twice keeps all its sets with the first one.
    sets: order.findIndex(x => x.exercise === item.exercise) === i ? s.sets.filter(x => x.exercise === item.exercise).map(({ exercise, ...x }) => x) : [] }));
  const at = entries.findIndex(e => !complete(e));
  return { v: 1, key: s.key, id: s.id, programId: s.programId, day: s.day, place: s.place ?? null, name: s.name, start: s.start, end: s.end, past: s.end !== null, activityId: null, effort: s.effort, note: s.note ?? "",
    at: s.end !== null || at < 0 ? 0 : at, rest: null, clock: null, pending: false, plan: s.plan, pain: s.pain ?? [], thumbs: { all: s.thumbs?.all ?? null, by: { ...s.thumbs?.by } }, entries };
}

export const working = e => e.sets.filter(s => !s.warmup);
export const complete = e => e.skipped || working(e).length >= e.item.sets;
/** The next exercise that still has sets to do, looking forward first and then from the start. */
export function nextAt(d) {
  const n = d.entries.length;
  for (let i = 1; i < n; i++) { const j = (d.at + i) % n; if (!complete(d.entries[j])) return j; }
  return -1;
}
/** Starting values for the next set: what was just done, otherwise the suggestion. */
export function ready(e) {
  const s = working(e).at(-1) ?? e.target;
  return { kg: s.kg ?? null, reps: s.reps ?? e.item.min, seconds: s.seconds ?? e.item.min };
}

export function payload(d) {
  const sets = d.entries.flatMap(e => e.sets.map(s => ({ exercise: e.exercise, warmup: !!s.warmup, kg: s.kg ?? null, reps: s.reps ?? null, seconds: s.seconds ?? null, rir: s.rir ?? null, doneAt: s.doneAt ?? null })));
  return { action: "session", key: d.key, programId: d.programId, day: d.day, ...(d.place ? { place: d.place } : {}), name: d.name, start: d.start, end: d.end, effort: d.effort, note: d.note || null, plan: d.plan, pain: d.pain.filter(k => d.entries.some(e => e.exercise === k)), ...(d.thumbs ? { thumbs: { all: d.thumbs.all, by: Object.fromEntries(Object.entries(d.thumbs.by).filter(([k]) => d.entries.some(e => e.exercise === k && e.sets.length))) } } : {}), sets, ...(d.activityId ? { activityId: d.activityId } : {}) };
}
/** The end of a training: now, or just after the last set when finishing was forgotten. */
export function endOf(d, now) {
  const last = Math.max(d.start, ...d.entries.flatMap(e => e.sets.map(s => s.doneAt ?? 0)));
  return last > d.start && now - last > 30 * 60_000 ? last + 60_000 : Math.min(now, d.start + 12 * 3_600_000);
}

/** Plates for one side of the bar, heaviest first. `left` is what cannot be made with ordinary plates, both sides together. */
export function plates(total, bar) {
  let side = Math.round((total - bar) * 50) / 100;
  if (side < 0) return null;
  const out = [];
  for (const p of PLATES) while (side >= p) { out.push(p); side = Math.round((side - p) * 100) / 100; }
  return { side: out, left: Math.round(side * 200) / 100 };
}
/** Light sets before the first heavy one of a large movement. Close to the working weight they only tire you. */
export function warmups(e, kg, bar = 0) {
  if (!e.compound || !kg || !(e.load === "kg" && kg >= 30 || e.load === "hand" && kg >= 14)) return [];
  const steps = kg >= 80 ? [[.4, 8], [.6, 5], [.8, 3]] : [[.5, 8], [.75, 4]], out = [];
  for (const [share, reps] of steps) {
    const w = Math.max(bar, Math.round(kg * share / (e.step || 2.5)) * (e.step || 2.5));
    if (w <= kg * .85 && w > (out.at(-1)?.kg ?? 0)) out.push({ kg: w, reps });
  }
  return out;
}
/** Little time: the first four strength exercises that are left, two sets each. What is already done stays. */
export function shorten(d, isCardio) {
  let kept = 0;
  for (const e of d.entries) {
    if (e.sets.length) { if (!isCardio(e.exercise)) kept++; e.item = { ...e.item, sets: Math.max(working(e).length, Math.min(e.item.sets, 2)) }; }
    else if (isCardio(e.exercise)) continue;
    else if (kept < 4) { kept++; e.item = { ...e.item, sets: Math.min(e.item.sets, 2) }; }
    else e.skipped = true;
  }
  d.short = true;
}
/** A weight far above what was usual in the last six weeks: more than two steps and more than 10%, or 20% when it was easy. */
export function jump(e, kg, recent) {
  if (!recent || !["kg", "hand", "help"].includes(e.load) || !recent.kg || kg === null || !Number.isFinite(kg)) return false;
  const more = e.load === "help" ? recent.kg - kg : kg - recent.kg;
  return more > 2 * e.step && more > recent.kg * (recent.easy ? .2 : .1);
}
export const clock = seconds => { const s = Math.max(0, Math.round(seconds)); return s >= 3600 ? `${Math.floor(s / 3600)}:${String(Math.floor(s % 3600 / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}` : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`; };

/** The device copy. A browser that refuses storage still trains, without the copy. */
export function load(storage) {
  try { const d = JSON.parse(storage.getItem(STORE)); return d?.v === 1 && Array.isArray(d.entries) && typeof d.key === "string" ? d : null; } catch { return null; }
}
export function store(storage, d) {
  try { d ? storage.setItem(STORE, JSON.stringify(d)) : storage.removeItem(STORE); return true; } catch { return false; }
}
