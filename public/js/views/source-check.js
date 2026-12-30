// Broncontrole (docs/source-audit.md): what Libre and Suunto delivered, what does not fit and which analyses use it.
// Nothing here changes a measurement. The owner can only set a finding aside.
import { h, t, get, send, n, pct, pageHead, notice, field, select, fmtDate, fmtStamp, addDays, todayLocal } from "../lib.js";
import { has } from "../i18n.js";
import { screenIntro } from "../help.js";
import { watchLabel } from "../watch-brand.js";

const S = (key, params) => t("sources." + key, params);
const API = "/api/v1/sources", PAGE = 25;
const button = (label, onclick, cls = "secondary small") => h("button", { type: "button", class: "btn " + cls, onclick }, label);
const stamp = (iso, style = "weekday") => fmtStamp(Date.parse(iso), style);
const TONE = { error: "flinke", warning: "matig", info: "" };
const WHERE = { suunto: (id) => "#/trainingen?id=" + id, garmin: (id) => "#/trainingen?id=" + id, day: (date) => "#/logboek?date=" + date };

/** The stored details as text: moments and numbers in the reader's own notation. */
const words = (detail) => Object.fromEntries(Object.entries(detail).map(([k, v]) =>
  [k, v === null ? S("unknown") : typeof v === "number" ? (k === "share" ? pct(v) : n(v, Number.isInteger(v) ? 0 : 1)) :
    /^\d{4}-\d\d-\d\dT/.test(String(v)) ? stamp(v) : /^\d{4}-\d\d-\d\d$/.test(String(v)) ? fmtDate(v) : k === "via" ? (has("data.type." + v) ? t("data.type." + v) : String(v)) : String(v)]));
const sentence = (i) => {
  const variant = i.rule === "sleep_time" && i.detail.wakeDate ? ".date" : i.rule === "workout_time" && i.detail.samplesFrom ? ".samples" : i.rule === "glucose_absent" && i.detail.ongoing ? ".ongoing" : has(`sources.found.${i.rule}.text`) ? ".text" : "";
  return S("found." + i.rule + variant, words(i.detail));
};

