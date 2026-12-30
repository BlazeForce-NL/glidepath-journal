import {lang} from "../food-purpose.js"
import { sportDisplay, changesBox, glucosePanel, latestPulse, I, clockAt } from "./insights.js";
import { secondScreen } from "./sport-screen.js";
import { guideLines } from "../change-context.js";
import { displayCurve } from "../sensor-curve.js";
import { drawGaps, gapRows } from "./signal-gaps.js";
import { drawFactors } from "./factor-layer.js";
import { chartLayers, gapLayer, layerPick, momentLayers, saveTodayLayers, todayLayers } from "./chart-layers.js";
import { chartViewer } from "./chart-viewer.js";
import { curveKey, drawSensor, quarterLayer, quarters, RAW_KEY, showMeasured } from "./glucose-plot.js";
import { curveChart, hasPulse, momentLink, intervalLink } from "./moment-chart.js";
import { watchStatus, watchIcon } from "./watch-status.js";
import { dayLabel } from "./selection.js";
import { loggedInWindow } from "../chart-interval.js";
import { duration, intervalCaption } from "./interval-note.js";
import { icon, panel } from "../panel.js";
import { refreshMonitor } from "../personal.js";
import { onLive } from "../live.js";
import { carbDisplay, fmtStamp, addDays, grams } from "../lib.js";
// Today (plan S1): the phone's start screen. How am I doing now (latest sensor value, trend, how old it
// is), today's curve and numbers, what I logged today, and one-tap quick log. Descriptive only: no
// predictions, no advice, and it never replaces the sensor app's alarms.
import { h, get, n, share, gl, glu, fmtMinute, ago, notice, kindPill, fmtDate, gClass } from "../lib.js";
import { t, unitLabel } from "../i18n.js";
import { info, screenIntro } from "../help.js";
import { openQuickLog } from "./quicklog.js";
import { deviceLinks, todayShortcuts } from "../navigation-ui.js";
import { proposalInbox } from "./proposal-inbox.js";
import { feelingCard } from "./feeling.js";
import { eveningPrompt } from "./basal.js";
import { medicationToday } from "./quick-care.js";
import { lifeToday } from "./life.js";
import { recoveryLayer, showRecovery } from "./recovery.js";
import { strengthToday } from "./strength.js";
import { startCard } from "./workout-review.js";
import { ratingCard } from "./meal-rating.js";
import { mealCard } from "./meal-card.js";
import { gmiSection } from "./gmi.js";
import { momentActions } from "./moment-actions.js";

const RANGES = ["1h", "3h", "6h", "12h", "24h", "48h", "today"];
const SUGGEST_KEY = "glidepath.today.intervalIdeas";
const H = (k, p) => t("today.home." + k, p);
const HR = k => t("sportglucose.timeline." + k);
const RANGE_KEY = "glidepath.today.range";

