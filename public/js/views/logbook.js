import { logExposure } from "./insulin-history.js";
import { P,availableTypes,emptyTypes,insulinError,linkActions,linkButton } from "./meal-insulin.js";
import {purposeLabel,purposeField} from "../food-purpose.js"
import { fold } from "../combobox.js";
import { logTimeline, logPeriods, healthRange } from "../log-timeline.js";
import { openLogMenu, openContextLog } from "../navigation-ui.js";
import { momentActions, editMoment, journalMoment, savedMoment, confirmRemoval } from "./moment-actions.js";
import { onLive } from "../live.js";
import {
  h, get, send, n, t, gl, glu, gdelta, gdiff, unitLabel, fmtDate, fmtMinute, pageHead, field, select, numVal, numCalc,
  invalidNumbers, notice, gClass, assessmentPill, kindPill, fmtStamp, addDays, todayLocal, nowHHMM, chosenDate, rememberDate,
} from "../lib.js";
import { has, glucoseValue, glucoseFromInput } from "../i18n.js";
import { screenIntro, info } from "../help.js";
import { ref } from "../ref.js";
import { describe as describeJournal, journalKindLabel, healthRow, healthSummary } from "./journal.js";
import { gramPortion } from "./recipe-details.js";
import { ratingRow } from "./meal-rating.js";
import { assistantButton } from "./meal-entry.js";

/** Day part (code) of a meal moment -> the stored logbook moment (Dutch value in log_entry.moment). */
const PART_MOMENT = { breakfast: "Voor ontbijt", lunch: "Voor lunch", dinner: "Voor avondeten", snack: "Tussendoor" };

/**
 * log_entry.moment holds Dutch words (src/logbook.ts MOMENTS; docs/i18n-server.md "Still Dutch only").
 * They are sent as stored and only shown translated; an unknown value is shown as it is.
 */
const MOMENT_SLUG = {
  "Nuchter": "fasting", "Voor ontbijt": "beforeBreakfast", "Na ontbijt": "afterBreakfast", "Voor lunch": "beforeLunch",
  "Na lunch": "afterLunch", "Voor avondeten": "beforeDinner", "Na avondeten": "afterDinner", "Tussendoor": "snack",
  "Voor slapen": "bedtime", "Nacht": "night", "Sport": "exercise", "Correctie": "correction", "Hypo": "hypo",
};
export function momentLabel(m) {
  if (!m) return "–";
  const key = `logbook.moment.${MOMENT_SLUG[m]}`;
  return MOMENT_SLUG[m] && has(key) ? t(key) : m;
}

const SOURCE = { libre: "libre", journal: "journal", suunto: "suunto", garmin: "garmin", log: "log" };
const units1 = (v) => n(v, v % 1 ? 1 : 0);

const L = (key, p) => t("logbook.timeline." + key, p);
const PAGE = 40;