export async function sourceCheckView(root, params) {
  const d = await get(API);
  const state = { state: "open", source: "", rule: params?.get("rule") ?? "", shown: PAGE };
  const msg = h("div", { role: "status" });
  const fail = (err) => { msg.replaceChildren(notice(err.message, "error")); msg.scrollIntoView({ block: "center" }); };
  const s = d.summary, open = s.open.error + s.open.warning + s.open.info;

  const run = button(S("run"), async () => {
    run.disabled = true;
    run.textContent = S("running");
    try {
      const r = await send("POST", API + "/audit", {});
      await sourceCheckView(root, params);
      root.querySelector("[role=status]").replaceChildren(r.state === "failed" ? notice(S("failedRun"), "error") : notice(S("done", { found: r.found, opened: r.opened + r.reopened, resolved: r.resolved }), "ok"));
    } catch (err) { run.disabled = false; run.textContent = S("run"); fail(err); }
  }, "secondary");

  const tile = (label, value, sub) => h("div", { class: "stat" }, h("div", { class: "label" }, label), h("div", { class: "value" }, value), sub ? h("div", { class: "small muted" }, sub) : null);
  const list = h("div", {}), count = h("p", { class: "small muted", role: "status" });
  let rows = [];

  const load = async () => {
    try { rows = await get(API + "/issues?state=" + state.state); drawRules(); draw(); } catch (err) { fail(err); }
  };
  const set = (key) => (e) => { state[key] = e.target.value; state.shown = PAGE; if (key === "state") void load(); else draw(); };
  const ruleSelect = select([["", S("all")]], "", { onchange: set("rule") });
  const inputs = [
    field(S("filter.state"), select(["open", "known", "resolved"].map((x) => [x, S("state." + x)]), state.state, { onchange: set("state") })),
    field(S("filter.source"), select([["", S("all")], ["libre", "Libre"], ["suunto", "Suunto"], ["garmin", "Garmin"]], "", { onchange: set("source") })),
    field(S("filter.rule"), ruleSelect),
  ];
  function drawRules() {
    const rules = [...new Set(rows.map((r) => r.rule))];
    if (state.rule && !rules.includes(state.rule)) state.rule = "";
    ruleSelect.replaceChildren(...[["", S("all")], ...rules.map((r) => [r, S("rule." + r)])].map(([v, l]) => h("option", { value: v, selected: v === state.rule }, l)));
  }
  const decide = async (i, next, reason) => {
    try { await send("POST", `${API}/issues/${i.id}`, { state: next, ...(reason ? { reason } : {}) }); rows = rows.filter((r) => r !== i); draw(); } catch (err) { fail(err); }
  };

  function row(i) {
    const refs = i.refs.flatMap((ref) => { const [kind, id] = ref.split(":"); return WHERE[kind] ? [h("a", { href: WHERE[kind](id) }, S("look." + kind, kind === "day" ? { date: fmtDate(id) } : { id }))] : []; });
    const aside = h("details", { class: "small" }, h("summary", {}, S("aside")));
    const why = h("input", { maxlength: 300, placeholder: S("whyHint") });
    aside.append(h("div", { class: "toolbar" }, field(S("why"), why), button(S("asideDo"), () => decide(i, "known", why.value.trim()))));
    const past = h("details", { class: "small" }, h("summary", {}, S("history")));
    past.addEventListener("toggle", async () => {
      if (!past.open || past.childElementCount > 1) return;
      try {
        const events = await get(`${API}/issues/${i.id}`);
        past.append(h("ul", {}, events.map((e) => h("li", {}, fmtStamp(e.at), " · ", S("event." + e.state + "." + e.source), e.reason ? " · " + e.reason : ""))));
      } catch (err) { fail(err); }
    });
    return h("article", { class: "source-row" },
      h("p", {}, h("b", {}, S("rule." + i.rule)), " ", h("span", { class: "pill " + TONE[i.severity] }, S("severity." + i.severity)), " ",
        h("span", { class: "small muted" }, i.date ? fmtDate(i.date) : "", " ", i.source === "libre" ? "Libre" : watchLabel(i.source))),
      h("p", {}, sentence(i)),
      refs.length ? h("p", { class: "toolbar small" }, refs) : null,
      i.affects.length ? h("p", { class: "small muted" }, S("affects", { list: i.affects.map((x) => t("research." + x)).join(", ") })) : null,
      h("div", { class: "toolbar" }, i.state === "open" ? aside : i.state === "known" ? button(S("reopen"), () => decide(i, "open"), "ghost small") : null, past,
        h("a", { class: "btn ghost small", href: "#/onderzoek?issue=" + i.id }, S("research"))));
  }
  function draw() {
    const hits = rows.filter((r) => (!state.source || r.source === state.source) && (!state.rule || r.rule === state.rule));
    count.textContent = S("count", { count: hits.length });
    list.replaceChildren(...hits.slice(0, state.shown).map(row),
      ...(hits.length > state.shown ? [button(S("more", { count: hits.length - state.shown }), () => { state.shown += PAGE; draw(); })] : []),
      ...(hits.length ? [] : [h("p", { class: "muted" }, s.last || state.state !== "open" ? S("none") : S("never"))]));
  }

  const inventory = h("div", { class: "source-grid" }, d.sources.filter((x) => x.records).map((x) => h("section", { class: "source-item" },
    h("h3", {}, S("source." + x.source)),
    h("dl", {},
      h("dt", {}, S("period")), h("dd", {}, stamp(x.first, "dateLong"), " – ", stamp(x.last, "dateLong")),
      h("dt", {}, S("records")), h("dd", {}, n(x.records, 0)),
      h("dt", {}, S("days")), h("dd", {}, S("daysOf", { days: n(x.daysWithRecords, 0), total: n(x.calendarDays, 0) })),
      h("dt", {}, S("rhythm")), h("dd", {}, x.expectedEveryMin ? S("every", { minutes: x.expectedEveryMin }) : S("noRhythm")),
      x.longestSilenceDays > 1 ? [h("dt", {}, S("silence")), h("dd", {}, S("silenceDays", { count: x.longestSilenceDays }))] : null),
    h("p", { class: "small muted" }, S("limit." + x.limitation)))));

  const silent = d.sources.filter((x) => !x.records).map((x) => S("source." + x.source));

  root.replaceChildren(pageHead(t("nav.section.settings"), t("nav.route.broncontrole"), S("intro"), run), msg,
    s.lastAttemptFailed ? notice(S("failedRun"), "error") : "",
    h("div", { class: "tiles", style: "margin-top:12px" },
      tile(S("tile.error"), s.open.error, S("tile.errorSub")), tile(S("tile.warning"), s.open.warning, S("tile.warningSub")),
      tile(S("tile.info"), s.open.info, S("tile.infoSub")), tile(S("tile.known"), s.known, S("tile.knownSub"))),
    h("p", { class: "small muted" }, s.last ? S("last", { when: fmtStamp(s.last.at), from: fmtDate(s.last.from), to: fmtDate(addDays(s.last.to, -1)) }) : S("never"), " ",
      S(d.automatic ? "autoOn" : "autoOff"), " ", h("a", { href: "#/instellingen" }, t("nav.route.instellingen"))),
    h("section", { class: "card" }, h("h2", {}, S("findings")), h("p", { class: "small muted" }, S("findingsNote")), h("div", { class: "toolbar source-filters" }, inputs), count, list),
    h("section", { class: "card" }, h("h2", {}, S("inventory")), h("p", { class: "small muted" }, S("inventoryNote")), inventory,
      silent.length ? h("p", { class: "small muted" }, S("nothing", { list: silent.join(", ") })) : null),
    dayTable(fail), screenIntro("sources"));
  if (open || !s.last) await load(); else { state.state = "open"; draw(); }
}

