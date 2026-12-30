// Kracht: start the next training, see what the coach proposes, and look back (docs/strength.md).
import { h, t, get, n, glu, gl, unitLabel, fmtDate, fmtStamp, notice, todayLocal, nowHHMM, field } from "../lib.js";
import { info } from "../help.js";
import { icon } from "../panel.js";
import { lineChart } from "../charts.js";
import { S, act, brakeCard, button, byKey, goneText, redFlags, itemText, kg, muscleBars, post, range, restText, setText, sheetForm, there, thumb, thumbs } from "./strength-parts.js";
import { current, flush, forget, open, start, trainView } from "./strength-train.js";
import { programView } from "./strength-program.js";
import { badgesCard, confetti, earned, gameCard, likeText } from "./strength-game.js";
import { libraryView } from "./strength-library.js";
import { clock, fromSession, minutes, working } from "../strength-session.js";
import { watchLabel } from "../watch-brand.js";

const TABS = ["start", "programma", "oefeningen", "voortgang"];
const HREF = tab => "#/kracht" + (tab === "start" ? "" : "?tab=" + tab);

export async function strengthView(root, params) {
  if (params.has("sessie")) return sessionView(root, Number(params.get("sessie")), params.get("klaar") === "1");
  const d = await get("/api/v1/strength");
  if (params.get("do") === "1") return trainView(root, d);
  const tab = TABS.includes(params.get("tab")) ? params.get("tab") : "start";
  const box = h("div", {});
  root.replaceChildren(h("nav", { class: "st-tabs", "aria-label": S("title") }, TABS.map(x => h("a", { href: HREF(x), "aria-current": x === tab ? "page" : null }, S("tab." + x), x === "programma" && d.proposal ? h("i", { class: "st-dot", role: "img", "aria-label": S("proposalWaiting") }) : null))), box);
  const reload = () => strengthView(root, params);
  await { start: startView, programma: programView, oefeningen: libraryView, voortgang: progressView }[tab](box, d, reload);
}

// ---------- start ----------


function dayCard(d, day, hero) {
  const x = d.program.days[day], known = byKey(d), targets = d.program.targets[day];
  const list = h("ul", { class: "st-plan" }, x.items.map((i, j) => {
    const e = known.get(i.exercise), s = targets[j];
    return h("li", {}, thumb(e), h("span", {}, h("strong", {}, e.name), h("small", {}, `${i.sets} × ${range(e, i)}`, there(e, x.place) ? "" : ` · ${goneText(x.place)}`)), h("span", { class: "st-goal" }, s?.kg != null ? h("b", {}, `${kg(s.kg)} kg`) : null, s && ["up", "down"].includes(s.why) ? h("small", {}, S("change." + s.why)) : null));
  }));
  return h("section", { class: hero ? "st-hero" : "card" },
    h("p", { class: "st-kicker" }, d.program.next.weekday ? S("nextOn", { day: d.program.next.weekday === (new Date(d.today + "T12:00").getDay() || 7) ? S("todayWord") : S("weekday." + d.program.next.weekday) }) : S("nextUp")),
    h("h1", {}, x.name), h("p", {}, S("daySum", { count: x.items.length, minutes: minutes(x.items, known) })),
    button([icon("play"), S("startTraining")], () => start(d, day), "btn st-start"), list);
}

