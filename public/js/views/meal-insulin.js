// The same catalogue filtering and the same link editor serve all manual entry points.
import { historyButton } from "./insulin-history.js";
import {
  h,
  t,
  get,
  send,
  field,
  select,
  numVal,
  notice,
  n,
  glu,
  gdelta,
  unitLabel,
  todayLocal,
  fmtDate,
  fmtStamp,
} from "../lib.js";
import { has } from "../i18n.js";
import { panel } from "../panel.js";
import { ref, invalidateRef } from "../ref.js";

export const P = (k) => t("library.personalInsulin." + k);
export const availableTypes = (r, use) => r.insulins.filter((i) => i.enabledForEntry && (!use || i.useKind === use));
export const insulinError = (e) => (has("library.personalInsulin." + e.message) ? P(e.message) : null);
const button = (text, action, style = "secondary") =>
  h("button", { type: "button", class: "btn " + style, onclick: action }, text);
const input = (value = "", props = {}) => h("input", { value: value ?? "", autocomplete: "off", ...props });
const text = (value = "", required = false) => input(value, { maxlength: 80, required });
const num = (value = "", required = false) => input(value, { inputmode: "decimal", required });
const day = (value, required = false) => input(value, { type: "date", required });
const check = (el, label) => h("label", { class: "check" }, el, label);
const unit = (v) => (v == null ? "–" : String(v).replace(".", t("body.decimal")) + " " + P("unit"));
const selectProduct = (r, id) =>
  select([["", P("choose")], ...availableTypes(r, "bolus").map((i) => [i.id, i.name])], id, { required: true });
const message = () => h("div", { role: "status", "aria-live": "polite" });
function failure(msg, e) {
  msg.replaceChildren(notice(insulinError(e) ?? (e.status === 400 ? P("verify") : P("failed")), "error"));
  msg.scrollIntoView({ block: "nearest" });
}
export const emptyTypes = (r, close) =>
  h(
    "div",
    { class: "small" },
    P(availableTypes(r).length ? "noBolusChoice" : "empty"),
    " ",
    h("a", { href: "#/insuline", onclick: close }, P("manage")),
  );
const timing = (a) =>
  [a.minutesBefore == null ? "" : a.minutesBefore + " min", P(a.anchor === "main" ? "beforeMain" : "beforeFood")]
    .filter(Boolean)
    .join(" · ");
const describe = (a) =>
  [a.label, a.product, unit(a.minimum) + (a.minimum === a.maximum ? "" : " – " + unit(a.maximum)), timing(a)].join(
    " · ",
  );
export const lead = (i) =>
  i.leadMinutes == null ? P("unknownTime") : (i.leadMinutes > 0 ? "+" : "") + i.leadMinutes + " min · " + P(i.anchor);