export async function todayView(root, params = new URLSearchParams()) {
  if (params.get("mode") === "screen") return secondScreen(root);
  if (params.get("mode") === "compact") return compactView(root);
  const rerender = () => todayView(root);
  const saved = localStorage.getItem(RANGE_KEY);
  let range = RANGES.includes(saved) ? saved : "24h", at = null, version = 0;
  // Open a journal link with some context either side. Use the server clock
  // and a fixed window so the selected endpoints stay on screen.
  const intervalId = params.get("interval");
  let linked = null;
  if (/^[1-9]\d*$/.test(intervalId)) {
    const data = await get("/api/v1/journal/" + intervalId).catch(() => null);
    const entry = data?.entry;
    if (entry?.data.intervalEndUtc && !entry.deletedAt && entry.data.intervalEndUtc <= data.now) {
      const length = entry.data.intervalEndUtc - entry.occurredUtc;
      const hours = [1,3,6,12,24,48].find(n => n * 3600000 >= length + 10 * 60000) ?? 48;
      range = hours + "h";
      at = Math.min(data.now, entry.data.intervalEndUtc + Math.floor((hours * 3600000 - length) / 2));
      linked = "journal:" + entry.id;
    }
  }
  const path = () => `/api/v1/glucose/latest?range=${range}&recap=1&heart=1&recovery=1${at === null ? "" : "&at=" + at}`;
  const [g, feeling] = await Promise.all([get(path()), feelingCard(rerender)]);
  const rating = ratingCard(), brief = startCard();
  const medication = medicationToday(rerender), life = lifeToday(), strength = strengthToday(), gmi = gmiSection({ query: "", line: true });
  void gmi.load();
  let latestData = g;
  const state = { key: null, cursor: null, interval: {}, raw: showMeasured(), layers: todayLayers(), dragging: false };
  state.heart = state.layers.has("heart");
  state.quiet = true;
  state.recovery = showRecovery();
  state.ideas = localStorage.getItem(SUGGEST_KEY) !== "0";
  if (linked && g.intervals?.some(p => p.key === linked)) state.interval = {active:true, namedKey:linked};
  const mobile = matchMedia("(max-width:640px)"), wide = matchMedia("(min-width:1200px)");
  const sport = (focus=false) => sportDisplay(() => latestData, () => true, focus===true);
  const quick = todayShortcuts(rerender, sport, feeling?.classList.contains("feeling-line") ? feeling : null);
  const back = (dir) => {
    const { from, to } = latestData;
    // Local dates have 23 or 25 hours around daylight saving transitions.
    const dest = range === "today" ? (dir < 0 ? from - 1 : to + 1) : to + dir * (to - from);
    navigate(range, dest >= latestData.now || (range === "today" && dir > 0 && latestData.today === addDays(latestData.viewDate, 1)) ? null : dest);
  };
  const button = (label, action, attrs = {}) => h("button", { type: "button", class: "btn secondary small", onclick: action, ...attrs }, label);
  const ranges = h("div", { class: "gp-ranges", role: "group", "aria-label": I("window") }, RANGES.map(k =>
    button(k === "today" ? I("today") : parseInt(k) + I("hour"), () => navigate(k, k === "today" || at === null ? null : at), { "data-range": k })));
  const previous = button("‹", () => back(-1), { "aria-label": t("common.previousPeriod") });
  const next = button("›", () => back(1), { "aria-label": t("common.nextPeriod") });
  const live = button(I("now"), () => { state.cursor = null; state.key = null; navigate(range, null); });
  const caption = h("span", { class: "small muted gp-caption" });
  const plot = h("div", { class: "gp-plot" });
  const rawLayer = h("label", { class: "check gp-raw-layer" },
    h("input", { type: "checkbox", checked: state.raw, onchange: e => {
      state.raw = e.target.checked;
      try { localStorage.setItem(RAW_KEY, state.raw ? "1" : "0"); } catch { /* Tab-only setting. */ }
      draw();
    } }), I("measuredLine"));
  // The heart rate in the glucose card is always there; the layer only decides on the line in the chart.
  const watcher = watchStatus({ checked: true }, () => load(), () => curve.isConnected);
  // One small button in the glucose card. The time, the source and syncing are in the sheet behind it.
  let pulseSheet = null;
  const pulseFacts = h("div");
  const pulseChip = h("button", { type: "button", class: "gp-pulse-chip", "aria-haspopup": "dialog", onclick: () => {
    pulseSheet = panel(HR("hr"), "gp-pulse-sheet");
    pulseSheet.content.append(pulseFacts, watcher.host);
    paintPulse();
    pulseSheet.dialog.addEventListener("close", () => { pulseSheet = null; }, { once: true });
    pulseSheet.open();
    void watcher.start();
  } });
  function paintPulse() {
    const latest = latestData.heart?.latest, age = latest ? Date.now() - latest.t : 0;
    // The watch syncs hourly. An older value carries its time, and after a few hours it says nothing about now.
    const shown = latest && age <= 3 * 3600_000, old = shown && age > 30 * 60_000;
    const at = shown ? clockAt(latest.t, latestData.timeZone) : "";
    pulseChip.classList.toggle("old", !!old);
    pulseChip.setAttribute("aria-label", shown ? H("pulse", { value: n(latest.v, 0), time: at }) : H("pulseNone"));
    pulseChip.replaceChildren(icon("life", 18), ...(shown ? [h("span", {}, h("strong", {}, n(latest.v, 0)), old ? h("small", {}, at) : null)] : []), watchIcon());
    pulseFacts.replaceChildren(latestPulse(latestData));
  }
  const changeLayers = () => {
    saveTodayLayers(state.layers);
    state.heart = state.layers.has("heart");
    state.key = null;
    draw();
  };
  const layers = h("div", { class: "gp-layer-picks", role: "group", "aria-label": I("layers") },
      momentLayers(state.layers, changeLayers),
      layerPick(state.layers, "heart", HR("hr"), changeLayers, { class: "check gp-heart-layer" }),
      layerPick(state.layers, "factor", I("factor.layer"), changeLayers),
      layerPick(state.layers, "peaks", I("peaksLayer"), changeLayers),
      recoveryLayer(() => { state.recovery = showRecovery(); draw(); }),
      quarterLayer(draw), rawLayer, gapLayer(draw),
      h("label", {class:"check"}, h("input", {type:"checkbox", checked:state.ideas, onchange:e=>{
        state.ideas = e.target.checked;
        try { localStorage.setItem(SUGGEST_KEY,state.ideas ? "1" : "0"); } catch { /* tab only */ }
        draw();
      }}), I("selection.auto")),
      h("a", { class: "small", href: "#/instellingen?section=glucose" }, H("lines")));
  const issue = h("div", { role: "status" });
  if (intervalId && !state.interval.active) issue.append(notice(t("insights.selection.missing"), "warn"));
  const timeline = h("a", { class: "gp-forecast-link" }, H("insights"), h("span", { "aria-hidden": "true" }, "→"));
  const records = h("div", { class: "gp-records" });
  const historyNav = h("div", { class: "gp-history-nav" }, previous, caption, next, live);
  const curve = h("section", { class: "card gp-history" },
    h("h2", { class: "visually-hidden" }, I("chart")), ranges, issue, plot,
    historyNav,
    timeline,
    h("details", { class: "gp-more" }, h("summary", {}, H("chartMore")), records, layers));
  const freshness = h("div", {role:"status", class:"gp-chart-freshness"});
  const viewer = chartViewer({host:curve, plot, options:[ranges, historyNav, layers], status:issue, draw, busy:()=>state.dragging});
  state.zoomInterval = viewer.zoomInterval;
  // Follow the CSS layout, including the safe areas on either side of the
  // phone. Use the same axis sizing as the viewer without entering it.
  const landscape = () => getComputedStyle(curve).getPropertyValue("--phone-landscape").trim() === "1";
  const size = () => landscape() ? "landscape-" + curve.clientWidth + "-" + innerHeight
    : mobile.matches ? "phone" : wide.matches ? "wide" : "middle";
  function inlineFrame() {
    if (!landscape() || !ranges.clientWidth) return null;
    const tabs = document.getElementById("tabbar").offsetHeight;
    return { width:ranges.clientWidth, height:Math.max(214, innerHeight - tabs - now.offsetHeight - 56), zoom:1 };
  }
  // Keep the selected window, layers and scroll position when a moment changes.
  async function afterChange() {
    await load();
    await basal.refresh(true);
  }
  paintPulse();
  let now = nowCard(g, pulseChip), figures = figuresCard(g), logged = loggedCard(g, g.viewDate, afterChange, state);
  const gapHost = h("div", { class:"gp-log-gaps" });
  const loggedTitle = h("span", {});
  let loggedData = g, loggedRange = "";
  state.showLogged = () => {
    const sel = state.interval;
    const key = sel.active && sel.start != null && sel.end != null ? sel.start + "-" + sel.end : "";
    loggedTitle.textContent = I("logged", { count: loggedInWindow(latestData, key ? sel : null).length });
    if (loggedData === latestData && key === loggedRange) return;
    loggedData = latestData;
    loggedRange = key;
    const active = logged.querySelector(":focus");
    const focusedLog = active?.closest("[data-moment]")?.dataset.moment;
    const list = loggedCard(latestData, latestData.viewDate, afterChange, state, key ? sel : null);
    logged.replaceWith(list);
    logged = list;
    if (focusedLog) {
      const item = [...list.querySelectorAll("[data-moment]")].find(el => el.dataset.moment === focusedLog);
      item?.querySelector(active.matches("a") ? "a" : active.matches(".edit") ? ".edit" : active.matches(".delete") ? ".delete" : "[data-key]")?.focus({ preventScroll:true });
    }
  };
  function refreshNow() {
    const focused = document.activeElement === pulseChip;
    paintPulse();
    const newer = nowCard(latestData, pulseChip, now);
    now.replaceWith(newer);
    now = newer;
    if (focused) pulseChip.focus({ preventScroll: true });
  }
  const checkLink=h("a",{href:"#/coach?check=1",class:"small"},lang("Ochtendcheck · hoe voel je je?","Morning check-in · how do you feel?"))
  const reviewLink = h("a", { href: "#/coach?review=1", class: "small" }, t("coach.profile.review.today"));
  const checkLinks = h("div", { class: "today-checks" }, checkLink, reviewLink);
  // On a phone the card sits below the curve; this line shows that something waits and goes away with the last one.
  const jump = h("button", { type: "button", class: "gp-inbox-jump", hidden: true, onclick: () => inbox.host.scrollIntoView({ block: "start" }) });
  const inbox = proposalInbox(afterChange, count => {
    jump.hidden = !count;
    jump.replaceChildren(icon("check", 18), t("today.toConfirm", { count }), icon("down", 18));
  });
  // Only a quick way to write down what was taken; the count stays empty and nothing is advised.
  const dextrose = h("button", { type: "button", class: "gp-dextrose", onclick: () => void openQuickLog(afterChange, "dextrose") },
    icon("meal", 18), H("dextrose"), h("span", { "aria-hidden": "true" }, "›"));
  const basal = eveningPrompt(inbox, g.timeZone), meal = mealCard(rerender, inbox, g.timeZone);
  const nutrition = g.nutritionNotice
    ? notice(h("span", {}, t("today.nutrition", { count: g.nutritionNotice.newFindings }), " ", h("a", { href: "#/voedingsdata" }, t("today.nutritionLink"))))
    : null;
  // Glucose first: the value and the curve fill the first screen, everything else follows in order of urgency.
  root.classList.add("gp-home");
  const FOLDS = ".gp-more, .gp-fold", wasOpen = [...root.querySelectorAll(FOLDS)].map(d => d.open);
  const fold = (title, ...content) => h("details", { class: "card gp-fold" }, h("summary", {}, title), content);
  const loggedFold = fold(loggedTitle, logged, gapHost);
  root.replaceChildren(
    h("h1", { class: "visually-hidden" }, t("today.title")),
    h("div", { class: "gp-hero" }, now, dextrose, jump, brief.host, curve,
      h("div", { class: "gp-prompts" }, inbox.host, basal.host, meal.host, rating.host,
        h("div", { id: "home-alert", role: "status", hidden: true }), nutrition ?? ""),
      quick),
    feeling && !feeling.classList.contains("feeling-line") ? feeling : "",
    figures,
    h("div", { class: "gp-lines" }, gmi.host, strength, life, medication, checkLinks,
      h("a", { class: "life-row gp-care", href: "#/controles" }, icon("rapport"), h("strong", {}, H("care")), h("span", { "aria-hidden": "true" }, "›"))),
    loggedFold, screenIntro("today"));
  void brief.reload(true);
  // Saving a moment redraws the screen; what was unfolded stays unfolded.
  root.querySelectorAll(FOLDS).forEach((d, i) => { d.open = wasOpen[i] ?? false; });
  function draw() {
    const d = latestData;
    dextrose.hidden = !d.dextrose;
    checkLink.hidden=!d.morningCheck||d.pinned;
    reviewLink.hidden = !d.profileReviewDue || d.pinned || !!d.offline;
    checkLinks.hidden = checkLink.hidden && reviewLink.hidden;
    watcher.update(d);
    plot.dataset.size = size();
    const focusHost = [gapHost, records].find(x => x.contains(document.activeElement)) ?? plot;
    const previouslyFocused = focusHost.contains(document.activeElement) ? document.activeElement : null;
    const focused = previouslyFocused?.dataset.key;
    const selectedExtreme = previouslyFocused?.dataset.extreme;
    for (const b of ranges.children) b.setAttribute("aria-pressed", String(b.dataset.range === d.range));
    live.textContent = d.pinned || state.cursor != null || state.key || !d.live || d.offline || d.live.failed || !d.latest || d.now - d.latest.t > d.live.staleMinutes * 60000 ? I("now") : I("live");
    next.disabled = !d.pinned;
    previous.disabled = d.from < Date.UTC(2000, 0, 2);
    caption.textContent = d.range === "today" ? fmtDate(d.viewDate) : fmtStamp(d.from, "weekday", d.timeZone) + " – " + fmtStamp(d.to, "weekday", d.timeZone);
    timeline.href = "#/inzichten?tab=timeline&mode=day" + (d.pinned ? "&date=" + d.viewDate : "");
    const viewport = viewer.size(d, state.interval);
    const view = d.readings.length || d.interruptions?.length || d.events.length || d.sleep.length || d.activities?.length || d.intervals?.length || d.dayEntries?.length || (state.heart && hasPulse(d.heart))
      ? curveChart(d, d.settings, state, () => { live.textContent = I("now"); }, afterChange, viewport ?? inlineFrame())
      : null;
    plot.replaceChildren(view?.chart ?? h("p", { class: "muted" }, t("today.curve.none")));
    if (viewport && !d.pinned && !d.offline && (d.live?.failed || (d.latest && !freshReading(d)))) {
      freshness.replaceChildren(notice(d.live?.failed ? t("today.now.failed") : t("today.now.stale", {ago:ago(d.latest.t)}), "warn"));
      plot.prepend(freshness);
    }
    gapHost.replaceChildren(...(view?.gapList ? [view.gapList] : []));
    records.replaceChildren(...(view?.records ?? []));
    if (state.heart && !hasPulse(d.heart)) plot.append(h("p", { class: "small muted" }, I("heartEmpty")));
    viewer.update(d);
    if (focused) [...plot.querySelectorAll(".tl-mark")].find(el => el.dataset.key === focused)?.focus({ preventScroll: true });
    else if (selectedExtreme) plot.querySelector(`[data-extreme="${selectedExtreme}"]`)?.focus({ preventScroll: true });
    else if (previouslyFocused?.classList.contains("gp-scrub")) plot.querySelector(".gp-scrub")?.focus({ preventScroll: true });
    else if (previouslyFocused?.dataset.control) focusHost.querySelector(`[data-control="${previouslyFocused.dataset.control}"]`)?.focus({ preventScroll: true });
  }
  async function navigate(requested, end) {
    if (intervalId && location.hash.startsWith("#/vandaag?interval=")) history.replaceState(history.state, "", "#/vandaag");
    linked = null;
    range = requested; at = end;
    state.cursor = null; state.key = null; state.dragging = false; state.interval = {};
    await load(true);
  }
  async function load(manual = false) {
    const request = ++version;
    let d;
    try {
      d = await get(path());
      if (!d.settings || d.range !== range || !d.changes) throw new Error();
    } catch {
      if (request !== version || !curve.isConnected) return;
      if (manual) { range = latestData.range; at = latestData.pinned ? latestData.to - (range === "today" ? 1 : 0) : null; }
      issue.replaceChildren(notice(I("failed"), "warn"));
      latestData = { ...latestData, offline: true };
      brief.host.hidden = true;
      live.textContent = I("now");
      refreshNow();
      if (!state.dragging) draw();
      return;
    }
    if (!curve.isConnected || request !== version) return;
    issue.replaceChildren();
    void brief.reload(manual || latestData.offline || latestData.today !== d.today);
    latestData = d;
    void meal.refresh();
    void rating.refresh();
    void inbox.refresh(d.pendingProposals);
    if (!linked) localStorage.setItem(RANGE_KEY, range);
    refreshNow();
    const newer = figuresCard(d); figures.replaceWith(newer); figures = newer;
    if (state.key && !d.events.some(e => e.key === state.key)) state.key = null;
    if (!state.dragging) draw();
    state.showLogged();
  }
  // Redraw the axes when rotating a phone, also when the live stream is idle.
  const layout = new ResizeObserver(() => {
    if (!curve.isConnected) { layout.disconnect(); return; }
    if (plot.dataset.size !== size()) requestAnimationFrame(() => {
      if (curve.isConnected && !state.dragging && plot.dataset.size !== size()) draw();
    });
  });
  layout.observe(curve);
  void refreshMonitor();
  draw();
  state.showLogged();
  if (intervalId) requestAnimationFrame(() => {
    if (!curve.isConnected) return;
    curve.scrollIntoView({block:"start"});
    // A link opens after navigation and loading, outside a user gesture.
    if (linked && state.interval.active && !state.interval.clipped) viewer.zoomInterval(false);
  });
  basal.start();
  meal.start();
  void rating.refresh();
  void inbox.refresh(g.pendingProposals);
  void watcher.start();
  onLive(curve, () => { void basal.refresh(); return load(); });
  const mode = params.get("mode");
  if (root.isConnected && (mode === "sport" || mode === "focus" || mode === "note")) {
    // Closing a shortcut returns to Today. A later tap on Today must work too.
    history.replaceState(null, "", "#/vandaag");
    if (mode === "sport" || mode==="focus") sport(mode==="focus");
    else void openQuickLog(rerender, "note");
  }
}