/** Separate sessions next to the programme, mostly at home: start one, change it, or add one that is ready made. */
function shortCard(d, reload, busy) {
  const known = byKey(d), names = new Set(d.shorts.map(x => x.days[0].name)), ready = d.shortTemplates.filter(x => !names.has(x.name) && (!x.gear || d.homeGym));
  return h("section", { class: "card" }, h("h2", {}, S("brief.title")), h("p", { class: "muted small" }, S("brief.text")),
    d.shorts.map(p => { const x = p.days[0], gone = x.items.some(i => !there(known.get(i.exercise), x.place)); return h("div", { class: "st-short" }, h("span", {}, h("strong", {}, x.name),
      h("small", { class: "muted" }, [S("daySum", { count: x.items.length, minutes: minutes(x.items, known) }), x.weekday ? S("weekday." + x.weekday) : "", gone ? goneText(x.place) : ""].filter(Boolean).join(" · "))),
      h("span", { class: "st-row" }, busy ? null : button([icon("play", 18), S("brief.start")], () => start(d, 0, null, p), "btn small", { "aria-label": `${S("brief.start")}: ${x.name}` }), h("a", { class: "btn secondary small", href: "#/kracht?tab=programma&kort=" + p.id, "aria-label": `${t("common.edit")}: ${x.name}` }, t("common.edit")))); }),
    ready.length || !d.shorts.length ? h("div", {}, ready.map(x => h("div", { class: "st-short" }, h("span", {}, h("strong", {}, x.name), h("small", { class: "muted" }, x.about)),
      act(S("brief.add"), async () => { await post({ action: "template", key: x.key }); reload(); }, "btn secondary small", { "aria-label": `${S("brief.add")}: ${x.name}` })))) : null,
    d.homeGym ? null : h("p", { class: "small" }, S("brief.gear"), " ", h("a", { href: "#/kracht?tab=oefeningen&deel=thuis" }, S("brief.toGear"))),
    h("div", { class: "st-row" }, h("a", { class: "btn ghost small", href: "#/kracht?tab=programma&kort=nieuw" }, "+ " + S("brief.own")), d.homeGym ? h("a", { class: "btn ghost small", href: "#/kracht?tab=oefeningen&deel=thuis" }, S("gearHome")) : null));
}

function proposalText(d, c) {
  const e = c.exercise ? byKey(d).get(c.exercise) : null, name = e?.name ?? c.exercise;
  if (c.kind === "dayAdded") return [h("b", {}, "+ " + c.day), " ", S("diff.newDay")];
  if (c.kind === "dayRemoved") return [h("b", {}, "− " + c.day), " ", S("diff.goneDay")];
  if (c.kind === "dayChanged") return [h("b", {}, c.day), ": ", [c.from.name !== c.to.name ? S("diff.renamed", { from: c.from.name }) : "", c.from.weekday !== c.to.weekday ? S("diff.weekday", { day: c.to.weekday ? S("weekday." + c.to.weekday) : S("anyDay") }) : "", c.from.place !== c.to.place ? S("diff.place." + c.to.place) : ""].filter(Boolean).join(", ")];
  if (c.kind === "added") return [h("b", {}, "+ " + name), " ", itemText(e, c.to)];
  if (c.kind === "removed") return [h("b", {}, "− " + name)];
  const show = (k, v) => v === undefined ? S("diff.none") : k === "kg" ? kg(v) + " kg" : k === "rest" || (e?.load === "time" && k !== "sets" && k !== "rir") ? clock(v) : String(v);
  return [h("b", {}, name), ": ", Object.keys({ ...c.from, ...c.to }).map(k => `${S("part." + k)} ${show(k, c.from[k])} → ${show(k, c.to[k])}`).join(", ")];
}
export function proposalCard(d, reload, p = d.proposal) {
  const known = byKey(d);
  if (!p) return null;
  const decide = accept => async () => { await post({ action: "decide", id: p.id, accept }); reload(); };
  // A new separate session can start at once, without keeping it. It carries the weights the app suggests.
  const once = p?.kind === "short" && !p.changes, free = !current() && !d.open, id = "st-proposal-" + p.id;
  const startNow = async () => { await post({ action: "decide", id: p.id, accept: true, once: true }); start(d, 0, null, { id: null, days: p.days, targets: p.targets }); };
  const days = p.changes ? [...new Set(p.changes.map(c => c.day))] : [];
  return h("section", { class: "card st-proposal", "aria-labelledby": id }, h("p", { class: "st-kicker" }, S("fromCoach")), h("h2", { id }, p.changes ? S("proposalAdjust", { name: p.name }) : S(p.kind === "short" ? "brief.proposal" : "proposalNew", { name: p.name })),
    h("blockquote", {}, p.reason),
    p.changes ? days.map(day => h("div", {}, h("h3", {}, day), h("ul", { class: "st-diff" }, p.changes.filter(c => c.day === day).map(c => h("li", { class: "st-" + c.kind }, proposalText(d, c))))))
      : p.days.map(x => h("details", { open: once }, h("summary", {}, x.name, " ", h("span", { class: "muted small" }, S("daySum", { count: x.items.length, minutes: p.minutes ?? minutes(x.items, known) }), x.place === "home" ? " · " + S("place.home") : "")), h("ul", { class: "st-diff" }, x.items.map(i => h("li", {}, h("b", {}, known.get(i.exercise)?.name ?? i.exercise), " ", known.has(i.exercise) ? itemText(known.get(i.exercise), i) : ""))))),
    h("div", { class: "st-row" }, once && free ? act([icon("play", 18), S("brief.startNow")], startNow, "btn") : null, act(S(once ? "brief.keep" : "accept"), decide(true), once && free ? "btn secondary" : "btn"), act(S("reject"), decide(false))), h("p", { class: "small muted" }, S(once ? "brief.keepNote" : p.changes ? "acceptNote" : "acceptNewNote")));
}