export function agreementSection(r) {
  const card = h("section", { class: "card stack", id: "meal-agreements" }),
    msg = message();
  let current = r.mealAgreements ?? [],
    busy = false;
  async function save(data, msg, sheet) {
    if (busy) return;
    busy = true;
    try {
      const a = await send("POST", "/api/v1/meal-agreements", data);
      invalidateRef();
      current = [...current.filter((x) => x.id !== a.id), a];
      busy = false;
      sheet?.close();
      render();
    } catch (e) {
      failure(msg, e);
    } finally {
      busy = false;
    }
  }
  function edit(a) {
    const sheet = panel(P("agreementTitle"), "gp-insulin", () => busy);
    const props = {
      label: text(a?.label, true),
      context: text(a?.context, true),
      product: selectProduct(r, a?.typeId),
      minimum: num(a?.minimum, true),
      maximum: num(a?.maximum === a?.minimum ? "" : a?.maximum),
      anchor: select(
        [
          ["food", P("food")],
          ["main", P("main")],
        ],
        a?.anchor ?? "food",
      ),
      minutes: input(a?.minutesBefore, { type: "number", min: 0, max: 1440, step: 1 }),
      start: day(a?.effectiveFrom ?? todayLocal(), true),
      end: day(a?.effectiveUntil),
      source: text(a?.source ?? P("self"), true),
    };
    const status = message();
    const form = h(
      "form",
      {
        class: "stack",
        onsubmit: (e) => {
          e.preventDefault();
          save(
            {
              ...(a ? { id: a.id, version: a.version } : {}),
              label: props.label.value,
              context: props.context.value,
              typeId: Number(props.product.value),
              minimum: numVal(props.minimum),
              ...(props.maximum.value.trim() ? { maximum: numVal(props.maximum) } : {}),
              anchor: props.anchor.value,
              minutesBefore: numVal(props.minutes),
              effectiveFrom: props.start.value,
              effectiveUntil: props.end.value || null,
              source: props.source.value,
            },
            status,
            sheet,
          );
        },
      },
      h("p", { class: "small muted" }, P("agreementHelp")),
      ...Object.entries(props).map(([k, v]) => field(P(k), v)),
      status,
      h("button", { type: "submit", class: "btn" }, a?.status === "paused" ? P("resume") : t("common.save")),
    );
    sheet.content.append(form);
    sheet.open();
  }
  function render() {
    const canAdd = availableTypes(r, "bolus").length;
    card.replaceChildren(
      h("h2", {}, P("title") + " · " + P("agreementTitle")),
      h("p", { class: "muted small" }, P("agreementHelp")),
      historyButton(r) ?? "",
      ...current.map((a) =>
        h(
          "div",
          { class: "gp-agreement" },
          h("strong", {}, describe(a)),
          h(
            "p",
            { class: "small" },
            [
              a.context,
              a.effectiveFrom + (a.effectiveUntil ? " – " + a.effectiveUntil : ""),
              a.source,
              P("version") + " " + a.version,
              P(a.status),
            ].join(" · "),
          ),
          a.status === "archived"
            ? null
            : h(
                "div",
                { class: "toolbar" },
                canAdd ? button(a.status === "paused" ? P("resume") : t("common.edit"), () => edit(a)) : null,
                a.status === "active"
                  ? button(P("pause"), () => save({ id: a.id, version: a.version, status: "paused" }, msg))
                  : null,
                button(P("archive"), () => save({ id: a.id, version: a.version, status: "archived" }, msg), "ghost"),
              ),
        ),
      ),
      msg,
      canAdd ? button(P("new"), () => edit(null)) : emptyTypes(r),
    );
  }
  render();
  return card;
}

// Keep one key across transport retries of the same draft.
function writer() {
  const keys = new Map();
  return (data) => {
    const draft = JSON.stringify(data);
    if (!keys.has(draft)) keys.set(draft, crypto.randomUUID());
    return send("POST", "/api/v1/meal-insulin", { key: keys.get(draft), ...data });
  };
}
export function linkButton(draft, onSaved, label = P("link")) {
  return button(label, () => openLink(draft(), onSaved), "secondary gp-link-btn");
}
export function openMealForInjection(injection, today, onSaved, onStale) {
  return openLink({ date: today, injectionRef: injection.ref, fixedInjection: injection, onStale }, onSaved);
}
const stamp = (value) => fmtStamp(Date.parse(value), "short");
export function linkActions(row, onSaved) {
  const e = row.entry;
  const show = !!e && (!e.libreRecordId || e.mergedLibreUtc) && !e.exerciseMin && !e.basalStatus;
  const meal = show && !e.insulinUnits && (!!e.mealName || e.carbsExtra != null);
  const dose = show && e.insulinUse === "bolus" && e.insulinUnits && !e.mealName && e.carbsExtra == null;
  if (!meal && !dose && !row.possibleDuplicateOf?.length) return null;
  const msg = message(),
    save = writer();
  const links = meal ? (row.mealLink?.injections ?? []) : row.doseLink?.mealRef ? [row.doseLink] : [];
  return h(
    "div",
    { class: "gp-link-actions" },
    row.possibleDuplicateOf?.length ? notice(P("reviewDose"), "warn") : null,
    meal && row.mealLink?.bolusStatus === "none" ? h("small", {}, P("none")) : null,
    links.map((i) =>
      h(
        "div",
        { class: "gp-agreement" },
        h("b", {}, i.product + " · " + unit(i.units) + " · " + lead(i)),
        h(
          "div",
          { class: "small" },
          [
            i.context,
            P("injected") + " " + stamp(i.injectedAt),
            P("eaten") + " " + stamp(i.foodAt),
            i.mainAt ? P("main") + " " + stamp(i.mainAt) : null,
          ]
            .filter(Boolean)
            .join(" · "),
        ),
        button(
          P("unlink"),
          async (ev) => {
            ev.currentTarget.disabled = true;
            try {
              await save({ action: "unlink", mealRef: i.mealRef, injectionRef: i.ref });
              onSaved();
            } catch (e) {
              ev.target.disabled = false;
              failure(msg, e);
            }
          },
          "ghost small",
        ),
      ),
    ),
    msg,
    meal && (links.length || row.mealLink?.context || row.mealLink?.mainAt)
      ? button(P("editMeal"), () => editContext(row, onSaved), "ghost small")
      : null,
    meal || (dose && !links.length)
      ? linkButton(
          () => ({ date: e.date, time: e.time, [meal ? "mealRef" : "injectionRef"]: "log:" + e.id }),
          onSaved,
          links.length ? P("addDose") : dose ? P("later") : P("link"),
        )
      : null,
  );
}