/** Two weeks at a time, so a quiet day is easy to spot. */
function dayTable(fail) {
  const ALL = ["libreview", "librelinkup", "suunto_heart_rate", "suunto_movement", "suunto_recovery", "suunto_sleep", "suunto_workout", "garmin_heart_rate", "garmin_body_battery", "garmin_hrv", "garmin_sleep", "garmin_workout"];
  const body = h("div", { class: "table-wrap" });
  let to = addDays(todayLocal(), 1);
  const cell = (x) => x.state === "future" || x.state === "not_started" ? h("td", { class: "n muted" }, S("day." + x.state)) :
    x.state === "nothing_received" ? h("td", { class: "n muted" }, S("day.nothing_received")) : h("td", { class: "n" }, x.share === null ? n(x.records, 0) : pct(x.share), x.state === "open_day" ? " *" : "");
  async function load() {
    const rows = await get(`${API}/days?from=${addDays(to, -14)}&to=${to}`), days = [...new Set(rows.map((r) => r.date))].reverse();
    // A source that did not exist yet in these weeks needs no column.
    const SHOW = ALL.filter((x) => rows.some((r) => r.source === x && r.state !== "not_started" && r.state !== "future"));
    const at = new Map(rows.map((r) => [r.date + r.source, r]));
    body.replaceChildren(h("table", { class: "data" }, h("thead", {}, h("tr", {}, h("th", {}, S("date")), SHOW.map((x) => h("th", { class: "n" }, S("source." + x))))),
      h("tbody", {}, days.map((date) => h("tr", {}, h("td", { class: "source-day" }, fmtDate(date)), SHOW.map((x) => cell(at.get(date + x))))))));
    next.disabled = to > todayLocal();
  }
  const move = (k) => () => { to = addDays(to, k); load().catch(fail); };
  const next = button(S("later"), move(14));
  const box = h("details", { class: "card" }, h("summary", {}, S("perDay")), h("p", { class: "small muted" }, S("perDayNote")), h("div", { class: "toolbar" }, button(S("earlier"), move(-14)), next), body);
  box.addEventListener("toggle", () => { if (box.open && !body.childElementCount) load().catch(fail); });
  return box;
}
