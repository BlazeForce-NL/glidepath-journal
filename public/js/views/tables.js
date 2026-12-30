import { insightDays, customRange } from "../hub.js";
import { onLive } from "../live.js";
import { momentActions } from "./moment-actions.js";
import { compactRows } from "../sorting.js";
import { carbDisplay } from "../lib.js";
import { sortableTable, dataRow, localTimeKey } from "../sorting.js";
// Momenten (Excel: Gebeurtenissen) and Dagoverzicht.
import {
  h, get, t, n, pct, grams, gl, gdelta, gdiff, unitLabel, fmtDate, fmtMinute, pageHead, field, select, assessmentPill, gClass,
  addDays, KIND_ORDER, kindPill, kindLabel, dayPartLabel, chosenDate, rememberDate, columnsToggle,
} from "../lib.js";
import { info, screenIntro } from "../help.js";
import { dayCalendar } from "./day-calendar.js";

function rangeFromParams(params) {
  let to = params.get("to");
  let from = params.get("from");
  // Same end date as the other screens (GP-022): your last pick, else today (local).
  if (!to) to = addDays(chosenDate(), 1);
  if (!from) from = addDays(to, -insightDays());
  rememberDate(addDays(to, -1));
  return { from, to };
}

function rangeControls(ns, route, from, to, extra = () => []) {
  const f = h("input", { type: "date", value: from });
  const u = h("input", { type: "date", value: addDays(to, -1) });
  const apply = () => {
    if (!f.value || !u.value) return;
    const q = new URLSearchParams({ from: f.value, to: addDays(u.value, 1) });
    for (const [k, v] of extra()) if (v) q.set(k, v);
    location.hash = `#/${route}?${q}`;
  };
  f.addEventListener("change", apply);
  u.addEventListener("change", apply);
  return [customRange(route, field(t(`${ns}.range.from`), f), field(t(`${ns}.range.to`), u))];
}

/** Column header with its (i) button. */
const th = (ns, key, cls = "") => h("th", { class: cls }, t(`${ns}.col.${key}`), " ", info(`${ns}.${key}`));

const isPhone = () => matchMedia("(max-width: 640px)").matches;

// ---------- Momenten ----------

const EV_COLS = ["time", "kind", "dayPart", "description", "carbs", "bolus", "basal", "start", "peak", "after2h", "rise", "lowest", "drop", "assessment"];
const ASSESSMENTS = ["big_peak", "moderate_rise", "calm", "overlap", "drop_and_rise", "clear_drop", "rise", "little_change", "insufficient"];

