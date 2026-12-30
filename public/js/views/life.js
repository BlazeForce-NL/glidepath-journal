// Leven: things to look forward to. Prepare in a minute, enjoy it, look back with one tap, and get your own
// lessons back the next time you do something like it. It repeats your notes, agreements and measurements and
// adds a few general facts with their source; it gives no advice on insulin or treatment (docs/life.md).
import { h, t, get, send, pct, gl, glu, grams, notice, field, fmtDate, fmtStamp, addDays } from "../lib.js";
import { info } from "../help.js";
import { icon, panel } from "../panel.js";

export const L = (key, params) => t("life." + key, params);
const KINDS = ["dinner", "party", "active", "trip", "busy", "other"];
const ICONS = { dinner: "meal", party: "party", active: "sport", trip: "trip", busy: "timeline", other: "star" };
/** Start and end to begin with; null means all day. */
const HOURS = { dinner: ["18:00", "22:00"], party: ["20:00", "01:00"], active: ["10:00", "12:00"], trip: null, busy: ["09:00", "17:00"], other: null };
/** General facts, each with the page it comes from. */
const FACTS = {
  party: "https://www2.hse.ie/living-well/alcohol/health/physical-health/diabetes",
  active: "https://www.mayoclinic.org/diseases-conditions/diabetes/in-depth/diabetes-and-exercise/ART-20045697",
  trip: "https://www.cdc.gov/diabetes/library/features/traveling-with-diabetes.html",
};

export const post = body => send("POST", "/api/v1/life", body);
/** A button that runs a change and shows a failure next to itself instead of losing it. */
export function act(label, run, cls = "btn secondary small", attrs = {}) {
  const b = h("button", { type: "button", class: cls, onclick: async () => {
    b.disabled = true;
    try { await run(); } catch (e) { b.after(notice(e.message || L("failed"), "error")); }
    b.disabled = false;
  }, ...attrs }, label);
  return b;
}
export const calendarLink = (kind, id) => h("a", { class: "btn secondary small", href: `/api/v1/life/calendar?kind=${kind}&id=${id}` }, L("calendar"));

/** A sheet with one form. `build` returns the body to send. */
export function sheetForm(title, content, build, done) {
  let busy = false;
  const sheet = panel(title, "life-sheet", () => busy), status = h("div", { role: "alert" }), save = h("button", { type: "submit", class: "btn" }, t("common.save"));
  sheet.content.append(h("form", { class: "life-form", onsubmit: async e => {
    e.preventDefault();
    if (busy) return;
    busy = save.disabled = true;
    try {
      await post(build());
      busy = false;
      sheet.close();
      done();
    } catch (err) {
      busy = save.disabled = false;
      status.replaceChildren(notice(err.message || L("failed"), "error"));
    }
  } }, content, status, h("div", { class: "actions" }, save)));
  sheet.open();
  return sheet;
}

const dateOf = (t0, tz) => new Intl.DateTimeFormat("en-CA", { timeZone: tz }).format(new Date(t0));
const timeOf = (t0, tz) => new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit" }).format(new Date(t0));
function whenText(p, tz) {
  const from = dateOf(p.start, tz), to = dateOf(p.allDay ? p.end - 1 : p.end, tz);
  if (p.allDay) return from === to ? fmtDate(from) : fmtDate(from) + " – " + fmtDate(to);
  return `${fmtDate(from)} ${timeOf(p.start, tz)} – ${from === to || to === addDays(from, 1) && p.end - p.start < 864e5 ? "" : fmtDate(to) + " "}${timeOf(p.end, tz)}`;
}
function countdown(p, d) {
  if (p.start <= d.now) return L("running");
  const days = Math.round((Date.parse(dateOf(p.start, d.timeZone)) - Date.parse(d.today)) / 864e5);
  return days === 0 ? L("today") : days === 1 ? L("tomorrow") : L("inDays", { count: days });
}

function joyScale(value, pick) {
  const box = h("div", { class: "chips scale life-joy", role: "group", "aria-label": L("joyTitle") });
  const draw = v => box.replaceChildren(...[1, 2, 3, 4, 5].map(x => h("button", { type: "button", class: "chip", "aria-pressed": v === undefined ? null : String(v === x),
    "aria-label": L("joyAria", { score: x, word: L("joy." + x) }), onclick: () => { pick(x); if (v !== undefined) draw(x); } }, h("b", {}, x), h("small", {}, L("joy." + x)))));
  draw(value);
  return box;
}