export function templates(d, reload) {
  return h("div", { class: "st-templates" }, d.templates.map(x => h("article", { class: "card" }, h("h3", {}, x.name), h("p", { class: "muted small" }, x.about),
    act(S("chooseTemplate"), async () => { await post({ action: "template", key: x.key }); location.hash === "#/kracht?tab=programma" ? reload() : location.hash = "#/kracht?tab=programma"; }, "btn secondary small"))));
}

/** The question for the coach, ready to paste into the connected assistant. */
function coachCard(d) {
  const text = S(d.program ? "coach.review" : "coach.new"), area = h("textarea", { rows: 4, readonly: true, "aria-label": S("coach.title"), value: text }), said = h("span", { class: "small", role: "status" });
  return h("section", { class: "card" }, h("h2", {}, S("coach.title"), " ", info("strength.coach")), h("p", { class: "muted small" }, S("coach.text")), area,
    h("div", { class: "st-row" }, button(S("coach.copy"), async () => { try { await navigator.clipboard.writeText(text); said.textContent = S("coach.copied"); } catch { area.select(); said.textContent = S("coach.select"); } }, "btn secondary small"), said));
}

function logPast(d) {
  const date = h("input", { type: "date", required: true, value: todayLocal(), max: todayLocal() }), time = h("input", { type: "time", required: true, value: nowHHMM() }), minutes = h("input", { type: "number", inputmode: "numeric", required: true, min: 5, max: 600, value: 60 });
  const which = h("select", {}, d.program?.days.map((x, i) => h("option", { value: i, selected: i === d.program.next.day }, x.name)), d.shorts.map(p => h("option", { value: "k" + p.id }, p.days[0].name)), h("option", { value: "" }, S("freeTraining")));
  sheetForm(S("logPast"), [field(S("training"), which), h("div", { class: "life-pair" }, field(S("date"), date), field(S("startTime"), time)), field(S("minutes"), minutes)], async () => {
    const from = new Date(`${date.value}T${time.value}`).getTime(), to = from + Number(minutes.value) * 60_000;
    if (!Number.isFinite(from) || to > Date.now() + 60_000) throw new Error(S("future"));
    const brief = d.shorts.find(p => "k" + p.id === which.value);
    start(d, brief ? 0 : which.value === "" ? null : Number(which.value), { start: from, end: Math.min(to, Date.now()) }, brief ?? d.program);
  }, S("continue"));
}