export async function eventsView(root, params) {
  const { from, to } = rangeFromParams(params);
  const [d, s] = await Promise.all([get(`/api/v1/events?from=${from}&to=${to}`), get("/api/v1/settings")]);

  // Filters work on the loaded rows; the URL keeps them (replaceState, no reload) so a link or a refresh keeps the view.
  const legacyKind = { "zonder-meting": "no_measurement" };
  const state = {
    kind: legacyKind[params.get("kind")] ?? params.get("kind") ?? "",
    part: params.get("part") ?? "",
    assessment: params.get("assessment") ?? "",
    q: params.get("q") ?? "",
  };
  const syncUrl = () => {
    const q = new URLSearchParams({ from, to });
    for (const [k, v] of Object.entries(state)) if (v) q.set(k, v);
    history.replaceState(null, "", `#/momenten?${q}`);
  };

  const kindSel = select([["", t("events.filter.allKinds")], ["no_measurement", t("events.filter.noMeasurement")], ...KIND_ORDER.map((k) => [k, kindLabel(k)])], state.kind);
  const partSel = select([["", t("events.filter.allParts")], ...["breakfast", "lunch", "dinner", "snack"].map((p) => [p, dayPartLabel(p)])], state.part);
  const assSel = select([["", t("events.filter.allAssessments")], ["counted", t("events.filter.counted")], ["excluded", t("events.filter.excluded")], ...ASSESSMENTS.map((a) => [a, t(`common.assessment.${a}`)])], state.assessment);
  const search = h("input", { type: "search", value: state.q, placeholder: t("events.filter.searchPlaceholder"), autocomplete: "off" });
  const reset = h("button", { class: "btn ghost small", type: "button" }, t("events.filter.reset"));
  const count = h("p", { class: "muted small", role: "status" });

  const matches = (e) => {
    if (state.kind === "no_measurement" ? e.kind === "measurement" : state.kind && e.kind !== state.kind) return false;
    if (state.part && e.dayPart !== state.part) return false;
    if (state.assessment === "counted" ? !(e.kind === "meal" || e.kind === "exercise") || e.exclusion !== null
      : state.assessment === "excluded" ? e.exclusion === null
        : state.assessment && e.assessment !== state.assessment) return false;
    const q = state.q.trim().toLowerCase();
    if (q) {
      const hay = [e.description, e.suggested?.name, e.exclusionText, kindLabel(e.kind), e.dayPart ? dayPartLabel(e.dayPart) : ""].join(" ").toLowerCase();
      if (!q.split(/\s+/).every((w) => hay.includes(w))) return false;
    }
    return true;
  };

  const carbsText = (e) => e.carbs === null ? ""
    : `${e.carbsQuality === "lower_bound" ? "≥ " : ""}${grams(e.carbs)}${e.carbsQuality === "estimated" ? " " + t("library.recipe.estimateMark") : e.carbsQuality === "suggested" ? ` ${t("events.suggestedMark")}` : ""}`;
  const row = (e) => dataRow([localTimeKey(e), kindLabel(e.kind), e.dayPart ? dayPartLabel(e.dayPart) : null,
    e.description, e.carbs, e.bolus || null, e.basal || null, e.start, e.peak, e.after2h, e.rise, e.lowest, e.drop,
    e.assessment ? t(`common.assessment.${e.assessment}`) : null],
    h("td", { class: "num" }, h("a", { href: `#/logboek?date=${e.localDate}` }, `${fmtDate(e.localDate)} ${fmtMinute(e.localMinute)}`),
      e.editable ? h("div", {class:"moment-tools"}, momentActions(e, reload, true)) : null),
    h("td", {}, kindPill(e.kind)),
    h("td", {}, e.dayPart ? dayPartLabel(e.dayPart) : ""),
    h("td", {}, e.description,
      e.suggested && e.logEntryId === null ? h("div", { class: "muted small" }, t("events.suggestion", { name: e.suggested.name })) : null,
      e.activityId ? h("div", { class: "small" }, h("a", { href: `#/trainingen?id=${e.activityId}` }, t("events.openChart"))) : null),
    h("td", { class: "n" }, carbsText(e)),
    h("td", { class: "n" }, e.bolus ? n(e.bolus, 2) : ""),
    h("td", { class: "n" }, e.basal ? n(e.basal, 2) : ""),
    h("td", { class: `n ${gClass(e.start, s)}` }, gl(e.start)),
    h("td", { class: `n ${gClass(e.peak, s)}` }, gl(e.peak)),
    h("td", { class: `n ${gClass(e.after2h, s)}` }, gl(e.after2h)),
    h("td", { class: "n" }, gdelta(e.rise)),
    h("td", { class: `n ${gClass(e.lowest, s)}` }, gl(e.lowest)),
    h("td", { class: "n" }, gdiff(e.drop)),
    h("td", {}, assessmentPill(e.assessment),
      e.exclusionText ? h("div", { class: "muted small" }, t("events.notCounted", { reason: e.exclusionText })) : null));

  const tbody = h("tbody");
  const table = h("div", { class: "table-wrap" }, sortableTable({ class: "data m-momenten" },
    h("thead", {}, h("tr", {}, EV_COLS.map((c, i) => th("events", c, i >= 4 && i <= 12 ? "n" : "")))),
    tbody));

  const update = () => {
    const evs = d.events.filter(matches);
    tbody.replaceChildren(...(evs.length ? evs.map(row) : [h("tr", {}, h("td", { colspan: EV_COLS.length, class: "empty" }, t("events.noMatch")))]));
    table.querySelector("table").resort();
    count.textContent = t("events.filter.count", { shown: evs.length, total: d.events.length, count: d.events.length });
    reset.hidden = !Object.values(state).some(Boolean);
  };
  const on = (key, el, ev = "change") => el.addEventListener(ev, () => {
    state[key] = el.value;
    syncUrl();
    update();
  });
  on("kind", kindSel);
  on("part", partSel);
  on("assessment", assSel);
  on("q", search, "input");
  reset.addEventListener("click", () => {
    for (const k of Object.keys(state)) state[k] = "";
    kindSel.value = partSel.value = assSel.value = search.value = "";
    syncUrl();
    update();
  });

  const filterOpen = !isPhone() || Object.values(state).some(Boolean);
  const filters = h("details", { class: "more card", open: filterOpen },
    h("summary", {}, t("events.filter.title")),
    h("div", { class: "toolbar" },
      field(t("events.filter.kind"), kindSel),
      field(t("events.filter.part"), partSel),
      field(t("events.filter.assessment"), assSel),
      field(t("events.filter.search"), search),
      reset),
    count);

  const head = pageHead(t("events.kicker"), t("events.title"), t("events.intro", { hours: n(s.windowHours, 0), count: s.windowHours }),
    ...rangeControls("events", "momenten", from, to, () => Object.entries(state)));
  const note = h("p", { class: "muted small" }, t("events.note", { hours: n(s.overlapHours), unit: unitLabel() }));
  update();
  root.replaceChildren(head, screenIntro("events") ?? "",
    d.events.length ? h("div", { class: "stack" }, filters, note, h("div", {}, columnsToggle(table), table))
      : h("div", { class: "card empty" }, t("events.empty")));
  let version = 0;
  async function reload() {
    const request = ++version;
    const next = await get(`/api/v1/events?from=${from}&to=${to}`);
    if (!head.isConnected || request !== version || !Array.isArray(next.events)) return;
    if (!table.isConnected && next.events.length) return eventsView(root, params);
    d.events = next.events;
    update();
  }
  onLive(head, reload);
}