export async function logbookView(root, params, filters = {}) {
  const date = params.get("date") || chosenDate();
  const days = logPeriods.includes(Number(params.get("days"))) ? Number(params.get("days")) : 1;
  const withDeleted = params.get("deleted") === "1";
  rememberDate(date);
  const to = addDays(date, 1), from = addDays(to, -days);
  const range = new URLSearchParams({ from, to });
  const url = "/api/v1/logbook?" + range;
  const load = (start, end) => get(`/api/v1/journal?from=${start}&to=${end}` + (withDeleted ? "&deleted=1" : ""));
  const readHealth = () => healthRange(load, from, days, addDays).catch(error => ({ error, entries:[] }));
  const [data, r, journal] = await Promise.all([get(url), ref(true), readHealth()]);
  if (!root.isConnected) return;
  const s = data.settings;
  const current = new URLSearchParams({ date, ...(days > 1 ? {days} : {}), ...(withDeleted ? { deleted:"1" } : {}) });
  const go = (day, length = days, deleted = withDeleted) => {
    filters.limit = PAGE;
    const q = new URLSearchParams({ date:day, ...(length > 1 ? {days:length} : {}), ...(deleted ? {deleted:"1"} : {}) });
    location.hash = "#/logboek?" + q;
  };
  const editorHost = h("div", {});
  const list = h("div", { class:"log-list" });
  const status = h("div", { role:"status" });
  const displayDate = day => days === 365 ? fmtStamp(Date.parse(day + "T12:00:00Z"), "dateLong", "UTC") : fmtDate(day, false);
  const dateTitle = days === 1 ? fmtDate(date) : displayDate(from) + " – " + displayDate(date);
  const arrow = dir => h("button", { class:"btn secondary small", type:"button",
    onclick:() => go(addDays(date, days * dir)), "aria-label":t(dir < 0 ? "common.previousPeriod" : "common.nextPeriod") }, dir < 0 ? "‹" : "›");
  const period = select(logPeriods.map(k => [k, L("d" + k)]), days, {
    "aria-label":t("journal.period.label"), onchange:e => go(date, Number(e.target.value)) });
  const head = pageHead(t("logbook.kicker"), dateTitle, t("logbook.lead"),
    h("div", {class:"log-dates"}, arrow(-1),
      h("input", {type:"date", value:date, "aria-label":t(days === 1 ? "logbook.pickDate" : "journal.until"),
        onchange:e => e.target.value && go(e.target.value)}), arrow(1)),
    h("div", {class:"log-period"}, period),
    h("button", {type:"button", class:"btn log-new", "aria-haspopup":"dialog", onclick:() => {
      if (root.querySelector(".editor")) return savedMoment(t("logbook.manage.draft"));
      openLogMenu(reload, date);
    }}, t("logbook.newMoment")));
  head.classList.add("log-head");
  if (date !== todayLocal() || days > 1) head.querySelector("h1").append(
    h("button", {type:"button", class:"btn ghost small", onclick:() => go(todayLocal(), 1)}, t("common.today")));

  const reload = () => logbookView(root, current, filters);
  function openEditor(row, entry, ownerKey = row?.key, exercise = false) {
    if (!allowChange()) return savedMoment(t("logbook.manage.draft"));
    const form = logEditor({ date, row, entry, r, s, exercise, onSaved: (result, time) => {
      if (result?.version) savedMoment(t("logbook.manage.saved"), { store:"logbook", ...result }, time, reload);
      return reload();
    }, onCancel: (el) => el.remove() });
    // Below the row, not inside its grid, so the form gets the full width on a phone.
    const rowEl = row ? root.querySelector(`[data-key="${ownerKey}"]`) : null;
    if (rowEl) rowEl.after(form);
    else editorHost.append(form);
    form.querySelector(exercise ? "[data-duration]" : "input:not([disabled]), select")?.focus();
  }

  let updating = false;
  let items = [];
  const count = h("span", { class:"small muted", role:"status" });
  const search = h("input", { type:"search", autocomplete:"off", placeholder:L("find"),
    "aria-label":L("find"), value:filters.query ?? "" });
  const kindNames = ["meal", "insulin", "exercise", "measurement", "medication", "symptom", "stress", "wellbeing", "weight", "blood_pressure", "note", "interval"];
  const kindName = k => k === "interval" ? t("insights.selection.button")
    : ["exercise","measurement"].includes(k) ? t("common.kind." + k)
    : k === "medication" ? t("personal.medication") : journalKindLabel(k);
  const kind = select([["", L("all")], ...kindNames.map(k => [k, kindName(k)])], filters.kind,
    { "aria-label":L("type") });
  const reset = h("button", { class:"btn ghost small", type:"button", onclick:() => {
    search.value = kind.value = "";
    exposure.reset();
    kind.dispatchEvent(new Event("selectionrefresh"));
    filter();
    search.focus();
  } }, t("library.browse.reset"));
  const summary = h("details", { class:"log-health", open:filters.health, ontoggle:e => { filters.health = e.target.open; } },
    h("summary", {}, L("health"), " ", info("journal.list")));
  const more = h("button", { type:"button", class:"btn secondary small log-more",
    onclick:() => { filters.limit = (filters.limit ?? PAGE) + PAGE; showRows(); } });
  function filter() {
    filters.query = search.value;
    filters.kind = kind.value;
    filters.limit = PAGE;
    showRows();
  }
  search.addEventListener("input", filter);
  kind.addEventListener("change", filter);
  const allowChange = () => !updating && !root.querySelector(".editor");
  const exposure = logExposure(r,range,filters,filter);
  function showRows() {
    // A user can be adding a detail to a row while searching. Keep that form mounted.
    const editor = list.querySelector(".editor");
    if (editor) editorHost.append(editor);
    const words = fold(filters.query ?? "").split(/\s+/).filter(Boolean);
    const matches = items.filter(item => exposure.matches(item) && (!filters.kind || item.kind === filters.kind ||
      (filters.kind === "interval" && item.entry?.data?.intervalEndUtc)) && words.every(w => item.text.includes(w)));
    const shown = matches.slice(0, filters.limit ?? PAGE);
    list.replaceChildren();
    count.textContent = t("library.browse.results", {shown:shown.length, total:matches.length});
    reset.hidden = !filters.kind && !filters.query && !filters.baselineOnly;
    more.hidden = shown.length >= matches.length;
    more.textContent = L("more", { n: Math.min(PAGE, matches.length - shown.length) });
    if (!shown.length) list.append(h("div", {class:"empty"}, items.length ? t("common.nothingMatched") : L("empty")));
    let lastDate;
    for (const {row, entry, date:day} of shown) {
      if (days > 1 && day !== lastDate) {
        list.append(h("div", {class:"journal-day"}, h("h3", {}, days === 365 ? displayDate(day) : fmtDate(day)),
          h("a", {class:"small", href:"#/logboek?date=" + day}, L("day"))));
        lastDate = day;
      }
      // The usual post-event window is unrelated to a manually selected interval.
      const moment = entry ? healthRow(entry, reload, row && !entry.data.intervalEndUtc ? reactionView(row, s) : null) : rowView(row, s, openEditor, reload);
      const badge=exposure.badge({row,entry});
      if(badge) moment.append(badge);
      if(row&&!entry){
        const actions=linkActions(row,reload);
        if(actions)moment.append(actions);
      }
      if (row?.mealLinks?.length) moment.append(mealLinkPanel(row, updateLink));
      if (row?.workout) moment.append(workoutLinkPanel(row, updateLink, reload));
      list.append(moment);
    }
  }

  function index(rows, health) {
    status.replaceChildren();
    if (health.error) status.append(notice(L("partial"), "warn"));
    if (health.limited) status.append(notice(L("limited"), "warn"));
    summary.hidden = !!health.error || days === 1;
    if (!summary.hidden) {
      summary.replaceChildren(summary.firstElementChild);
      summary.append(...healthSummary(health).filter(Boolean));
    }
    items = logTimeline(rows, health.entries, withDeleted).map(item => {
      const {entry, row} = item;
      const kind = entry?.data?.topic === "medication" ? "medication" : entry?.kind ?? row.kind;
      const source = entry ? t(entry.source === "app" ? "journal.source.app" : "journal.source.assistant") : t("logbook.source." + row.source);
      const text = fold([item.date, entry?.data.allDay ? t("journal.allDay") : entry?.time ?? fmtMinute(row.localMinute), kindName(kind), source, entry?.text,
        entry?.data.intervalEndUtc ? t("insights.selection.button") : "",
        entry ? describeJournal(entry) : row.description, row?.entry?.note, row?.entry?.mealName, row?.entry?.insulinName,
        ...(!entry ? detailLines(row) : []), ...(row?.mealLinks ?? []).map(part => part.note),
        ...(row?.workout?.parts ?? []).map(part => part.description)].filter(Boolean).join(" "));
      return { ...item, date:entry?.data.allDay && item.date<from ? from : item.date, kind, text };
    });
    showRows();
  }
  async function updateLink(row, source, action, message) {
    if (updating) return;
    if (root.querySelector(".editor")) {
      message.textContent = t("logbook.merge.closeEditor");
      return;
    }
    updating = true;
    message.textContent = t("logbook.merge.busy");
    const buttons = list.querySelectorAll(".moment-link button");
    for (const button of buttons) button.disabled = true;
    try {
      if (source.token) await send("POST", "/api/v1/logbook/workout-link", { date:row.localDate, action, token: source.token });
      else await send("POST", "/api/v1/logbook/meal-link", {
        action, logEntryId: row.entry.id, updatedAt: row.entry.updatedAt, libreRecordId: source.id,
      });
      // Recompute the selected period's reactions and proposals, retaining the current scroll position.
      const [fresh, health] = await Promise.all([get(url), readHealth(), exposure.refresh()]);
      if (!list.isConnected) return;
      index(fresh.rows, health);
      const panel = list.querySelector(`[data-key="${row.key}"] .moment-link`);
      panel?.querySelector("button")?.focus({ preventScroll: true });
      panel?.scrollIntoView({ block: "nearest" });
    } catch (err) {
      message.textContent = t(err.status === 409 ? "logbook.merge.stale" : "logbook.merge.failed");
    } finally {
      updating = false;
      for (const button of buttons) button.disabled = false;
    }
  }
  await exposure.refresh();
  index(data.rows, journal);
  onLive(list, async () => {
    const ready = () => list.isConnected && allowChange() && !list.contains(document.activeElement)
      && !list.querySelector("details[open]") && !document.querySelector("dialog[open]");
    if (!ready()) return;
    const [fresh, health] = await Promise.all([get(url), readHealth(), exposure.refresh()]);
    if (ready() && Array.isArray(fresh.rows)) index(fresh.rows, health);
  });

  const listCard = h("section", { class:"card log-timeline" },
    h("div", { class:"card-head" },
      h("h2", {}, L("title"), " ", info("logbook.dayList")), count),
    h("div", { class:"log-controls" }, search, kind, reset),
    exposure.controls,
    h("details", { class:"log-options", open:withDeleted }, h("summary", {}, L("options")),
      h("label", { class:"check journal-toggle" },
        h("input", {type:"checkbox", checked:withDeleted, onchange:e => go(date, days, e.target.checked)}),
        t("journal.showDeleted")),
      h("p", {class:"muted small"}, L("deletedHint")),
      h("div", {class:"toolbar"}, h("a", {href:"#/lichaam"}, t("nav.route.lichaam")),
        h("button", {type:"button", class:"btn secondary small", onclick:() => openEditor(null,null)}, t("nav.task.full")))),
    status, summary, list, more);

  root.replaceChildren(head, screenIntro("logbook") ?? "", editorHost, listCard);
  const preset = params.get("context");
  if (params.has("journalEdit") || preset) {
    history.replaceState(null, "", "#/logboek?" + current);
    if (params.has("journalEdit")) {
      const entry = journal.entries.find(x => x.id === Number(params.get("journalEdit")) && x.deletedAt == null);
      if (entry) editMoment(journalMoment(entry), reload);
      else status.append(notice(t("logbook.manage.changed"), "warn"));
    } else openContextLog(preset, date, reload);
    return;
  }
  // From Today ("Aanpassen" on a scheduled insulin dose): open that entry's editor.
  const editId = Number(params.get("edit"));
  const editRow = editId ? data.rows?.find((x) => x.entry?.id === editId) : null;
  if (editRow) {
    openEditor(editRow, editRow.entry);
    history.replaceState(null, "", "#/logboek?" + current);
  }
  if (params.get("new") === "1") {
    openEditor(null, null, null, params.get("mode") === "exercise");
    // Coming from Maaltijden ("Kies in logboek"): preselect the meal that was just saved.
    const chosen = r.meals.find((m) => String(m.id) === params.get("meal"));
    if (chosen) {
      const mealField = editorHost.querySelector("select[data-meal]");
      mealField.value = String(chosen.id);
      mealField.dispatchEvent(new Event("change"));
      const multiple=Number(params.get("portion"));
      const amount=editorHost.querySelector("[data-recipe-portion]");
      if (amount && multiple>0 && multiple<=10) {
        amount.value=String(multiple);
        amount.dispatchEvent(new Event("input"));
      }
    }
    history.replaceState(null, "", "#/logboek?" + current);
  }
}