function resume(d, reload) {
  const draft = current();
  if (draft?.waiting) return h("section", { class: "card st-resume" }, h("h2", {}, S("waitingTitle")), h("p", {}, S("waitingText", { name: draft.name })), act(S("sendNow"), async () => { const id = await flush(draft); forget(); location.hash = "#/kracht?sessie=" + id + "&klaar=1"; }, "btn"));
  if (draft) return h("section", { class: "card st-resume" }, h("p", { class: "st-kicker" }, S(draft.past ? "busyPast" : "busy")), h("h2", {}, draft.name), h("p", {}, S("busySets", { count: draft.entries.reduce((a, e) => a + working(e).length, 0) })), h("a", { class: "btn st-start", href: "#/kracht?do=1" }, icon("play"), S("resume")));
  if (d.open) return h("section", { class: "card st-resume" }, h("p", { class: "st-kicker" }, S("busyElsewhere")), h("h2", {}, d.open.name), h("p", {}, S("busySets", { count: d.open.sets.filter(s => !s.warmup).length })), h("div", { class: "st-row" }, button([icon("play"), S("resume")], () => open(fromSession(d.open, d.exercises, d.last)), "btn"),
    act(S("drop"), async () => { if (confirm(S("dropAsk"))) { await post({ action: "removeSession", id: d.open.id }); reload(); } }, "btn ghost small")));
  return null;
}

export const sessionRow = s => h("a", { class: "st-session", href: "#/kracht?sessie=" + s.id }, h("span", {}, h("strong", {}, s.name), h("small", { class: "muted" }, [fmtDate(s.date), s.minutes !== null ? S("min", { count: s.minutes }) : "", S("setCount", { count: s.sets }), s.volumeKg ? `${n(s.volumeKg, 0)} kg` : ""].filter(Boolean).join(" · "))),
  h("span", { class: "st-tags" }, s.records.length ? h("b", { class: "st-tag st-pr" }, S("prs", { count: s.records.length })) : null, s.workout ? h("b", { class: "st-tag" }, s.workout.avgHr ? `♥ ${n(s.workout.avgHr, 0)}` : watchLabel(s.workout.ref.split(":")[0])) : null), h("span", { "aria-hidden": "true" }, "›"));

async function startView(box, d, reload) {
  const waiting = current();
  if (waiting?.waiting && navigator.onLine !== false) {
    // A finished training that could not be sent goes out by itself as soon as this screen has a connection.
    try { const id = await flush(waiting); forget(); location.hash = "#/kracht?sessie=" + id + "&klaar=1"; return; } catch { /* The card below offers it again. */ }
  }
  const busy = resume(d, reload), others = d.program?.days.map((x, i) => [x, i]).filter(([, i]) => i !== d.program.next.day) ?? [];
  box.replaceChildren(...[
    busy, brakeCard(d, d.brakes, reload), proposalCard(d, reload, d.shortProposal), proposalCard(d, reload),
    d.program ? busy ? null : dayCard(d, d.program.next.day, true) : h("section", { class: "st-hero" }, h("h1", {}, S("welcome")), h("p", {}, S("welcomeText"))),
    d.program ? null : h("section", {}, h("h2", { class: "life-title" }, S("chooseStart")), templates(d, reload), h("p", { class: "small muted" }, S("templateNote"), " ", h("a", { href: "#/kracht?tab=oefeningen&deel=apparatuur" }, S("toEquipment")))),
    busy ? null : h("div", { class: "st-row st-other" }, others.map(([x, i]) => button(x.name, () => start(d, i), "btn secondary small")), button(S("freeTraining"), () => start(d, null), "btn secondary small"), button(S("logPast"), () => logPast(d), "btn ghost small")),
    d.sessions.length ? gameCard(d, reload) : null,
    shortCard(d, reload, busy),
    d.unlogged.length && !busy ? h("section", { class: "card" }, h("h2", {}, S("unlogged")), h("p", { class: "muted small" }, S("unloggedText")), d.unlogged.map(w => h("div", { class: "st-unlogged" }, h("span", {}, h("strong", {}, w.label), h("small", { class: "muted" }, fmtStamp(w.start, "weekday", d.timeZone), " · ", S("min", { count: Math.round((w.end - w.start) / 60_000) }))),
      button(S("logThis"), () => start(d, d.program?.next.day ?? null, { start: w.start, end: w.end, activityId: w.id }), "btn secondary small")))) : null,
    d.program || d.sessions.length ? h("section", { class: "card" }, h("h2", {}, S("thisWeek")), h("div", { class: "tiles" }, [["trainings", d.week.sessions], ["volume", `${n(d.week.volumeKg, 0)} kg`]].map(([k, v]) => h("div", { class: "tile" }, h("div", { class: "label" }, S(k)), h("div", { class: "value" }, v)))), Object.keys(d.week.sets).length ? muscleBars(d, d.week.sets) : null) : null,
    d.sessions.length ? h("section", { class: "card" }, h("h2", {}, S("recent")), d.sessions.slice(0, 5).map(sessionRow), d.sessions.length > 5 ? h("details", { class: "more" }, h("summary", {}, S("older")), d.sessions.slice(5).map(sessionRow)) : null) : null,
    coachCard(d), redFlags(), h("p", { class: "small muted" }, S("disclaimer")),
  ].filter(Boolean));
}