// The home-screen shortcut opens the protected app. Only the URL is shared,
// never a value, a patient identifier or a credential.
async function compactView(root) {
  const path = "/api/v1/glucose/latest?range=3h";
  let data = await get(path);
  const display = h("div", { class: "gp-compact" });
  const gapState = {};
  const raw = h("input", { type:"checkbox", checked:showMeasured(), onchange:paint });
  const layers = chartLayers(paint, quarterLayer(paint), h("label", { class:"check" }, raw, I("measuredLine")));
  const shortcuts = h("div", { class: "gp-inspect-links" },
    h("a", { class: "btn", href: "#/vandaag?mode=sport" }, I("sport")),
    h("a", { class: "btn secondary", href: "#/vandaag?mode=note" }, I("note")),
    h("a", { class: "btn secondary", href: "#/vandaag" }, I("today")));
  function paint() {
    const focused = display.querySelector(":focus");
    const current = nowCard(data, null, display);
    current.append(h("p", { class: "muted small" }, t("today.now.notAlarm")));
    display.replaceChildren(current);
    if (data.offline && !data.live) display.append(notice(I("failed"), "warn"));
    if (data.readings.length || data.interruptions?.length) {
      const series = displayCurve(data.readings, data.curveMinutes, data.settings, data.interruptions, quarters(data));
      const samples = series.samples, W = 360, H = 102;
      const x = t => 6 + (W - 12) * Math.max(0, Math.min(1, (t - data.from) / (data.to - data.from)));
      const lines = guideLines(data.settings);
      const max = Math.max(data.settings.high + 1, lines.high, ...samples.map(p => Math.max(p.v, p.mean ?? p.v))) + 1;
      const y = v => H - 6 - (H - 12) * v / max;
      const plot = h("svg:svg", { viewBox: "0 0 360 102", role: "img", "aria-label": I("mini") });
      plot.append(h("svg:rect", { class: "band", x: 6, y: y(data.settings.high), width: W - 12, height: y(data.settings.low) - y(data.settings.high) }),
        ...[lines.low, lines.high].map(v => h("svg:line", {
          class: v === lines.low ? "limit limit-low" : "limit limit-high", x1: 6, x2: W - 6, y1: y(v), y2: y(v)
        })));
      drawFactors(plot,data.factors,x,6,H-6,data.now);
      drawGaps(plot, data.interruptions, x, 6, H-6, data.timeZone);
      drawSensor(plot, series, x, y, data.settings, data.timeZone, raw.checked, true);
      current.append(h("div", { class: "chart today-chart" }, layers, plot, curveKey(series, raw.checked),
        h("div", { class: "small muted" }, I("mini")), gapRows(data.interruptions, data.timeZone, false, gapState)?.list));
      if (focused && layers.contains(focused)) focused.focus({ preventScroll:true });
      else if (focused?.dataset.control === "signal-summary") current.querySelector(".signal-list summary")?.focus({ preventScroll:true });
    }
  }
  root.replaceChildren(display, shortcuts, deviceLinks());
  paint();
  onLive(display, async () => {
    try {
      const next = await get(path);
      if (!next.settings || next.range !== "3h") throw new Error();
      data = next;
    } catch { data = { ...data, offline: true }; }
    paint();
  });
}