function mealLinkPanel(row, updateLink) {
  const merged = row.entry.mergedLibreUtc != null;
  const message = h("div", { role: "status", class: "small" });
  const button = merged ? t("logbook.merge.undo") : t("logbook.merge.action");
  return h("div", { class: "moment-link" + (merged ? " is-merged" : "") },
    merged ? null : h("div", {}, h("strong", {}, t("logbook.merge.question")), " ",
      h("span", { class: "muted small" }, t("logbook.merge.keep", { time: row.entry.time }))),
    row.mealLinks.map((source) => {
      const carbs = source.carbs != null ? t("logbook.detail.carbs", { value: n(source.carbs, 1) }) : null;
      const label = [t("logbook.source.libre"), fmtMinute(source.minute), source.note,
        merged && carbs ? t("logbook.merge.ignored", { carbs }) : carbs].filter(Boolean).join(" · ");
      return h("div", { class: "moment-link-choice" },
        h("span", {}, merged ? t("logbook.merge.linked", { source: label }) : label),
        h("button", { class: merged ? "btn secondary small" : "btn small", type: "button",
          "aria-label": button + " · " + label,
          onclick: () => updateLink(row, source, merged ? "unlink" : "merge", message) }, button));
    }),
    message);
}

function workoutLinkPanel(row, updateLink, reload) {
  const { parts, options, alternatives, undo } = row.workout;
  const message = h("div", { role: "status", class: "small" });
  const label = (source) => [t(`logbook.source.${source.source}`), fmtMinute(source.localMinute), source.description].filter(Boolean).join(" · ");
  const choice = (option) => h("div", { class: "moment-link-choice" },
    h("div", {}, option.sources.map((part) => h("div", {}, label(part)))),
    h("button", { class: "btn small", type: "button",
      "aria-label": t("logbook.merge.action") + " · " + option.sources.map(label).join(" + "),
      onclick: () => updateLink(row, option, "merge", message) }, t("logbook.merge.action")));
  const all = options.length > 1 && options[0].sources.length === 2;
  return h("div", { class: "moment-link" + (undo ? " is-merged" : "") },
    undo ? h("div", { class: "moment-link-choice" },
      h("strong", {}, t("logbook.workout.linked")),
      h("button", { class: "btn secondary small", type: "button",
        onclick: () => updateLink(row, { token: undo }, "unlink", message) }, t("logbook.merge.undo"))) : null,
    parts.map((part) => h("div", { class: "moment-link-choice" },
      h("div", {}, h("div", {}, label(part)), h("div", { class: "small muted" }, detailLines(part).join(" · "))),
      part.entry ? momentActions(part, reload) : null)),
    options.length ? h("div", { class: "workout-question" },
      h("strong", {}, t("logbook.workout.question")), " ",
      h("span", { class: "small muted" }, t(row.activityId ? "logbook.workout.watch" : "logbook.workout.manual"))) : null,
    all ? [choice(options[0]), h("details", {}, h("summary", {}, t("logbook.workout.choose")), options.slice(1).map(choice))]
      : options.map(choice),
    alternatives.length ? h("details", {}, h("summary", {}, t("logbook.workout.other")),
      h("p", { class: "small muted" }, t("logbook.workout.check")), alternatives.map(choice)) : null,
    message);
}