// ---------- progress ----------

const UNIT = { kg: "kg", hand: "kg", body: "reps", help: "kg", time: "s" };
const recordText = (e, r) => S("record." + r.kind, { value: r.kind === "seconds" ? clock(r.value) : r.kind === "reps" ? r.value : kg(r.value), before: r.kind === "seconds" ? clock(r.before) : r.kind === "reps" ? r.before : kg(r.before) });

async function progressView(box, d, reload) {
  const p = await get("/api/v1/strength/progress"), known = byKey(d);
  if (!p.exercises.length) return box.replaceChildren(h("section", { class: "card" }, h("h2", {}, S("noProgress")), h("p", { class: "muted" }, S("noProgressText"))));
  // The big lifts first: a warm-up on the bike says little about progress.
  const rank = e => known.get(e.key)?.muscle === "cardio" ? 2 : known.get(e.key)?.compound ? 0 : 1;
  p.exercises.sort((a, b) => rank(a) - rank(b));
  const chart = h("div", {}), pick = h("select", { "aria-label": S("exercise"), onchange: () => drawChart() }, p.exercises.map(e => h("option", { value: e.key }, `${e.name} (${e.points.length})`)));
  const day = date => fmtDate(date, false);
  function drawChart() {
    const e = p.exercises.find(x => x.key === pick.value), a = e.points[0], b = e.points.at(-1), v = x => e.load === "time" ? clock(x) : e.load === "body" ? String(x) : kg(x) + " kg";
    chart.replaceChildren(h("p", { class: "life-big" }, v(b.value), h("small", {}, S("measure." + e.load), " ", e.load === "kg" || e.load === "hand" ? info("strength.max") : "")),
      e.points.length > 1 ? h("p", { class: "muted small" }, S("since", { value: v(a.value), date: day(a.date) })) : h("p", { class: "muted small" }, S("onePoint")),
      e.points.length > 1 ? lineChart({ points: e.points.slice(-30).map(x => ({ label: day(x.date), tipLabel: `${day(x.date)}: ${x.sets.map(s => setText(e, s)).join(", ")}`, v: x.value })), unit: e.load === "body" ? S("repsUnit") : UNIT[e.load], digits: e.load === "kg" || e.load === "hand" ? 1 : 0, format: e.load === "time" ? clock : null, aria: S("chartAria", { name: e.name, from: v(a.value), to: v(b.value), count: e.points.length }) }) : "");
  }
  drawChart();
  const bars = (f, label, show = v => v) => { const top = Math.max(1, ...p.weeks.map(f)); return h("div", { class: "st-weeks", role: "img", "aria-label": label }, p.weeks.map(w => h("div", {}, h("b", {}, f(w) ? show(f(w)) : ""), h("i", { style: `height:${f(w) / top * 64}px` }), h("small", {}, day(w.from))))); };
  const full = p.weeks.slice(-5, -1), average = {};
  for (const w of full) for (const [k, v] of Object.entries(w.sets)) average[k] = (average[k] ?? 0) + v / full.length;
  box.replaceChildren(...[
    h("section", { class: "card" }, h("h2", {}, S("perExercise")), pick, chart),
    h("section", { class: "card" }, h("h2", {}, S("weeksTitle")), bars(w => w.sessions, S("weeksAria", { list: p.weeks.map(w => w.sessions).join(", ") }))),
    p.totals.volumeKg ? h("section", { class: "card" }, h("h2", {}, S("volume"), " ", info("strength.volume")), h("p", { class: "life-big" }, `${n(p.totals.volumeKg, 0)} kg`, h("small", {}, S("game.total"))), h("p", {}, likeText(p.totals.compare)), h("p", { class: "muted small" }, S("game.tons")), bars(w => w.volumeKg, S("game.tonsAria", { list: p.weeks.map(w => n(w.volumeKg / 1000, 1)).join(", ") }), v => n(v / 1000, 0) || "")) : null,
    badgesCard(d, reload),
    Object.keys(average).length ? h("section", { class: "card" }, h("h2", {}, S("perMuscle"), " ", info("strength.muscle")), h("p", { class: "muted small" }, S("perMuscleText")), muscleBars(d, average)) : null,
    h("section", { class: "card" }, h("h2", {}, S("records")), p.records.length ? h("ul", { class: "st-records" }, p.records.map(r => h("li", {}, icon("star", 20), h("a", { href: "#/kracht?sessie=" + r.session }, h("strong", {}, known.get(r.exercise)?.name ?? r.exercise), h("small", { class: "muted" }, fmtDate(r.date))), h("span", {}, recordText(known.get(r.exercise), r))))) : h("p", { class: "muted" }, S("noRecords"))),
  ].filter(Boolean));
}