function loggedCard(g, date, refresh, state, selected = null) {
  const events = loggedInWindow(g, selected);
  const intervals = new Map((g.intervals ?? []).map(p => [p.key,p]));
  const endTime = e => {
    const end = intervals.get(e.key)?.end ?? e.endUtc;
    if (!end) return null;
    const same = fmtStamp(e.t,"date",g.timeZone) === fmtStamp(end,"date",g.timeZone);
    return "–" + (same ? clockAt(end,g.timeZone) : fmtStamp(end,"weekday",g.timeZone));
  };
  return h("section", { class: "card" },
    h("h2", {}, I("logged", { count: events.length }), info("today.logged")),
    selected ? h("p", {class:"muted small"}, intervalCaption(selected.start,selected.end,g.timeZone)) : null,
    events.length
      ? h("ul", { class: "today-list" }, events.map((e) => h("li", { "data-moment":e.key },
        e.localDate && e.localDate !== g.today ? h("span", { class: "muted small" }, `${fmtDate(e.localDate)} `) : null,
        h("span", { class: "num" }, e.allDay ? t("journal.allDay") : e.localMinute != null ? fmtMinute(e.localMinute) : fmtStamp(e.t,"weekday",g.timeZone),endTime(e)), " ",
        e.allDay ? h("span", {class:"pill k-note"}, dayLabel(e)) :
          e.kind==="exercise" ? h("span", {class:"pill k-exercise"}, e.activityId ? watchIcon() : null, I("activity")) : kindPill(e.kind), " ",
        e.allDay && dayLabel(e)===e.description ? null : e.description,
        e.allDay && e.ongoing ? " · "+t("personal.ongoing") : e.allDay && e.until ? " · "+t("personal.until")+" "+fmtDate(e.until) : null,
        e.partial ? h("div", {class:"muted small"}, I("inWindow",{duration:duration(e.partial)})) : null,
        e.exerciseEstimated ? " · " + t("logbook.editor.walkEstimate", { minutes: e.exerciseMin }) : null,
        !selected && e.observed?.peak ? h("div", { class: "muted small" }, I("highest", { value: glu(e.peak), time: clockAt(e.observed.peak.t, g.timeZone), hours: g.settings.windowHours }),
          e.ongoing ? " · " + I("soFar") : "", e.observed.gap ? " · " + I("gap") : "") : null,
        h("div", { class:"moment-tools" },
          intervalLink(intervals.get(e.key), g, state), momentLink(e),
          momentActions(e.allDay ? {...e, time:t("journal.allDay")} : e, refresh)))))
      : h("p", { class: "muted" }, I("none")),
    h("p", {}, h("a", { href: `#/logboek?date=${date}` }, t("today.logged.toLog"))));
}