function workoutMetrics(row) {
  const w = row.workoutStats;
  if (!w) return null;
  const metrics = [
    w.energyKcal != null ? n(w.energyKcal, 0) + " kcal" : null,
    w.pte != null ? t("logbook.workout.effect", { value: n(w.pte, 1) }) : null,
    w.peakEpoc != null ? "EPOC " + n(w.peakEpoc, 0) + " ml/kg" : null,
  ].filter(Boolean);
  const g = row.workoutGlucose;
  return [
    metrics.length ? h("p", { class: "muted small" }, metrics.join(" · ")) : null,
    g?.incomplete ? h("p", { class: "small muted" }, g.incomplete) : null,
    g && !g.incomplete ? h("p", { class: "small" }, t("logbook.workout.glucose",
      { start: gl(row.start), end: glu(g.end) }), g.lowest != null ? " · " + t("logbook.workout.lowest", { value: glu(g.lowest) }) : "") : null,
    h("a", { class: "small", href: `#/trainingen?id=${row.activityId}` }, t("logbook.workout.chart")),
  ];
}

function detailLines(row) {
  const e = row.entry;
  const details = [];
  if (e?.moment) details.push(momentLabel(e.moment));
  if (row.exerciseEstimated) details.push(t(row.description === t("today.quick.lunchWalk") ? "logbook.editor.walkEstimate" : "logbook.detail.lunchWalk", { minutes: row.exerciseMin }));
  if (row.carbs !== null) {
    const v = n(row.carbs, 1);
    details.push(row.carbsQuality === "lower_bound" ? t("logbook.detail.carbsAtLeast", { value: v })
      : row.carbsQuality === "estimated" ? t("logbook.detail.carbs", { value: v }) + " " + t("library.recipe.estimateMark")
      : row.carbsQuality === "suggested" ? t("logbook.detail.carbsSuggested", { value: v })
        : t("logbook.detail.carbs", { value: v }));
  } else if (row.kind === "meal") details.push(t("logbook.detail.carbsUnknown"));
  if (row.unverified) details.push(t("logbook.detail.unverified"));
  if (row.bolus) details.push(t("logbook.detail.bolus", { value: n(row.bolus, 2) }));
  if (row.basal) details.push(t("logbook.detail.basal", { value: n(row.basal, 2) }));
  if (row.otherInsulin) details.push(t("logbook.detail.otherInsulin", { value: n(row.otherInsulin, 2) }));
  if (row.loggedGlucose !== null) details.push(t("logbook.detail.fingerPrick", { value: glu(row.loggedGlucose) }));
  if (e?.glucose2h !== null && e?.glucose2h !== undefined) details.push(t("logbook.detail.glucose2h", { value: glu(e.glucose2h) }));
  return details;
}

function reactionView(row, s) {
  return row.start !== null
    ? h("div", { class: "react" },
      h("div", {}, t("logbook.react.start"), " ", h("b", { class: gClass(row.start, s) }, gl(row.start)),
        row.peak !== null ? [" → ", t("logbook.react.peak"), " ", h("b", { class: gClass(row.peak, s) }, gl(row.peak))] : null,
        " ", h("span", { class: "small" }, unitLabel())),
      row.rise !== null
        ? h("div", {}, t("logbook.react.rise", { value: gdelta(row.rise) }), row.after2h !== null ? ` · ${t("logbook.react.after2h", { value: gl(row.after2h) })}` : "")
        : null,
      h("div", {}, assessmentPill(row.assessment)),
      row.exclusion ? h("div", { class: "muted small" }, t("logbook.react.excluded", { reason: row.exclusionText ?? "" })) : null)
    : h("div", { class: "react" }, t("logbook.react.noSensor"));

}

