import { briefView } from "./brief.js";
import { mealReport } from "./meal-insulin.js";
// Report and consult mode (plan C1). A one-page overview of 14 days (or 30/90) in the form clinicians know
// from the AGP report: consensus metrics next to their targets, the glucose profile, Time in Range per
// day, and the automatic observations. Print or save as PDF from the browser. Consult mode (?consult=1)
// shows the same, large and calm, without the app's menus: for a tablet during an appointment.
// Journal notes are only included when switched on. No advice: the targets are the general consensus.
import { h, get, chosenDate, n, share, fmtDate, fmtStamp, glu, gdelta, unitLabel } from "../lib.js";
import { t, getUnit } from "../i18n.js";
import { info } from "../help.js";
import { profileChart, tirBar, comboChart } from "../charts.js";

const PERIODS = ["last7", "last14", "last28", "last30", "last90"];
const NOTES_KEY = "glidepath.report.notes";

export async function reportView(root, params) {
  if (params.get("brief") === "1") return briefView(root);
  const period = PERIODS.includes(params.get("period")) ? params.get("period") : "last14";
  const consult = params.get("consult") === "1";
  const withJournal = params.get("journal") === "1";

  const anchor = params.get("date") || chosenDate();
  const d = await get(`/api/v1/dashboard?period=${period}&date=${encodeURIComponent(anchor)}`);
  const p = d.period;
  const s = d.settings;
  const st = d.stats;
  const q = d.quality;
  const sensor = d.source === "sensor" && st.n > 0;
  const kinds = ["symptom", "stress", "note", "wellbeing", "weight", "blood_pressure"];
  // The journal API accepts the full 90 days. Ask for the selected kinds
  // before the server-side limit, then show how many were actually loaded.
  const journal = withJournal
    ? await get(`/api/v1/journal?from=${p.start}&to=${p.end}&kind=${kinds.join(",")}`).catch(() => null)
    : null;
  const journalOK = journal?.from === p.start && journal?.to === p.end && Array.isArray(journal?.entries);
  const records = journalOK ? journal.entries.filter(e => !e.deletedAt && kinds.includes(e.kind)) : [];
  const shown = records.slice(0, 40);
  const scope = `${p.start} – ${addDays(p.end, -1)}`;

  const go = (patch) => {
    const qs = new URLSearchParams({ period, date: p.anchor, ...(consult ? { consult: "1" } : {}), ...(withJournal ? { journal: "1" } : {}), ...patch });
    for (const [k, v] of [...qs]) if (v === "") qs.delete(k);
    location.hash = `#/rapport?${qs}`;
  };

  const toolbar = h("div", { class: "toolbar no-print" },
    h("div", { class: "seg", role: "group", "aria-label": t("report.period") },
      PERIODS.map((k) => h("button", { type: "button", "aria-pressed": String(k === period), onclick: () => go({ period: k }) }, t(`report.periods.${k}`)))),
    h("label", {}, t("report.endDate"), " ", h("input", { type: "date", value: p.anchor, onchange: e => {
      if (e.target.value) go({ date: e.target.value });
    } })),
    h("label", { class: "check" }, h("input", { type: "checkbox", checked: withJournal, onchange: (e) => go({ journal: e.target.checked ? "1" : "" }) }), t("report.includeJournal")),
    h("a", { class: "btn secondary", href: "#/rapport?brief=1" }, t("plan.brief.open")),
    h("button", { class: "btn secondary", type: "button", onclick: () => go({ consult: consult ? "" : "1" }) }, consult ? t("report.leaveConsult") : t("report.consult")),
    h("button", { class: "btn", type: "button", onclick: () => print() }, t("report.print")));

  // Consensus metrics next to their general targets (Battelino et al. 2019).
  const below = st.low + st.veryLow;
  const above = st.high + st.veryHigh;
  const metric = (key, value, target, ok) => h("tr", { class: ok === null ? "" : ok ? "ok" : "off" },
    h("th", { scope: "row" }, t(`report.metric.${key}`), " ", info(`report.${key}`)),
    h("td", { class: "n" }, value),
    q.standardBands ? h("td", { class: "muted" }, target) : null);
  const lim = (v) => glu(v);
  const judge = (ok) => (sensor && q.representative && q.standardBands ? ok : null);
  // A period that ends today is still short of 14 full days; then the finished days before it, and say so.
  const own = st.gmiMmolMol === null ? null : { mmolMol: st.gmiMmolMol, percent: st.gmiPercent }, g = own ?? (sensor ? d.picture?.gmi.current : null);
  const gmi = !g ? "–" : [getUnit() === "mgdl" ? `${n(g.percent)}% (${n(g.mmolMol, 0)} mmol/mol)` : `${n(g.mmolMol, 0)} mmol/mol (${n(g.percent)}%)`,
    own ? null : h("div", { class: "small muted" }, `${fmtDate(g.from, false)} – ${fmtDate(g.to, false)}`)];
  const metrics = h("table", { class: "data report-metrics" },
    h("thead", {}, h("tr", {}, h("th", {}, t("report.col.metric")), h("th", { class: "n" }, t("report.col.value")), q.standardBands ? h("th", {}, t("report.col.target")) : null)),
    h("tbody", {},
      metric("coverage", sensor ? share(d.coverage) : "–", t("report.target.coverage"), judge(d.coverage >= 0.7)),
      metric("mean", glu(st.mean), "", null),
      metric("gmi", gmi, "", null),
      metric("cv", sensor ? share(st.cv) : "–", t("report.target.cv"), judge(st.cv !== null && st.cv <= 0.36)),
      metric("veryHigh", sensor ? share(st.veryHigh) : "–", t("report.target.veryHigh", { limit: lim(s.veryHigh) }), judge(st.veryHigh < 0.05)),
      metric("high", sensor ? share(above) : "–", t("report.target.high", { limit: lim(s.high) }), judge(above < 0.25)),
      metric("inRange", sensor ? share(st.inRange) : "–", t("report.target.inRange", { low: lim(s.low), high: lim(s.high) }), judge(st.inRange > 0.7)),
      metric("low", sensor ? share(below) : "–", t("report.target.low", { limit: lim(s.low) }), judge(below < 0.04)),
      metric("veryLow", sensor ? share(st.veryLow) : "–", t("report.target.veryLow", { limit: lim(s.veryLow) }), judge(st.veryLow < 0.01))));

  const days = d.days;
  const labels = days.map((x) => `${Number(x.date.slice(8))}-${Number(x.date.slice(5, 7))}`);
  const perDay = p.days > 1 ? comboChart({
    labels, tipLabels: days.map((x) => fmtDate(x.date)), aria: t("report.perDayAria") + " · " + glu(s.low) + " – " + glu(s.high), glucose: "level",
    bars: [{ label: t("report.metric.mean"), color: (v) => !q.standardBands || !q.representative ? "var(--teal)" : (v < s.low ? "var(--r-low)" : v > s.high ? "var(--r-high)" : "var(--r-in)"), legendColor: "var(--r-in)", values: days.map((x) => x.sensor.mean), fmt: (v) => glu(v) }],
    line: { label: t("report.metric.inRange"), color: "var(--bolus)", values: days.map((x) => (x.sensor.inRange === null ? null : x.sensor.inRange * 100)), max: 100, fmt: (v) => (v === null ? "–" : `${n(v, 0)}%`) },
    band: [s.low, s.high],
  }) : null;

  const key = `${NOTES_KEY}.${p.start}.${p.end}`;
  const notesBox = h("textarea", { rows: 5, class: "report-notes", "aria-label": t("report.notesTitle"), placeholder: t("report.notesPlaceholder"), value: localStorage.getItem(key) ?? "" });
  const include = h("input", { type: "checkbox" });
  const printable = h("section", { class: "card report-share", hidden: true });
  function previewNote() {
    printable.hidden = !include.checked || !notesBox.value.trim();
    printable.replaceChildren();
    if (!printable.hidden) printable.append(h("h2", {}, t("report.notesTitle")), h("p", {}, scope), h("div", { class: "note-preview" }, notesBox.value));
  }
  include.addEventListener("change", previewNote);
  notesBox.addEventListener("input", () => {
    include.checked = false;
    previewNote();
    if (notesBox.value) localStorage.setItem(key, notesBox.value);
    else localStorage.removeItem(key);
  });
  const unsorted = localStorage.getItem(NOTES_KEY);
  const legacy = unsorted ? h("details", {}, h("summary", {}, t("report.legacy")),
    h("div", { class: "note-preview" }, unsorted),
    h("button", { class: "btn secondary small", type: "button", onclick: () => {
      if (confirm(t("report.confirmClear"))) { localStorage.removeItem(NOTES_KEY); legacy.remove(); }
    } }, t("report.clear"))) : null;
  const notes = h("section", { class: "card no-print report-editor" }, h("h2", {}, t("report.notesTitle")),
    h("p", { class: "muted small" }, scope, " · ", t("report.notesHint")), notesBox,
    h("div", { class: "toolbar" }, h("label", { class: "check" }, include, t("report.includeNotes")),
      h("button", { type: "button", class: "btn secondary small", onclick: () => {
        if (!notesBox.value || confirm(t("report.confirmClear"))) {
          notesBox.value = "";
          notesBox.dispatchEvent(new Event("input"));
        }
      } }, t("report.clear"))), legacy);
  const journalCard = withJournal ? h("section", { class: "card" }, h("h2", {}, t("report.journalTitle")),
    h("p", { class: "muted small" }, scope),
    !journalOK ? h("div", { class: "notice warn", role: "alert" }, t("report.journalError"), " ",
      h("button", { class: "btn secondary no-print", onclick: () => location.reload() }, t("report.retry")))
    : !records.length ? h("p", { class: "muted" }, t("report.journalEmpty"))
    : h("div", {}, h("p", { class: records.length > 40 ? "notice warn" : "muted small" },
        t("report.journalScope", { shown: shown.length, total: records.length }), journal.entries.length >= 1000 ? " " + t("report.journalLimit") : ""),
      h("ul", { class: "report-journal" }, shown.map(e => h("li", {},
        h("span", { class: "num" }, e.data?.allDay ? [fmtDate(e.date), t("journal.allDay"),
          e.data.ongoing ? t("personal.ongoing") : e.data.until ? t("personal.until")+" "+fmtDate(e.data.until) : ""].filter(Boolean).join(" · ")
          : fmtStamp(e.occurredUtc, "short")), " ", t(`journal.kind.${e.kind}`), e.text ? ` · ${e.text}` : ""))))) : null;

  root.replaceChildren(...[
    h("div", { class: "page-head report-head" },
      h("div", {},
        h("p", { class: "kicker" }, t("report.kicker")),
        h("h1", {}, t("report.title", { from: fmtDate(p.start, false), to: fmtDate(addDays(p.end, -1), false), days: p.days })),
        h("p", {}, t("report.subtitle", { unit: unitLabel(), created: fmtStamp(Date.now(), "dateLong") }))),
      toolbar),
    !q.standardBands ? h("p", { class: "notice" }, t("report.personal"), " · ", [s.veryLow, s.low, s.high, s.veryHigh].map(glu).join(" · ")) : null,
    !q.representative && sensor ? h("div", { class: "notice warn" }, t("dashboard.observations")) : null,
    h("div", { class: "grid grid-2 report-grid" },
      h("section", { class: "card" }, h("h2", {}, t("report.metricsTitle")), metrics, h("p", { class: "muted small" }, q.standardBands ? t("report.metricsNote") : t("report.personalNote"))),
      h("section", { class: "card" }, h("h2", {}, t("report.tirTitle"), " ", info("dashboard.tirBar")), sensor ? tirBar(st, s, q.standardBands && q.representative) : t("dashboard.tile.sensorOnly"))),
    h("section", { class: "card" }, h("h2", {}, t("report.agpTitle"), " ", info("dashboard.profile")), profileChart(d.profile, s), h("p", { class: "muted small" }, t("report.agpNote"))),
    perDay ? h("section", { class: "card" }, h("h2", {}, t("report.perDayTitle")), perDay) : null,
    h("div", { class: "grid grid-2 report-grid" },
      h("section", { class: "card" }, h("h2", {}, t("report.insightsTitle")), h("ul", { class: "insights" }, d.insights.map((x) => h("li", {}, x)))),
      h("section", { class: "card" }, h("h2", {}, t("report.risesTitle")),
        d.topRises.length
          ? h("ul", {}, d.topRises.slice(0, 5).map((e) => h("li", {}, `${fmtDate(e.localDate)} · ${e.description} · ${gdelta(e.rise)} ${unitLabel()}`)))
          : h("p", { class: "muted" }, t("report.risesNone")))),
    await mealReport(p),
    journalCard,
    consult ? null : notes, printable,
    h("p", { class: "muted small" }, t("report.footer"))].filter(Boolean));
}

function addDays(date, k) {
  const x = new Date(`${date}T00:00:00Z`);
  x.setUTCDate(x.getUTCDate() + k);
  return x.toISOString().slice(0, 10);
}