// Facts from the log, never a calculation of active insulin. No line when nothing was logged: that does not mean nothing was used.
function lastLogged(g) {
  const { lastBolus: dose, lastFood: food } = g;
  if (!dose && !food) return null;
  const item = (symbol, label, value, at) => h("span", {}, icon(symbol, 18), h("span", { class: "visually-hidden" }, label, ": "),
    h("strong", {}, value), " ",
    h("span", { class: "muted", title: ago(at) }, H("at", { time: clockAt(at, g.timeZone) })));
  const carbs = food && (food.carbs == null ? t("today.quick.type.meal")
    : ({ lower_bound: "≥ ", estimated: "≈ " }[food.quality] ?? "") + grams(food.carbs) + " " + t("common.unit.carbs"));
  return h("div", { class: "gp-last small" },
    dose ? item("insulin", H("lastInsulin"), n(dose.units, Number.isInteger(dose.units) ? 0 : 1) + " " + t("common.unit.insulin"), dose.at) : null,
    food ? item("meal", H("lastMeal"), carbs, food.at) : null);
}

function streakText(g, level) {
  const s = g.streak;
  if (!s || s.minutes < 5 || s.state !== level) return "";
  const minutes = s.minutes < 360 ? s.minutes : Math.floor(s.minutes / 60) * 60;
  return H(s.atLeast ? "sinceAtLeast" : "since", { duration: duration(minutes * 60_000) });
}