function rowView(row, s, openEditor, reload) {
  const e = row.entry;
  const details = detailLines(row);
  return h("div", { class: "moment", "data-key": row.key },
    h("div", { class: "time" }, fmtMinute(row.localMinute)),
    h("div", { class: "what" },
      h("div", {}, kindPill(row.kind), " ",
        h("span", { class: "pill src" }, t(`logbook.source.${SOURCE[row.source] ?? "log"}`)),
        e && row.source === "libre" ? [" ", h("span", { class: "pill src" }, t("logbook.complemented"))] : null),
      h("p", {}, row.description || t("logbook.noDescription")),
      workoutMetrics(row),
      row.suggested && !e?.mealName ? h("p", { class: "muted small" }, t("logbook.suggestedMeal", { name: row.suggested.name, carbs: n(row.suggested.carbs, 0) })) : null,
      details.length ? h("p", { class: "muted small" }, details.join(" · ")) : null,
      e?.mealName ? ratingRow(e) : null,
      row.workout?.parts.some((part) => part.entry) ? null : row.editable ? momentActions(row, reload)
        : row.source === "journal" ? null : h("button", { class: "btn ghost small", type: "button", onclick: () => openEditor(row, e) }, t("logbook.complement"))),
    reactionView(row, s));
}

/** A form field with its (i) next to the label. The input gets its own name, so the button is not read as part of it. */
function fld(label, input, helpKey, cls) {
  input.setAttribute("aria-label", label);
  return field(h("span", {}, label, helpKey ? [" ", info(helpKey)] : null), input, cls);
}