export function openReview(p, done) {
  let score = p.joy ?? null;
  const area = (value, placeholder) => h("textarea", { maxlength: 400, rows: 2, value: value ?? "", placeholder });
  const worked = area(p.worked, L("workedHint")), next = area(p.nextTime, L("nextHint"));
  sheetForm(L("reviewTitle", { title: p.title }), [h("p", {}, L("joyTitle")), joyScale(score, v => { score = v; }), field(L("worked"), worked), field(L("next"), next)],
    () => ({ action: "review", id: p.id, joy: score, worked: worked.value, nextTime: next.value }), done);
}

export function openPlan(d, done, { kind = "other", plan = null } = {}) {
  let current = plan?.kind ?? kind;
  const start = plan ? dateOf(plan.start, d.timeZone) : d.today;
  const listFor = k => (plan ? plan.items.map(i => i.text) : d.lists[k] ?? L("list." + k).split("\n")).join("\n");
  const title = h("input", { maxlength: 80, required: true, value: plan?.title ?? "" });
  const date = h("input", { type: "date", required: true, value: start }), until = h("input", { type: "date", required: true, value: plan ? dateOf(plan.allDay ? plan.end - 1 : plan.end, d.timeZone) : start });
  const time = h("input", { type: "time" }), untilTime = h("input", { type: "time" });
  const all = h("input", { type: "checkbox", onchange: () => { times.hidden = all.checked; if (!all.checked && !time.value) [time.value, untilTime.value] = HOURS[current] ?? ["09:00", "17:00"]; bump(); } });
  const times = h("div", { class: "life-pair" }, field(L("from"), time), field(L("until"), untilTime));
  const list = h("textarea", { rows: 7 }), fromLast = h("p", { class: "small muted" });
  const kinds = h("div", { class: "chips", role: "group", "aria-label": L("kindLabel") });
  // An evening that ends after midnight ends the next day; moving the start moves the end along.
  let length = Math.round((Date.parse(until.value) - Date.parse(date.value)) / 864e5);
  function bump() {
    if (!date.value) return;
    const night = !all.checked && untilTime.value <= time.value ? 1 : 0;
    if (until.value < addDays(date.value, night)) until.value = addDays(date.value, night);
  }
  date.addEventListener("change", () => { if (date.value) { until.value = addDays(date.value, length); bump(); } });
  until.addEventListener("change", () => { length = Math.max(0, Math.round((Date.parse(until.value) - Date.parse(date.value)) / 864e5) || 0); });
  for (const el of [time, untilTime]) el.addEventListener("change", bump);
  function choose(k, touched) {
    const before = listFor(current);
    current = k;
    kinds.replaceChildren(...KINDS.map(x => h("button", { type: "button", class: "chip", "aria-pressed": String(x === k), onclick: () => choose(x, true) }, L("kind." + x))));
    title.placeholder = L("titleHint." + k);
    if (plan && touched) return;
    // Text the owner changed stays; an untouched list follows the kind.
    if (!touched || list.value === before) list.value = listFor(k);
    fromLast.textContent = !plan && d.lists[k] ? L("listFromLast") : "";
    const hours = plan ? (plan.allDay ? null : [timeOf(plan.start, d.timeZone), timeOf(plan.end, d.timeZone)]) : HOURS[k];
    all.checked = !hours;
    times.hidden = !hours;
    [time.value, untilTime.value] = hours ?? ["", ""];
    if (!plan) until.value = date.value;
    bump();
  }
  choose(current, false);
  const done0 = new Map(plan?.items.map(i => [i.text, i.done]));
  sheetForm(L(plan ? "editPlan" : "newPlan"), [kinds, field(L("title"), title), h("div", { class: "life-pair" }, field(L("date"), date), field(L("untilDate"), until)),
    h("label", { class: "check" }, all, L("allDay")), times, field(L("listLabel"), list), fromLast],
  () => ({ action: "plan", ...(plan ? { id: plan.id } : {}), kind: current, title: title.value, date: date.value, until: until.value,
    time: all.checked ? null : time.value, untilTime: all.checked ? null : untilTime.value,
    items: list.value.split("\n").map(x => x.trim()).filter(Boolean).map(text => ({ text, done: done0.get(text) ?? false })) }), done);
}

// ---------- cards ----------