function editContext(row, onSaved) {
  const current = row.mealLink,
    post = writer(),
    msg = message();
  let busy = false;
  const sheet = panel(P("editMeal"), "gp-insulin", () => busy);
  const local = current.mainAt ? new Date(current.mainAt) : null;
  const parts = local
    ? Object.fromEntries(
        new Intl.DateTimeFormat("en-GB", {
          timeZone: row.timeZone,
          year: "numeric",
          month: "2-digit",
          day: "2-digit",
          hour: "2-digit",
          minute: "2-digit",
          hourCycle: "h23",
        })
          .formatToParts(local)
          .map((p) => [p.type, p.value]),
      )
    : null;
  const date = day(parts ? [parts.year, parts.month, parts.day].join("-") : row.entry.date);
  const time = input(parts ? parts.hour + ":" + parts.minute : "", { type: "time" });
  const context = text(current.context);
  sheet.content.append(
    h(
      "form",
      {
        class: "stack",
        onsubmit: async (ev) => {
          ev.preventDefault();
          if (busy) return;
          busy = true;
          try {
            await post({
              mealRef: "log:" + row.entry.id,
              context: context.value.trim() || null,
              main: time.value ? { date: date.value, time: time.value } : null,
            });
            busy = false;
            sheet.close();
            onSaved();
          } catch (e) {
            busy = false;
            failure(msg, e);
          }
        },
      },
      h("strong", {}, row.entry.mealName ?? P("meal")),
      field(P("context"), context),
      field(P("main"), date),
      field(P("main"), time),
      button(
        P("removeMain"),
        () => {
          time.value = "";
        },
        "ghost small",
      ),
      msg,
      h("button", { type: "submit", class: "btn" }, t("common.save")),
    ),
  );
  sheet.open();
}