// ---------- one session ----------

/** Heart rate and glucose under each other on one clock, with a mark for every finished set. */
function sessionChart(s, groups) {
  const W = innerWidth < 700 ? 360 : 760, L = 34, R = 10, from = s.from, to = Math.max(s.to, from + 60_000), x = v => L + (v - from) / (to - from) * (W - L - R);
  const glucose = s.readings.filter(r => r.t >= from && r.t <= to).map(r => ({ t: r.t, v: r.v }));
  const rows = [s.hr.length > 1 ? { top: 24, h: 120, points: s.hr, cls: "st-hr", label: S("heart"), gap: 120_000, f: v => n(v, 0) } : null, glucose.length > 1 ? { h: 84, points: glucose, cls: "st-glu", label: S("glucoseIn", { unit: unitLabel() }), gap: 45 * 60_000, f: gl } : null].filter(Boolean);
  if (!rows.length) return null;
  let y = 24;
  for (const r of rows) { r.top = y; y += r.h + 34; }
  const H = y, timed = groups.flatMap((g, i) => g.sets.filter(z => z.doneAt && !z.warmup).map(z => ({ t: z.doneAt, i })));
  const svg = h("svg:svg", { viewBox: `0 0 ${W} ${H}`, role: "img", "aria-label": S("chartSession", { hr: s.workout?.avgHr ? n(s.workout.avgHr, 0) : "–", low: glu(s.glucose.lowest) }) });
  for (const r of rows) {
    const vals = r.points.map(p => p.v), lo = Math.min(...vals), hi = Math.max(...vals), pad = (hi - lo || 1) * .12, py = v => r.top + r.h - (v - lo + pad) / (hi - lo + 2 * pad) * r.h;
    svg.append(h("svg:text", { x: L, y: r.top - 8, class: "st-axis" }, r.label));
    for (const v of [lo, hi]) svg.append(h("svg:line", { x1: L, x2: W - R, y1: py(v), y2: py(v), class: "grid-line" }), h("svg:text", { x: L - 5, y: py(v) + 4, "text-anchor": "end", class: "st-axis" }, r.f(v)));
    svg.append(h("svg:path", { class: r.cls, d: r.points.map((p, i) => `${i && p.t - r.points[i - 1].t < r.gap ? "L" : "M"}${x(p.t).toFixed(1)},${py(p.v).toFixed(1)}`).join("") }));
    for (const m of timed) if (m.t >= from && m.t <= to) svg.append(h("svg:line", { x1: x(m.t), x2: x(m.t), y1: r.top, y2: r.top + r.h, class: "st-mark" }));
  }
  groups.forEach((g, i) => { const mine = timed.filter(m => m.i === i && m.t >= from && m.t <= to); if (mine.length) svg.append(h("svg:text", { x: x((mine[0].t + mine.at(-1).t) / 2), y: H - 18, "text-anchor": "middle", class: "st-axis st-num" }, i + 1)); });
  svg.append(h("svg:text", { x: L, y: H - 2, class: "st-axis" }, clock(0)), h("svg:text", { x: W - R, y: H - 2, "text-anchor": "end", class: "st-axis" }, clock((to - from) / 1000)));
  return h("div", { class: "chart st-chart" }, svg);
}