const range = m => `${gl(m.min)} – ${glu(m.max)}`;
function usualText(u) {
  if (!u) return null;
  return h("p", { class: "life-usual" }, u.tir === null ? L("usualFew", { have: u.n, need: u.need })
    : [L("usual", { count: u.n, range: range(u), tir: pct(u.tir) }), " ", u.lows ? L("usualLows", { count: u.lows, days: u.n }) : L("usualNoLows"), " ", info("life.usual")]);
}

function checklist(p) {
  if (!p.items.length) return null;
  const items = p.items.map(i => ({ ...i })), count = h("span", { class: "small muted" }), status = h("div", { role: "status" });
  const tally = () => { count.textContent = L("packed", { done: items.filter(i => i.done).length, total: items.length }); };
  tally();
  return h("div", {}, h("div", { class: "life-sub" }, h("h3", {}, L("listTitle")), count),
    h("ul", { class: "life-list" }, items.map(i => {
      const box = h("input", { type: "checkbox", checked: i.done, onchange: async () => {
        i.done = box.checked;
        tally();
        try { await post({ action: "items", id: p.id, items }); status.replaceChildren(); }
        catch (e) { i.done = box.checked = !box.checked; tally(); status.replaceChildren(notice(e.message || L("failed"), "error")); }
      } });
      return h("li", {}, h("label", {}, box, h("span", {}, i.text)));
    })), status);
}

function lessons(p) {
  const told = p.before.filter(b => b.nextTime || b.worked);
  if (!told.length) return null;
  return h("div", { class: "life-lessons" }, h("h3", {}, L("lessons")), told.map(b => h("div", {},
    b.nextTime ? h("p", { class: "life-quote" }, b.nextTime) : null, b.worked ? h("p", {}, h("span", { class: "muted" }, L("worked") + ": "), b.worked) : null,
    h("p", { class: "small muted" }, b.title, " · ", fmtStamp(b.start, "dateLong")))));
}

/** The first plan is open. Later ones show their title and countdown until opened, and stay open after a change. */
const opened = new Set();
function upcomingCard(p, d, reload, first) {
  const head = [h("span", { class: "life-icon" }, icon(ICONS[p.kind])), h("div", {}, h("h2", {}, p.title), h("p", { class: "muted small" }, whenText(p, d.timeZone))), h("strong", { class: "life-when" }, countdown(p, d))];
  const body = [
    lessons(p), usualText(p.usual), checklist(p),
    p.supplies.length ? h("div", {}, h("h3", {}, L("tripSupplies"), " ", info("life.trip")), h("ul", { class: "life-needs" }, p.supplies.map(s => h("li", {}, h("span", {}, s.name),
      h("span", {}, L("tripNeed", { need: s.need, double: s.double })), h("b", { class: "life-" + s.state }, L("tripState." + s.state, { left: grams(s.left) })))))) : null,
    p.agreement ? h("div", { class: "life-agreement" }, h("h3", {}, L("agreement")), h("p", {}, p.agreement)) : null,
    FACTS[p.kind] ? h("p", { class: "small muted" }, L("fact." + p.kind), " ", h("a", { href: FACTS[p.kind], target: "_blank", rel: "noreferrer" }, L("source"))) : null,
    h("div", { class: "plan-actions" }, act(t("common.edit"), async () => openPlan(d, reload, { plan: p })), calendarLink("plan", p.id),
      act(L("remove"), async () => { if (confirm(L("confirmRemove"))) { await post({ action: "removePlan", id: p.id }); reload(); } }, "btn ghost small"))];
  if (first) return h("article", { class: "card life-plan" }, h("div", { class: "life-head" }, head), body);
  return h("details", { class: "card life-fold", open: opened.has(p.id), ontoggle: e => { opened[e.currentTarget.open ? "add" : "delete"](p.id); } }, h("summary", { class: "life-head" }, head), h("div", { class: "life-plan" }, body));
}