export function logEditor({ date, row, entry, r, s, exercise, onSaved, onCancel, compact = false }) {
  const t0 = entry ? entry.time : row ? fmtMinute(row.localMinute) : (date === todayLocal() ? nowHHMM() : "12:00");
  const d0 = entry ? entry.date : row ? row.localDate : date;
  const sugg = !entry?.mealName && row?.suggested ? row.suggested : null;
  const momentDefault = entry ? entry.moment : (row?.dayPart ? PART_MOMENT[row.dayPart] : row?.kind === "exercise" || exercise ? "Sport" : null);
  const g0 = (v) => (v === null || v === undefined ? "" : glucoseValue(v));

  const manual=availableTypes(r);
  const hiddenOriginal=entry?.insulinName&&!manual.some(i=>i.id===entry.insulinTypeId);
  const linkedLibre = Boolean(entry?.libreRecordId ?? row?.libreRecordId);
  const merged = entry?.mergedLibreUtc != null;
  const fromWatch = !!row?.activityId && !entry;
  const fixedWorkout = fromWatch || !!row?.workoutLink;
  const fixed = fixedWorkout ? t("logbook.workout.fixed") : merged ? t("logbook.merge.fixed") : linkedLibre ? t("logbook.editor.fixedToLibre") : null;
  const num = (attrs) => h("input", { type: "text", autocomplete: "off", ...attrs });
  const inp = {
    // A note on a Libre moment stays at that moment's date and time.
    date: h("input", { type: "date", value: d0, required: true, disabled: linkedLibre || fixedWorkout, title: fixed }),
    time: h("input", { type: "time", value: t0, required: true, disabled: linkedLibre || fixedWorkout, title: fixed }),
    // Values stay the stored Dutch words; only the labels are translated.
    moment: select([["", "–"], ...r.moments.map((m) => [m, momentLabel(m)])], momentDefault),
    glucose: num({ inputmode: "decimal", value: g0(entry?.glucose), placeholder: unitLabel() }),
    // An existing entry shows its saved meal snapshot; the catalogue may have changed since (GP-004).
    meal: select([["", t("common.none")], ...(entry && entry.mealName !== null
      ? [[entry.mealId ?? "snap", t(entry.carbsComplete === false ? "logbook.editor.mealSavedAtLeast" : "logbook.editor.mealSaved", { name: entry.mealName, carbs: n(entry.carbsMeal, 1) })]]
      : []), ...r.meals.filter((m) => !(entry && m.id === entry.mealId)).map((m) => [m.id, t(m.unknownItems ? "logbook.editor.mealOptionAtLeast" : "logbook.editor.mealOption", { name: m.name, carbs: n(m.carbs, 1) })])],
    entry ? (entry.mealName !== null ? (entry.mealId ?? "snap") : "") : ""),
    portion: num({ inputmode: "decimal", value: entry?.portion ?? "", placeholder: "1", "data-recipe-portion":"1" }),
    carbsExtra: num({ inputmode: "decimal", value: entry?.carbsExtra ?? "", placeholder: t("common.unit.carbs") }),
    // GP-030: eating or drinking around a workout; left empty unless the user says so.
    nutritionPurpose: purposeField(entry?.nutritionPurpose),
    sportPhase: select([["", "–"], ["before", t("logbook.sportPhase.before")], ["during", t("logbook.sportPhase.during")], ["after", t("logbook.sportPhase.after")]], entry?.sportPhase ?? ""),
    insulin: select([["", hiddenOriginal?entry.insulinName+" · "+P("off"):t("common.none")], ...manual.map((i) => [i.id, i.name])], hiddenOriginal?"":entry?.insulinTypeId ?? ""),
    units: num({ inputmode: "decimal", value: entry?.insulinUnits ?? "", placeholder: t("common.unit.insulin") }),
    exerciseMin: num({ "data-duration": "", inputmode: "numeric", value: entry?.exerciseMin ?? (fromWatch ? row.exerciseMin : ""), disabled: fixedWorkout,
      placeholder: row?.exerciseEstimated ? t("logbook.editor.walkEstimate", { minutes: row.exerciseMin }) : t("common.unit.minutes") }),
    exerciseType: h("input", { type: "text", value: entry?.exerciseType ?? (fromWatch ? row.workoutStats.label : ""), disabled: fixedWorkout, placeholder: t("logbook.editor.exerciseTypePlaceholder") }),
    // Grouped per category, so the 40+ factors are scannable.
    factor: h("select", {}, h("option", { value: "" }, t("common.none")),
      [...new Set(r.factors.map((f) => f.category))].map((c) => h("optgroup", { label: c },
        r.factors.filter((f) => f.category === c).map((f) => h("option", { value: f.id, selected: String(f.id) === String(entry?.factorId ?? "") }, f.name))))),
    glucose2h: num({ inputmode: "decimal", value: g0(entry?.glucose2h), placeholder: unitLabel() }),
    note: h("textarea", { rows: 2, placeholder: t("logbook.field.note") }, entry?.note ?? ""),
  };
  if(hiddenOriginal){
    inp.units.readOnly=true;
    inp.insulin.addEventListener("change",()=>{
      inp.units.readOnly=!inp.insulin.value;
      inp.units.value=inp.units.readOnly?entry.insulinUnits??"":"";
    });
  }
  const L = (k) => t(`logbook.field.${k}`);
  const total = h("div", { class: "muted small", "aria-live": "polite" });
  const doseBox = h("div", { "aria-live": "polite" });
  const msg = h("div", {});

  // Meal shown for an existing entry: its saved snapshot, not today's catalogue value (GP-004).
  const snapshot = entry && entry.mealName !== null ? { id: entry.mealId, name: entry.mealName, carbs: entry.carbsMeal, items: entry.mealItems, complete: entry.carbsComplete !== false } : null;
  const selectedMeal = () => {
    if (snapshot && String(snapshot.id ?? "snap") === inp.meal.value) return { ...snapshot, unknownItems: snapshot.complete ? 0 : 1 };
    return r.meals.find((x) => String(x.id) === inp.meal.value) ?? null;
  };
  inp.meal.setAttribute("data-meal", "");
  // A suggestion is never submitted unless chosen. Keep the portion field
  // separate so editing a portion or note cannot silently select a meal.
  const proposal = sugg ? h("div", { class: "wide" },
    h("span", { class: "small muted" }, t("logbook.suggestedMeal", { name: sugg.name, carbs: n(sugg.carbs, 1) })), " ",
    h("button", { type: "button", class: "btn secondary small", onclick: () => {
      inp.meal.value = String(sugg.id);
      inp.meal.dispatchEvent(new Event("change", { bubbles: true }));
    } }, t("logbook.acceptMeal"))) : null;
  const mealCarbs = () => {
    const m = selectedMeal();
    return m ? (m.carbs ?? 0) * (numCalc(inp.portion) ?? 1) : null;
  };
  const totalCarbs = () => {
    const a = mealCarbs();
    const b = numCalc(inp.carbsExtra);
    return a === null && b === null ? (row?.libreCarbs ?? null) : (a ?? 0) + (b ?? 0);
  };
  /** Carbs count as confirmed only without unknown ingredients and not as an untouched suggestion (GP-005). */
  const carbsComplete = () => {
    const m = selectedMeal();
    if (m && (m.unknownItems || m.recipe?.estimated || m.items?.some(i=>i.estimated))) return false;
    return true;
  };
  /** Glucose typed in the chosen unit, as mmol/L (null when empty or not a number). */
  const glucoseMmol = () => {
    const v = numCalc(inp.glucose);
    return v === null ? null : glucoseFromInput(v);
  };
  let timer = null;
  let doseSeq = 0;
  const refresh = () => {
    const invalidWeight = Boolean(weighed.querySelector("input:invalid"));
    const tc = invalidWeight ? null : totalCarbs();
    const m = selectedMeal();
    if (proposal) proposal.hidden = Boolean(m);
    total.replaceChildren(
      t("logbook.editor.total", { value: tc === null ? "–" : t(m && m.unknownItems ? "logbook.editor.gramsAtLeast" : "logbook.editor.grams", { value: n(tc, 1) }) }),
      m && m.unknownItems ? t("logbook.editor.unknownItems", { count: m.unknownItems }) : "",
      m?.recipe?.estimated || m?.items?.some(i=>i.estimated) ? " · " + t("library.recipe.estimated") : "",
      row?.libreCarbs != null && (inp.meal.value || inp.carbsExtra.value) ? t("logbook.editor.libreHad", { carbs: n(row.libreCarbs, 0) }) : "",
    );
    const g = glucoseMmol();
    const low = g !== null && g < s.low;
    msg.replaceChildren(low ? notice(t("logbook.editor.belowLow", { value: glu(s.low) }), "error") : "");
    if (!s.dose.enabled) return;
    clearTimeout(timer);
    // Never leave a number on screen that belongs to other input; only the latest request may render.
    doseBox.replaceChildren();
    const mine = ++doseSeq;
    if (invalidWeight) return;
    if (m?.items?.some((i) => i.nevo)) {
      doseBox.replaceChildren(notice(t("logbook.dose.nevo")));
      return;
    }
    timer = setTimeout(async () => {
      if (invalidNumbers({ [L("glucose")]: inp.glucose, [L("portion")]: inp.portion, [L("carbsExtra")]: inp.carbsExtra }).length) {
        if (mine === doseSeq) doseBox.replaceChildren(notice(t("logbook.dose.invalid"), "error"));
        return;
      }
      // POST body: glucose and carbs never go into a URL (GP-025). Glucose always in mmol/L.
      const q = { date: inp.date.value, time: inp.time.value, carbs: tc, glucose: g, carbsComplete: carbsComplete(), exclude: entry ? entry.id : null,
        mealId: m ? (m.id ?? "snap") : null, portion: numCalc(inp.portion), carbsExtra: numCalc(inp.carbsExtra) };
      try {
        const d = await send("POST", "/api/v1/logbook/dose", q);
        if (mine === doseSeq) doseBox.replaceChildren(doseView(d));
      } catch (err) {
        if (mine === doseSeq) doseBox.replaceChildren(notice(err.message, "error"));
      }
    }, 250);
  };
  const weighed = gramPortion(inp.meal, inp.portion, selectedMeal);
  const confirmBasal = entry?.basalStatus==="auto" ? h("input",{type:"checkbox"}) : null;
  if(confirmBasal) for(const el of [inp.date,inp.time,inp.insulin,inp.units]) {
    el.addEventListener("input",()=>{confirmBasal.checked=false});
    el.addEventListener("change",()=>{confirmBasal.checked=false});
  }
  inp.portion.addEventListener("change", refresh);
  inp.meal.addEventListener("change", refresh);
  for (const el of [inp.portion, inp.carbsExtra, inp.glucose, inp.time, inp.date]) el.addEventListener("input", refresh);

  let saving = false;
  const save = async (ev) => {
    ev.preventDefault();
    if (saving || !form.reportValidity()) return;
    const bad = invalidNumbers({
      [L("glucose")]: inp.glucose, [L("portion")]: inp.portion, [L("carbsExtra")]: inp.carbsExtra, [L("units")]: inp.units,
      [L("exerciseMin")]: inp.exerciseMin, [L("glucose2h")]: inp.glucose2h,
    });
    if (bad.length) {
      msg.replaceChildren(notice(t("logbook.editor.invalid", { fields: bad.join(", ") }), "error"));
      return;
    }
    // Glucose is typed in the chosen unit and stored in mmol/L.
    const gIn = (el) => glucoseFromInput(numVal(el));
    if (merged && !inp.meal.value && numVal(inp.carbsExtra) === null) {
      msg.replaceChildren(notice(t("logbook.merge.remove"), "error"));
      return;
    }
    const body = {
      date: inp.date.value, time: inp.time.value, moment: inp.moment.value || null,
      glucose: gIn(inp.glucose), mealId: inp.meal.value && inp.meal.value !== "snap" ? Number(inp.meal.value) : null,
      clearMeal: inp.meal.value === "" ? true : undefined,
      portion: inp.meal.value ? numVal(inp.portion) : null, carbsExtra: numVal(inp.carbsExtra),
      insulinTypeId: inp.insulin.value ? Number(inp.insulin.value) : hiddenOriginal?entry.insulinTypeId:null, insulinUnits: numVal(inp.units),
      exerciseMin: numVal(inp.exerciseMin), exerciseType: inp.exerciseType.value || null, sportPhase: inp.sportPhase.value || null, nutritionPurpose: inp.nutritionPurpose.value || null,
      factorId: inp.factor.value ? Number(inp.factor.value) : null, glucose2h: gIn(inp.glucose2h),
      note: inp.note.value || null, libreRecordId: entry?.libreRecordId ?? row?.libreRecordId ?? null,
    };
    try {
      saving = true;
      form.inert = true;
      form.setAttribute("aria-busy","true");
      let result;
      if (entry) await send("PUT", `/api/v1/logbook/${entry.id}`, { ...body, version:entry.updatedAt,
        workoutLink:row?.workoutLink ?? null, basalStatus:entry.basalStatus, confirmBasal:confirmBasal?.checked });
      else if (fromWatch) await send("POST", "/api/v1/logbook/workout-entry", {
        ...body, activityId: row.activityId, workoutStart: row.t, workoutLink: row.workoutLink,
      });
      else result = await send("POST", "/api/v1/logbook", body);
      form.removeAttribute("aria-busy");
      onSaved(result, body.time);
    } catch (err) {
      form.inert = false;
      form.removeAttribute("aria-busy");
      saving = false;
      const detail = insulinError(err)??(err.message === "scheduled_basal_invalid" ? t("today.basal.invalidEdit")
        : err.status === 409 ? t("logbook.manage.changed") : err.message);
      msg.replaceChildren(notice(detail, "error"));
      msg.scrollIntoView({block:"center"});
    }
  };
  const del = () => { if (!saving && entry && row?.editable) confirmRemoval(row, onSaved); };

  const composition = entry?.mealItems?.length
    ? h("details", { class: "wide small" }, h("summary", {}, t("logbook.editor.composition")),
      h("ul", {}, entry.mealItems.map((i) => h("li", {},
        t("logbook.editor.compositionItem", {
          ingredient: i.ingredient, amount: n(i.amount, 0), unit: i.unit,
          carbs: i.carbs === null ? t("logbook.detail.carbsUnknown") : t("logbook.detail.carbs", { value: n(i.carbs, 1) }),
        }),
        i.nevo ? h("div", { class: "muted" }, t("logbook.editor.nevoLine", { version: i.nevo.version, name: i.nevo.food.name, code: i.nevo.food.code }),
          i.nevo.carbsEdited ? t("logbook.editor.nevoEdited") : "") : null))))
    : null;

  const versions = entry?.id && entry.mealName ? mealVersions(entry.id) : null;

  const form = h("form", { class: "editor log-editor", onsubmit: save },
    h("h3", {}, fromWatch ? t("logbook.workout.add") : entry ? t("logbook.editor.titleEdit") : row ? t("logbook.editor.titleComplement") : t("logbook.editor.titleNew")),
    fixedWorkout ? h("p", { class: "muted small" }, t(fromWatch ? "logbook.workout.addNote" : "logbook.workout.fixed")) : null,
    row?.source === "libre" ? h("p", { class: "muted small" }, t("logbook.editor.libreUnchanged")) : null,
    h("div", { class: "form-grid" },
      fld(L("date"), inp.date), fld(L("time"), inp.time), fld(L("moment"), inp.moment, "logbook.moment"),
      fld(L("glucose"), inp.glucose, "logbook.glucose"),
      proposal,
      fld(L("meal"), inp.meal, "logbook.meal", "wide"), fld(L("portion"), inp.portion, "logbook.portion"),
      fld(L("carbsExtra"), inp.carbsExtra, "logbook.carbsExtra"), weighed,
      h("div", { class: "wide meal-link" }, total, assistantButton((meal) => {
        if (!inp.meal.isConnected) return;
        r.meals.unshift(meal);
        inp.meal.append(new Option(t("logbook.editor.mealOption", { name: meal.name, carbs: n(meal.carbs, 1) }), String(meal.id)));
        inp.meal.value = String(meal.id);
        inp.portion.value = "1";
        inp.meal.dispatchEvent(new Event("change", { bubbles: true }));
      }, true)),
      fld(purposeLabel(), inp.nutritionPurpose),
      fld(L("sportPhase"), inp.sportPhase, "logbook.sportPhase"),
      composition, versions,
      hiddenOriginal?h("div",{class:"wide muted small"},entry.insulinName+" · "+P("archival")):null,
      !manual.length?emptyTypes(r):null,
      !row&&!entry&&!exercise?linkButton(()=>({date:inp.date.value,time:inp.time.value,
        insulinTypeId:inp.insulin.value,mealId:Number(inp.meal.value)||null,portion:numVal(inp.portion)??1,
        carbsExtra:numVal(inp.carbsExtra),moment:inp.moment.value||null,sportPhase:inp.sportPhase.value||null,
        nutritionPurpose:inp.nutritionPurpose.value||null,note:inp.note.value}),onSaved):null,
      fld(L("insulin"), inp.insulin, "logbook.insulin"), fld(L("units"), inp.units),
      confirmBasal?h("label",{class:"check wide"},confirmBasal,P("confirmBasal")):null,
      row?.exerciseEstimated ? h("div", { class: "wide small muted" }, t("logbook.editor.walkHelp", { minutes: row.exerciseMin })) : null,
      fld(L("exerciseMin"), inp.exerciseMin, "logbook.exercise"), fld(L("exerciseType"), inp.exerciseType),
      fld(L("factor"), inp.factor, "logbook.factor", "wide"), fld(L("glucose2h"), inp.glucose2h, "logbook.glucose2h"),
      fld(L("note"), inp.note, null, "wide")),
    doseBox, msg,
    h("div", { class: "actions" },
      h("button", { class: "btn", type: "submit" }, t("common.save")),
      h("button", { class: "btn secondary", type: "button", onclick: () => onCancel(form) }, t("common.cancel")),
      !compact && entry ? h("button", { class: "btn danger", type: "button", onclick: del }, t("common.delete")) : null));
  if (compact && entry) {
    // Keep populated values up front. The full form remains available without
    // building a second, lossy representation of a historical meal.
    const grid = form.querySelector(".form-grid");
    const secondary = h("div", { class:"form-grid" });
    const main = new Set([inp.date, inp.time, inp.note]);
    if(confirmBasal)main.add(confirmBasal);
    const food = !!entry.mealName || entry.carbsExtra != null;
    if (food) for (const el of [inp.meal, inp.portion, inp.carbsExtra, inp.sportPhase, inp.nutritionPurpose]) main.add(el);
    if (entry.insulinName || entry.insulinUnits != null) { main.add(inp.insulin); main.add(inp.units); }
    if (entry.exerciseMin != null || entry.exerciseType) { main.add(inp.exerciseMin); main.add(inp.exerciseType); }
    for (const el of Object.values(inp)) if (el.value) main.add(el);
    for (const node of [...grid.children]) {
      if ([...main].some(el => node.contains(el))) continue;
      if (food && (node.contains(total) || node === weighed || node === composition)) continue;
      secondary.append(node);
    }
    if (secondary.children.length) {
      const extra = h("details", { class:"moment-extra wide" }, h("summary", {}, t("logbook.manage.extra")), secondary);
      secondary.addEventListener("invalid", () => { extra.open = true; }, true);
      grid.append(extra);
    }
  }
  refresh();
  return form;
}