function freshReading(g) {
  const latest = g.latest;
  return latest && Date.now() >= latest.t && Date.now() - latest.t <= Math.min(30, g.live?.staleMinutes ?? 30) * 60_000;
}

function nowCard(g, pulse, previous) {
  const s = g.settings;
  const latest = g.latest;
  const fresh = freshReading(g);

  const current = fresh && !g.offline && !g.live?.failed;
  const level = current ? gClass(latest.v, s) || "within" : "unknown";
  const now = h("section", { class: `card now ${level}`, "aria-labelledby": "now-title" },
    glucosePanel(g, level, "now-title", info("today.now"), { note: pulse ? streakText(g, level) : "", aside: pulse }),
    changesBox(g, fresh, previous),
    // A working connection is no news; only say something when it does not work.
    g.live && (g.offline || g.live.failed || !g.live.lastSuccessAt) ? h("a", { class: "small", href: "#/gegevens" }, g.offline ? t("today.now.offline") : g.live.failed
      ? t("today.now.failed") : t("today.now.waiting")) : null,
    pulse ? lastLogged(g) : null,
    latest && !fresh ? notice(t("today.now.stale", { ago: ago(latest.t) }), "warn") : null);

  return now;
}

// One overview for the chosen window. Lowest and highest are the individual readings the chart marks;
// the shares and the mean use quarter-hour values. Sleep is always last night, so it keeps its own heading.
function figuresCard(g) {
  const intake = carbDisplay(g.totals);
  const st = g.stats, s = g.settings, night = g.recap?.sleep;
  const sensor = g.source === "sensor" && st.n > 0;
  const { low, high } = displayCurve(g.readings, g.curveMinutes, s, g.interruptions);
  const tile = (label, value, unit, sub, helpKey) => h("div", { class: "tile" },
    h("div", { class: "label" }, label, helpKey ? info(helpKey) : null),
    h("div", { class: "value" }, value, unit ? h("small", {}, unit) : null),
    sub ? h("div", { class: "sub" }, sub) : null);
  const reading = (label, r) => tile(label, gl(r?.v ?? null), r ? unitLabel() : null, r ? clockAt(r.t, g.timeZone) : null);
  const pending = g.events.filter(e => e.basalPending).reduce((sum, e) => sum + (e.basal ?? 0), 0);
  // Without a record the amount is unknown, not zero.
  const logged = g.events.some(e => e.bolus != null || e.basal != null || e.otherInsulin != null);
  const insulinDetail = [
    t("today.tile.insulinSub", { bolus: n(g.totals.bolus, 2), basal: n(g.totals.basal, 2) }),
    pending > 0 ? h("strong", { class: "pending-basal" }, t("today.basal.pending", { units: n(pending, 1) })) : null,
    g.events.some(e=>e.possibleDuplicateOf?.length)?h("small",{},t("library.personalInsulin.reviewDose")):null,
  ];
  const none = sensor ? null : t("today.tile.noSensor");
  const when = g.range === "today" ? fmtDate(g.viewDate) : fmtStamp(g.from, "weekday", g.timeZone) + " – " + fmtStamp(g.to, "weekday", g.timeZone);
  return h("section", { class: "card gp-figures" },
    h("h2", {}, H("day")),
    h("p", { class: "muted small" }, when + " · " + I("base")),
    h("div", { class: "tiles" },
      tile(t("today.tile.tir"), sensor ? share(st.inRange) : "–", null, none, "dashboard.tir"),
      tile(t("today.tile.below"), sensor ? share(st.low + st.veryLow) : "–", null, none, "dashboard.tbr"),
      tile(t("today.tile.mean"), gl(st.mean), unitLabel(), null, "dashboard.mean"),
      tile(I("coverage"), g.quality.share == null ? "–" : share(g.quality.share), null, sensor && !g.quality.representative ? H("lowCoverage") : null),
      reading(I("low"), low), reading(I("high"), high),
      tile(t("today.tile.carbs"), intake.value, intake.hasValue ? t("common.unit.carbs") : null, intake.detail, "dashboard.carbs"),
      logged
        ? tile(t("today.tile.insulin"), n(g.totals.insulinTotal, 2), t("common.unit.insulin"), insulinDetail, "dashboard.insulin")
        : tile(t("today.tile.insulin"), "–", null, t("today.tile.insulinNone"), "dashboard.insulin")),
    night ? [h("h3", {}, I("night"), " · ", clockAt(night.from, g.timeZone), "–", clockAt(night.to, g.timeZone)),
      h("div", { class: "tiles" },
        tile(I("sleep"), duration(night.minutes * 60_000), null, night.manual ? I("sleepManual", { time: duration(night.manual * 60_000) }) : null),
        tile(I("heart"), night.hr == null ? "–" : n(night.hr, 0), night.hr == null ? null : "bpm"),
        tile("HRV", night.hrv == null ? "–" : n(night.hrv, 0), night.hrv == null ? null : "ms"),
        reading(H("nightLow"), night.low)),
      night.complete ? null : h("p", { class: "muted small" }, H("nightGap"))] : null,
    h("div", { class: "gp-figure-links" },
      g.recap?.lastTraining ? h("a", { href: "#/trainingen?id=" + g.recap.lastTraining }, H("lastTraining")) : null,
      h("a", { href: "#/sport-glucose" }, I("sportMore"))),
    g.readings.length ? h("p", { class: "muted small" }, I("countsHelp", { n: g.readings.length })) : null);
}