function pastCard(p, d, reload) {
  const fact = (label, m, note) => m ? h("p", {}, h("span", { class: "muted" }, label + ": "), h("b", {}, range(m)), ", ", L("tir", { tir: pct(m.tir) }), note ?? "") : null;
  return h("article", { class: "card life-past" },
    h("div", { class: "life-head" }, h("span", { class: "life-icon" }, icon(ICONS[p.kind])), h("div", {}, h("h3", {}, p.title), h("p", { class: "muted small" }, whenText(p, d.timeZone))),
      p.joy ? h("strong", { class: "life-when" }, L("joy." + p.joy)) : null),
    fact(L("during"), p.during), p.usual?.tir != null && p.during ? h("p", { class: "small muted" }, L("against", { range: range(p.usual), tir: pct(p.usual.tir), count: p.usual.n })) : null,
    fact(L("after"), p.after), !p.during ? h("p", { class: "small muted" }, L("notMeasured")) : null,
    p.worked ? h("p", {}, h("span", { class: "muted" }, L("worked") + ": "), p.worked) : null, p.nextTime ? h("p", {}, h("span", { class: "muted" }, L("next") + ": "), p.nextTime) : null,
    h("div", { class: "plan-actions" }, act(L(p.reviewedAt ? "editReview" : "review"), async () => openReview(p, reload), p.reviewedAt ? "btn ghost small" : "btn small"),
      act(L("remove"), async () => { if (confirm(L("confirmRemove"))) { await post({ action: "removePlan", id: p.id }); reload(); } }, "btn ghost small")));
}

export async function lifeView(root) {
  const reload = () => lifeView(root), d = await get("/api/v1/life");
  const first = d.past.slice(0, 3), rest = d.past.slice(3);
  root.replaceChildren(
    h("section", { class: "life-hero" }, h("h1", {}, L("hero")), h("p", {}, L("intro")),
      h("div", { class: "life-kinds" }, KINDS.map(k => h("button", { type: "button", onclick: () => openPlan(d, reload, { kind: k }) }, icon(ICONS[k], 26), h("span", {}, L("kind." + k)))))),
    d.upcoming.length ? h("div", { class: "life-stack" }, d.upcoming.map((p, i) => upcomingCard(p, d, reload, i === 0))) : "",
    d.past.length ? h("section", {}, h("h2", { class: "life-title" }, L("pastTitle"), " ", info("life.past")), h("div", { class: "life-grid" }, first.map(p => pastCard(p, d, reload))),
      rest.length ? h("details", { class: "more" }, h("summary", {}, L("older", { count: rest.length })), h("div", { class: "life-grid" }, rest.map(p => pastCard(p, d, reload)))) : null)
      : h("section", { class: "card life-how" }, h("h2", {}, L("howTitle")), h("ol", {}, ["how1", "how2", "how3"].map(k => h("li", {}, L(k))))),
    h("p", { class: "small muted" }, L("disclaimer")));
}

/** Today: what is coming, how the last one was, and supplies that need ordering. Never blocks the screen. */
export function lifeToday() {
  const host = h("div", { class: "life-today" });
  const load = () => get("/api/v1/life/today").then(d => {
    const row = (href, symbol, title, sub) => h("a", { class: "life-row", href }, icon(symbol), h("span", {}, h("strong", {}, title), sub ? h("small", { class: "muted" }, sub) : null), h("span", { "aria-hidden": "true" }, "›"));
    const spark = d.spark && !d.ill ? h("p", { class: "life-spark" }, icon("star"), L("spark." + d.spark.key, { tir: pct(d.spark.tir), minutes: d.spark.minutes })) : null;
    const rows = [spark, d.review ? ask(d.review, load) : null,
      d.sick ? row("#/noodkaart", "shield", L("sickTitle"), d.sick) : null,
      d.next ? row("#/leven", ICONS[d.next.kind], d.next.title, [countdown(d.next, d), d.next.open ? L("openItems", { count: d.next.open }) : ""].filter(Boolean).join(" · ")) : null,
      ...d.supplies.map(s => row("#/voorraad", "box", s.name, s.state === "empty" ? L("supply.empty") : L("supply.daysLeft", { count: s.daysLeft })))].filter(Boolean);
    // Nothing planned and nothing to order: no line at all.
    host.replaceChildren(...(rows.length ? [h("section", { class: "card", "aria-label": t("nav.section.life") }, rows)] : []));
  });
  load().catch(() => {});
  return host;
}

/** One tap is saved at once; the notes after it are optional. */
function ask(p, load) {
  const status = h("div", { role: "alert" });
  const answer = async joy => {
    try { await post({ action: "review", id: p.id, joy }); }
    catch (e) { return void status.replaceChildren(notice(e.message || L("failed"), "error")); }
    await load().catch(() => {});
    if (joy !== null) openReview({ ...p, joy }, () => {});
  };
  return h("div", { class: "life-ask" }, h("div", { class: "life-sub" }, h("strong", {}, L("howWas", { title: p.title })), act(L("skip"), () => answer(null), "btn ghost small")), joyScale(undefined, answer), status);
}