/**
 * The opt-in dose calculator's answer (src/dose.ts). Reasons and warnings arrive translated from the server;
 * every status without a number shows no number at all (fail closed).
 */
function doseView(d) {
  const title = h("div", { class: "kicker" }, t("logbook.dose.title"), " ", info("logbook.dose"));
  const foot = h("p", { class: "muted small" }, t("logbook.dose.foot"));
  switch (d.status) {
    case "off": return "";
    case "nothing": return "";
    case "below_low": return h("div", { class: "dose" }, title, h("div", { class: "warn" }, t("logbook.dose.belowLow", { value: glu(d.glucose) })), foot);
    case "needs_glucose": return h("div", { class: "dose" }, title, h("div", { class: "warn" }, t("logbook.dose.needsGlucose")), foot);
    case "missing_settings": return h("div", { class: "dose" }, title, notice(t("logbook.reviewPause")), h("div", {}, t("logbook.dose.missingSettings", { list: d.missing.join(", ") })));
    case "blocked": return h("div", { class: "dose" }, title, h("div", { class: "warn" }, t("logbook.dose.blocked")), d.reasons.map((x) => h("div", { class: "warn" }, x)), foot);
    // Also fail closed if an old server is reached during a rolling update.
    case "ok": return notice(t("logbook.reviewPause"));
  }
  return "";
}