async function openLink(draft, onSaved) {
  let busy = false,
    version = 0,
    selected = null;
  const sheet = panel(P("link"), "gp-insulin", () => busy),
    msg = message(),
    post = writer();
  sheet.content.append(msg);
  sheet.open();
  let r;
  try {
    r = await ref(true);
  } catch (e) {
    failure(msg, e);
    return;
  }
  const when = draft.date || todayLocal();
  const fixed = draft.fixedInjection;
  let stale = false;
  const meal = select(
    [
      ["new", P("newMeal")],
      ["existing", P("existingMeal")],
      ...(fixed ? [] : [["later", P("later")]]),
    ],
    draft.mealRef ? "existing" : draft.injectionFirst ? "later" : "new",
  );
  const dose = select(
    [
      ["existing", P("existingDose")],
      ["new", P("newDose")],
      ["unknown", P("mealOnly")],
      ["none", P("none")],
    ],
    draft.injectionRef || draft.mealRef
      ? "existing"
      : draft.injectionFirst || availableTypes(r, "bolus").length
        ? "new"
        : "unknown",
  );
  const date = day(when),
    foodDate = day(when, true),
    foodTime = input(draft.injectionFirst || draft.injectionRef ? "" : draft.time, { type: "time", required: true });
  const doseDate = day(when, true),
    doseTime = input(draft.injectionFirst ? draft.time : "", { type: "time", required: true });
  const mainDate = day(when),
    mainTime = input("", { type: "time" });
  const product = selectProduct(r, draft.insulinTypeId),
    units = num("", true),
    confirmed = input("", { type: "checkbox", required: true });
  const recipe = select([["", t("common.none")], ...r.meals.map((m) => [m.id, m.name])], draft.mealId);
  const name = text(),
    carbs = num(draft.carbsExtra),
    portion = num(draft.portion ?? 1),
    context = text();
  const note = h("textarea", { rows: 2, maxlength: 500 }, draft.note ?? "");
  const anchor = select(
    [
      ["food", P("food")],
      ["main", P("main")],
    ],
    "food",
  );
  const foodChoices = h("select", { required: true }),
    doseChoices = h("select", { required: true });
  const chips = h("div", { class: "chips" }),
    preview = h("p", { class: "small muted", role: "status" });
  const pair = (a, b) => h("div", { class: "gp-link-pair" }, a, b);
  const clock = (key, d, timeInput) => {
    d.setAttribute("aria-label", P(key) + " · " + t("today.quick.date"));
    timeInput.setAttribute("aria-label", P(key) + " · " + t("today.quick.time"));
    return h("fieldset", { class: "gp-link-clock" }, h("legend", {}, P(key)), pair(d, timeInput));
  };

  const mealNew = h(
    "fieldset",
    { class: "gp-link-clock" },
    clock("eaten", foodDate, foodTime),
    field(P("recipe"), recipe),
    field(P("mealName"), name),
    pair(field(P("portion"), portion), field(P("carbs"), carbs)),
  );
  const doseNew = h(
    "fieldset",
    { class: "gp-link-clock" },
    clock("injected", doseDate, doseTime),
    availableTypes(r, "bolus").length ? field(P("product"), product) : emptyTypes(r, sheet.close),
    field(P("actual"), units),
    check(confirmed, P("confirm")),
  );
  const main = clock("main", mainDate, mainTime);
  const chosenMeal = field(P("existingMeal"), foodChoices),
    chosenDose = field(P("existingDose"), doseChoices);
  const search = field(P("date"), date),
    anchorField = field(P("anchor"), anchor);
  const save = h("button", { type: "submit", class: "btn" }, t("common.save"));
  const noteField = field(P("notes"), note);
  const hint = h("p", { class: "small muted" }, P("agreementHelp"));
  const linkSummary = h("div", { class: "small" });
  let entries = [],
    clearMain = false;
  const lookup = (el) => entries.find((i) => i.ref === el.value);
  function show(node, on) {
    node.hidden = !on;
    for (const f of node.querySelectorAll("input,select,textarea")) f.disabled = !on;
  }
  function refresh() {
    const creating = dose.value === "new",
      withFood = meal.value !== "later";
    dose.disabled = !withFood;
    if (!withFood && !creating) {
      dose.value = "new";
      dose.dispatchEvent(new Event("selectionrefresh"));
      return refresh();
    }
    noteField.hidden = meal.value !== "new" && !creating;
    show(mealNew, meal.value === "new");
    show(doseNew, creating);
    show(chosenMeal, meal.value === "existing");
    show(chosenDose, dose.value === "existing");
    show(main, withFood);
    show(search, meal.value === "existing" || dose.value === "existing");
    show(anchorField, creating || (dose.value === "existing" && !lookup(doseChoices)?.link));
    name.disabled = meal.value !== "new" || !!recipe.value;
    portion.disabled = meal.value !== "new" || !recipe.value;
    if (!creating && selected) {
      selected = null;
      product.value = "";
      units.value = "";
      confirmed.checked = false;
      anchor.value = "food";
      context.value = "";
    }
    anchor.disabled = anchorField.hidden || !!selected;
    const choices = creating
      ? r.mealAgreements.filter(
          (a) =>
            a.status === "active" &&
            a.effectiveFrom <= doseDate.value &&
            (!a.effectiveUntil || a.effectiveUntil >= doseDate.value),
        )
      : [];
    hint.hidden = !choices.length;
    chips.replaceChildren(
      ...choices.map((a) => {
        const b = button(
          a.label,
          () => {
            selected = selected === a ? null : a;
            product.value = selected ? a.typeId : "";
            context.value = selected ? a.context : "";
            anchor.value = selected ? a.anchor : "food";
            units.value = "";
            confirmed.checked = false;
            refresh();
          },
          "chip",
        );
        b.setAttribute("aria-pressed", String(a === selected));
        return b;
      }),
    );
    recipe.dispatchEvent(new Event("selectionrefresh"));
    product.dispatchEvent(new Event("selectionrefresh"));
    anchor.dispatchEvent(new Event("selectionrefresh"));
    preview.textContent = selected ? describe(selected) : "";
    const m = meal.value === "existing" && lookup(foodChoices),
      i = dose.value === "existing" && lookup(doseChoices)?.link;
    linkSummary.textContent = [
      m?.details?.context,
      m?.details?.mainAt && !clearMain ? P("main") + " " + stamp(m.details.mainAt) : "",
      ...(m?.details?.injections ?? []).map((d) => d.product + " · " + unit(d.units) + " · " + lead(d)),
      i ? P(i.anchor) + " · " + (i.context ?? "") : "",
    ]
      .filter(Boolean)
      .join(" · ");
    resetMain.hidden = !m?.details?.mainAt || clearMain;
    save.disabled = busy || stale || (creating && !availableTypes(r, "bolus").length) ||
      (fixed && !currentInjection());
  }
  function invalidateSuggestion() {
    stale = save.disabled = true;
    msg.replaceChildren(notice(t("today.mealLink.changed"), "warn"));
    msg.scrollIntoView({block:"nearest"});
    void draft.onStale?.();
  }
  function currentInjection() {
    const row = lookup(doseChoices);
    return row && row.ref === fixed.ref && row.updatedAt === fixed.updatedAt && !row.link?.mealRef;
  }
  async function searchEntries() {
    const seq = ++version;
    try {
      const rows = await get("/api/v1/meal-insulin?date=" + encodeURIComponent(date.value));
      if (seq !== version) return;
      entries = rows.entries;
      for (const [el, isFood, key] of [
        [foodChoices, true, draft.mealRef],
        [doseChoices, false, draft.injectionRef],
      ]) {
        el.replaceChildren(
          new Option(P("choose"), ""),
          ...entries
            .filter((x) => x.meal === isFood && !x.link?.mealRef && !(fixed && isFood && x.details?.bolusStatus === "none"))
            .map(
              (x) =>
                new Option(
                  [x.date, x.time, x.label, isFood ? (x.carbs == null ? "" : x.carbs + " g") : unit(x.units)]
                    .filter(Boolean)
                    .join(" · "),
                  x.ref,
                ),
            ),
        );
        if (key) el.value = key;
      }
      refresh();
      if (fixed && !currentInjection()) invalidateSuggestion();
    } catch (e) {
      failure(msg, e);
    }
  }
  const resetMain = button(
    P("removeMain"),
    () => {
      clearMain = true;
      mainTime.value = "";
      refresh();
    },
    "ghost small",
  );
  for (const el of [meal, dose, recipe, doseChoices, foodChoices])
    el.addEventListener("change", () => {
      clearMain = false;
      refresh();
    });
  date.onchange = () => {
    foodChoices.value = "";
    doseChoices.value = "";
    void searchEntries();
  };
  foodDate.onchange = () => {
    if (!mainTime.value) mainDate.value = foodDate.value;
  };
  for (const el of [doseDate, product])
    el.addEventListener("change", () => {
      if (selected) {
        selected = null;
        anchor.value = "food";
      }
      confirmed.checked = false;
      refresh();
    });
  for (const el of [doseTime, units])
    el.addEventListener("input", () => {
      confirmed.checked = false;
    });
  async function submit(ev) {
    ev.preventDefault();
    if (busy || stale || (fixed && !currentInjection())) return;
    const data = { context: context.value.trim() || undefined };
    if (meal.value === "new") {
      if (!recipe.value && !name.value.trim() && !carbs.value.trim()) return failure(msg, new Error("insulin_invalid"));
      data.meal = {
        date: foodDate.value,
        time: foodTime.value,
        mealId: Number(recipe.value) || null,
        label: recipe.value ? null : name.value.trim() || null,
        portion: recipe.value ? numVal(portion) : null,
        carbsExtra: numVal(carbs),
        moment: draft.moment,
        sportPhase: draft.sportPhase,
        nutritionPurpose: draft.nutritionPurpose,
        note: note.value || null,
      };
    } else if (meal.value === "existing") data.mealRef = foodChoices.value;
    if (fixed) {
      data.injectionRef = fixed.ref;
      data.injectionUpdatedAt = fixed.updatedAt;
    } else if (dose.value === "new") {
      data.injection = {
        date: doseDate.value,
        time: doseTime.value,
        insulinTypeId: Number(product.value),
        insulinUnits: numVal(units),
        confirmed: confirmed.checked,
        note: data.meal ? null : note.value || null,
      };
      if (selected) data.agreement = { id: selected.id, version: selected.version };
    } else if (dose.value === "existing") data.injectionRef = doseChoices.value;
    if (data.injection || data.injectionRef) {
      if (!data.injectionRef || !lookup(doseChoices)?.link) data.anchor = anchor.value;
    }
    if (meal.value !== "later") {
      data.noBolus = dose.value === "none";
      if (mainTime.value) data.main = { date: mainDate.value, time: mainTime.value };
      else if (clearMain) data.main = null;
    } else if (!data.injection) return failure(msg, new Error("insulin_invalid"));
    save.disabled = busy = true;
    try {
      await post(data);
      busy = false;
      sheet.close();
      onSaved?.();
    } catch (e) {
      busy = save.disabled = false;
      if (fixed && e.message === "linked_conflict") return invalidateSuggestion();
      failure(msg, e);
    }
  }
  sheet.content.replaceChildren(
    h(
      "form",
      { class: "stack", onsubmit: submit },
      fixed ? h("div", { class: "gp-agreement" },
        h("strong", {}, P("existingDose") + " · " + fixed.product + " · " + unit(fixed.units)),
        h("div", { class: "small" }, P("injected") + " " + fmtDate(fixed.date) + " · " + fixed.time)) : null,
      field(P("meal"), meal),
      fixed ? null : field(P("injection"), dose),
      fixed ? null : search,
      chosenMeal,
      fixed ? null : chosenDose,
      linkSummary,
      hint,
      chips,
      preview,
      doseNew,
      mealNew,
      field(P("context"), context),
      anchorField,
      main,
      resetMain,
      noteField,
      h("small", { class: "muted" }, P("timingHelp")),
      msg,
      save,
    ),
  );
  refresh();
  await searchEntries();
}