// ---------- Dagoverzicht ----------

const DAY_COLS = [
  "date", "carbs", "bolus", "basal", "otherInsulin", "insulinTotal", "mean", "inRange", "belowRange", "morning",
  "nightLowest", "lowest", "highest", "fingerMean", "fingerLow", "exerciseMin", "steps", "sleep", "recovery", "meals", "bigPeaks",
];

export async function daysView(root, params) {
  const { from, to } = rangeFromParams(params);
  const [d, s] = await Promise.all([get(`/api/v1/days?from=${from}&to=${to}`), get("/api/v1/settings")]);
  const head = pageHead(t("days.kicker"), t("days.title"), t("days.intro"), ...rangeControls("days", "dagen", from, to));
  const sport = new Map((d.sport ?? []).map((x) => [x.date, x]));
  const rows = [...d.days].reverse();
  const total = (f) => d.days.reduce((a, x) => a + f(x), 0);
  const minutes = (value, estimated) => estimated ? t("days.exerciseEstimate", { total: n(value, 0), minutes: n(estimated, 0) }) : n(value, 0);
  const table = h("div", { class: "table-wrap" }, sortableTable({ class: "data m-dagen" },
    h("thead", {}, h("tr", {}, DAY_COLS.map((c, i) => th("days", c, i ? "n" : "")))),
    h("tbody", {}, rows.map((x) => {
      const sp = sport.get(x.date);
      const intake = carbDisplay(x);
      return dataRow([x.date, intake.hasValue ? x.carbs : null, x.bolus || null, x.basal || null, x.otherInsulin || null, x.insulinTotal || null,
        x.sensor.mean, x.sensor.inRange, x.sensor.belowRange, x.fasting, x.nightLowest, x.sensor.min, x.sensor.max,
        x.logged.n ? x.logged.mean : null, x.logged.n ? x.logged.low : null, x.exerciseMin || null, sp?.wellness?.steps,
        sp?.sleep?.periods ? sp.sleep.durationS : null, sp?.wellness?.balanceAvg, x.meals || null, x.bigPeaks || null],
        h("td", { class: "num" }, h("a", { href: `#/logboek?date=${x.date}` }, fmtDate(x.date))),
        h("td", { class: "n" }, intake.value,
          x.carbsEstimateCount || x.mealsWithoutCarbs ? h("div", { class: "small muted" }, intake.detail) : null),
        h("td", { class: "n" }, x.bolus ? n(x.bolus, 2) : ""),
        h("td", { class: "n" }, x.basal ? n(x.basal, 2) : ""),
        h("td", { class: "n" }, x.otherInsulin ? n(x.otherInsulin, 2) : ""),
        h("td", { class: "n" }, x.insulinTotal ? n(x.insulinTotal, 2) : "",
          x.insulinUncertain?h("div",{class:"small"},t("library.personalInsulin.partial")):null),
        h("td", { class: `n ${gClass(x.sensor.mean, s)}` }, gl(x.sensor.mean)),
        h("td", { class: "n" }, pct(x.sensor.inRange)),
        h("td", { class: `n ${x.sensor.belowRange >= 0.04 ? "lo" : ""}` }, pct(x.sensor.belowRange, 1)),
        h("td", { class: "n" }, gl(x.fasting)),
        h("td", { class: `n ${gClass(x.nightLowest, s)}` }, gl(x.nightLowest)),
        h("td", { class: `n ${gClass(x.sensor.min, s)}` }, gl(x.sensor.min)),
        h("td", { class: `n ${gClass(x.sensor.max, s)}` }, gl(x.sensor.max)),
        h("td", { class: "n" }, x.logged.n ? gl(x.logged.mean) : ""),
        h("td", { class: `n ${x.logged.low ? "lo" : ""}` }, x.logged.n ? String(x.logged.low) : ""),
        h("td", { class: "n" }, x.exerciseMin ? minutes(x.exerciseMin, x.estimatedExerciseMin) : ""),
        h("td", { class: "n" }, sp?.wellness?.steps != null ? n(sp.wellness.steps, 0) : ""),
        h("td", { class: "n" }, sp?.sleep?.periods ? n(sp.sleep.durationS / 3600, 1) : ""),
        h("td", { class: "n" }, sp?.wellness?.balanceAvg != null ? `${n(sp.wellness.balanceAvg, 0)}%` : ""),
        h("td", { class: "n" }, x.meals || ""),
        h("td", { class: "n" }, x.bigPeaks || ""));
    })),
    h("tfoot", {}, h("tr", {},
      h("td", {}, h("b", {}, t("days.total"))),
      h("td", { class: "n" }, carbDisplay(Object.fromEntries(["carbs", "carbsKnownCount", "carbsEstimateCount", "carbsEstimated", "carbsConfirmed", "mealsWithoutCarbs", "partialCount", "carbsSuggestionCount"].map(k => [k, total(x => x[k])]))).value),
      h("td", { class: "n" }, n(total((x) => x.bolus), 2)),
      h("td", { class: "n" }, n(total((x) => x.basal), 2)),
      h("td", { class: "n" }, n(total((x) => x.otherInsulin), 2)),
      h("td", { class: "n" }, n(total((x) => x.insulinTotal), 2)),
      h("td", { colspan: 9 }),
      h("td", { class: "n" }, minutes(total((x) => x.exerciseMin), total((x) => x.estimatedExerciseMin ?? 0))),
      h("td", { colspan: 3 }),
      h("td", { class: "n" }, String(total((x) => x.meals))),
      h("td", { class: "n" }, String(total((x) => x.bigPeaks)))))));
  root.replaceChildren(head, screenIntro("days") ?? "", dayCalendar(d, s) ?? "", compactRows(table, [1, 6, 7, 15]),
    h("p", { class: "muted small" }, t("days.note", { from: s.fastingFrom, to: s.fastingTo, low: gl(s.low), high: gl(s.high), unit: unitLabel() })));
}