async function sessionView(root, id, fresh) {
  const [s, d] = await Promise.all([get("/api/v1/strength/sessions/" + id), get("/api/v1/strength")]), known = byKey(d), reload = () => sessionView(root, id, false);
  const keys = [...new Set(s.sets.map(x => x.exercise))], groups = keys.map(k => ({ e: known.get(k), sets: s.sets.filter(x => x.exercise === k), item: s.plan.find(i => i.exercise === k), records: s.records.filter(r => r.exercise === k) })).filter(g => g.e);
  const change = h("select", { "aria-label": S("chooseWorkout") }, h("option", { value: "" }, S("noWorkout")), s.candidates.map(c => h("option", { value: c.id, selected: c.id === s.workout?.id }, `${c.label}, ${fmtStamp(c.start, "weekday", s.timeZone)}`)));
  const skipped = s.plan.filter(i => !keys.includes(i.exercise) && known.has(i.exercise)), minutes = s.end ? Math.round((s.end - s.start) / 60_000) : null, level = glu;
  const tile = (label, value, sub) => h("div", { class: "tile" }, h("div", { class: "label" }, label), h("div", { class: "value" }, value), sub ? h("div", { class: "sub" }, sub) : null);
  root.replaceChildren(...[
    h("p", {}, h("a", { class: "btn ghost small", href: "#/kracht" }, "‹ " + S("title"))),
    fresh ? h("section", { class: "st-hero st-done", role: "status" }, d.game && (s.records.length || d.game.badges.some(b => b.session === id)) ? confetti() : null, h("h1", {}, S("wellDone")), s.volumeKg ? h("p", { class: "life-big" }, `${n(s.volumeKg, 0)} kg`, h("small", {}, S("game.lifted"))) : null, d.game && s.compare ? h("p", {}, likeText(s.compare)) : null, h("p", {}, S("brief.done", { count: s.sets.filter(x => !x.warmup).length, minutes })),
      s.records.length ? h("ul", { class: "st-records" }, s.records.map(r => h("li", {}, icon("star", 20), h("strong", {}, known.get(r.exercise)?.name), h("span", {}, recordText(known.get(r.exercise), r))))) : null, earned(s, d.game), s.workout ? null : h("p", { class: "small" }, S("suuntoLater")))
      : h("div", { class: "page-head" }, h("div", {}, h("h1", {}, s.name), h("p", {}, fmtStamp(s.start, "weekday", s.timeZone)))),
    fresh ? brakeCard(d, d.brakes, () => sessionView(root, id, true)) : null,
    h("div", { class: "tiles" }, tile(S("duration"), minutes === null ? "–" : S("min", { count: minutes })), s.volumeKg ? tile(S("volume"), `${n(s.volumeKg, 0)} kg`, d.game ? likeText(s.compare) : null) : null, tile(S("effortShort"), s.effort ?? "–", s.effort ? S("outOfTen") : null),
      s.workout ? [tile(S("heart"), s.workout.avgHr ? n(s.workout.avgHr, 0) : "–", s.workout.maxHr ? S("maxHr", { bpm: n(s.workout.maxHr, 0) }) : null), s.workout.energyKcal ? tile(S("energy"), n(s.workout.energyKcal, 0), "kcal") : null] : null,
      s.glucose.start || s.glucose.end ? tile(S("glucoseIn", { unit: unitLabel() }), `${s.glucose.start === null ? "–" : gl(s.glucose.start)} → ${s.glucose.end === null ? "–" : gl(s.glucose.end)}`, S("lowest", { during: level(Math.min(...[s.glucose.start, s.glucose.lowest, s.glucose.end].filter(v => v !== null))), after: level(s.glucose.lowestAfter) })) : null),
    s.end ? h("section", { class: "card st-rate" }, h("strong", {}, S("thumb.session")), thumbs(s.thumbs.all ?? null, S("thumb.whole"), value => post({ action: "rate", id, exercise: null, value }))) : null,
    s.note ? h("p", { class: "st-note" }, icon("note", 18), h("span", {}, s.note)) : null,
    (() => { const c = sessionChart(s, groups); return c ? h("section", { class: "card" }, h("h2", {}, S("chartTitle"), " ", info("strength.chart")), c) : null; })(),
    h("section", { class: "card" }, h("h2", {}, S("whatYouDid")), h("ol", { class: "st-did" }, groups.map((g, i) => h("li", {}, h("span", { class: "st-no" }, i + 1), h("div", {}, h("div", { class: "st-rate" }, h("strong", {}, g.e.name), s.end ? thumbs(s.thumbs.by?.[g.e.key] ?? null, g.e.name, value => post({ action: "rate", id, exercise: g.e.key, value })) : null), g.records.map(r => h("b", { class: "st-tag st-pr" }, recordText(g.e, r))), s.pain.includes(g.e.key) ? h("b", { class: "st-tag" }, S("painShort")) : null, g.item ? h("small", { class: "muted" }, S("planned", { plan: `${g.item.sets} × ${range(g.e, g.item)}` })) : h("small", { class: "muted" }, s.plan.length ? S("notPlanned") : ""),
      h("p", {}, g.sets.map(x => h("span", { class: "st-chip" + (x.warmup ? " st-is-warm" : ""), title: x.warmup ? S("warmup") : null }, x.warmup ? S("warmShort") + " " : "", setText(g.e, x), x.rir !== null ? h("small", {}, " " + S("rirLeft", { count: x.rir })) : ""))))))),
      skipped.length ? h("p", { class: "muted small" }, S("notDone", { list: skipped.map(i => known.get(i.exercise).name).join(", ") })) : null),
    h("section", { class: "card" }, h("h2", {}, S("watch"), " ", info("strength.link")), s.workout ? h("p", {}, icon("check", 18), " ", S(s.link === "manual" ? "linkedHand" : "linkedAuto", { name: s.workout.label, when: fmtStamp(s.workout.start, "weekday", s.timeZone) }), " ", h("a", { href: "#/trainingen?id=" + s.workout.id }, S("toWorkout"))) : h("p", { class: "muted" }, S(s.link === "none" ? "linkNone" : "linkWait")),
      s.candidates.length ? h("div", { class: "st-row" }, change, act(t("common.save"), async () => { await post({ action: "link", id, activityId: change.value ? Number(change.value) : null }); reload(); }, "btn secondary small")) : null),
    h("div", { class: "st-row" }, act(S("editSession"), async () => { if (current()) throw new Error(S("finishFirst")); open(fromSession(s, d.exercises, {})); }), act(S("removeSession"), async () => { if (confirm(S("removeAsk"))) { await post({ action: "removeSession", id }); location.hash = "#/kracht"; } }, "btn ghost")),
  ].filter(Boolean));
}

/** Today: only when there is something to do. Never blocks the screen. */
export function strengthToday() {
  const host = h("div", { class: "life-today" }), draft = current();
  const row = (href, title, sub) => h("a", { class: "life-row", href }, icon("strength"), h("span", {}, h("strong", {}, title), h("small", { class: "muted" }, sub)), h("span", { "aria-hidden": "true" }, "›"));
  get("/api/v1/strength/today").then(d => {
    const rows = [draft ? row("#/kracht?do=1", draft.name, S("todayBusy")) : d.open ? row("#/kracht", d.open.name, S("todayBusy")) : d.planned ? row("#/kracht", d.planned.name, d.brake ? S(`brake.${d.brake}.short`) : S(d.planned.short ? "brief.today" : "todayPlanned", { count: d.planned.exercises })) : null, d.proposal ? row("#/kracht", S("fromCoach"), S("proposalWaiting")) : null].filter(Boolean);
    if (rows.length) host.replaceChildren(h("section", { class: "card", "aria-label": S("title") }, rows));
  }).catch(() => {});
  return host;
}