export async function mealReport(period) {
  const box = h("details", { class: "card gp-meal-report" }, h("summary", {}, P("report")));
  try {
    const { totals: v, groups } = await get("/api/v1/meal-insulin-report?from=" + period.start + "&to=" + period.end);
    const metric = (label, value) =>
      h("div", {}, h("small", { class: "muted" }, P(label)), h("div", {}, h("strong", {}, value)));
    const grid = (...children) => h("div", { class: "gp-meal-summary" }, ...children);
    const glucose = (v) => (v == null ? "–" : glu(v));
    box.append(
      h("p", { class: "small" }, P("reportHelp")),
      grid(
        metric("basal", unit(v.basal)),
        metric("bolus", unit(v.bolus)),
        metric("mealBolus", unit(v.linkedMealBolus)),
        metric("uses", v.optionalUses ?? "–"),
        metric("pending", v.pending),
        metric("reviewCount", v.reviewCount),
      ),
      h("h3", {}, P("compare") + " · " + unitLabel()),
      h("p", { class: "small muted" }, P("sampleHelp")),
    );
    if (!groups.length) box.append(h("p", {}, P("noData")));
    for (const g of groups) {
      const samples = (v) => v + " / " + g.registered;
      box.append(
        h(
          "details",
          { class: "gp-agreement" },
          h(
            "summary",
            {},
            [g.name ?? P("meal"), g.context, P(g.bolusStatus), P("usable") + " " + samples(g.n)]
              .filter(Boolean)
              .join(" · "),
          ),
          grid(
            metric("coverage", g.medianCoverage == null ? "–" : n(g.medianCoverage * 100, 0) + "%"),
            metric("carbCoverage", samples(g.carbRecords)),
            metric("baseline", glucose(g.medianBaseline)),
            metric("peak", g.medianRise == null ? "–" : gdelta(g.medianRise)),
            metric("peakMin", g.medianPeakMin == null ? "–" : n(g.medianPeakMin, 0) + " min"),
            ...g.hourly.map((x) =>
              h(
                "div",
                {},
                h("small", { class: "muted" }, "+" + x.hour + " h · n=" + x.n),
                h("div", {}, h("strong", {}, glucose(x.median))),
              ),
            ),
            metric("low", g.observedLowEpisodes ?? "–"),
            metric("complete", g.complete4h + " / " + g.n),
            metric("exercise", g.exercise),
            metric("laterFood", g.laterFood),
            metric("reviewCount", g.review),
          ),
          g.examples.map((x) =>
            h(
              "div",
              { class: "small" },
              stamp(x.at),
              " · ",
              x.injections.map((i) => [i.product, unit(i.units), lead(i)].join(" · ")).join(" / ") || P(g.bolusStatus),
            ),
          ),
        ),
      );
    }
    if (v.reviewCount) box.append(notice(P("reviewDose"), "warn"));
    else if (v.uncertain) box.append(h("p", { class: "muted small" }, P("partial")));
  } catch {
    box.append(notice(t("logbook.partial"), "warn"));
  }
  return box;
}