/** Earlier versions of what was eaten, read when opened. Corrections keep the original (src/logbook.ts, meal_revision). */
function mealVersions(id) {
  const box = h("details", { class: "wide small" }, h("summary", {}, t("logbook.versions.title")));
  box.addEventListener("toggle", async () => {
    if (!box.open || box.dataset.loaded) return;
    box.dataset.loaded = "1";
    try {
      const rows = await get(`/api/v1/nutrition/revisions/${id}`);
      if (!rows.length) return box.append(h("p", { class: "muted" }, t("logbook.versions.none")));
      box.append(h("p", { class: "muted" }, t("logbook.versions.note")), h("ul", {}, rows.map((r) => h("li", {},
        t("logbook.versions.line", { when: fmtStamp(r.changedAt, "short"), name: r.before.name ?? "–", portion: n(r.before.portion ?? 1, Number.isInteger(r.before.portion ?? 1) ? 0 : 2),
          carbs: `${r.before.complete === false ? "≥ " : ""}${n(r.before.carbs, 1)}` }), r.reason ? h("div", { class: "muted" }, r.reason) : null,
        r.before.items?.length ? h("div", { class: "muted" }, r.before.items.map((x) => `${x.ingredient} ${n(x.grams, 0)} g`).join(", ")) : null))));
    } catch (err) {
      delete box.dataset.loaded;
      box.append(notice(err.message, "error"));
    }
  });
  return box;
}
