import { reviewView } from "./workout-review.js";
import { getLang } from "../i18n.js";
import { detailChart, loadChart, momentArrows } from "./detail-chart.js";
import { comparisonHref } from "./moment-chart.js";
import { I } from "./insights.js";
import { onLive } from "../live.js";
import { h, get, t, n, gl, unitLabel, fmtDate, fmtMinute, pageHead, field, select, notice, addDays } from "../lib.js";
import { info, screenIntro } from "../help.js";
import { sessionCard } from "./sport-glucose.js";
import { trainingWatches } from "./watches.js";
import { watchLabel } from "../watch-brand.js";

const L=(nl,en)=>getLang()==="nl"?nl:en;
const MARGINS = [30, 60, 120, 240];
const STORE = "glidepath.window";

/** Local wall-clock parts of a UTC time, using the workout's own UTC offset (as the legacy page did). */
function local(utcMs, offsetMin) {
  const d = new Date(utcMs + offsetMin * 60e3);
  return { date: d.toISOString().slice(0, 10), minute: d.getUTCHours() * 60 + d.getUTCMinutes() };
}
const fmtWhen = (utcMs, off) => {
  const l = local(utcMs, off);
  return `${fmtDate(l.date)} ${fmtMinute(l.minute)}`;
};
function fmtDuration(s) {
  const hrs = Math.floor(s / 3600);
  const m = Math.round((s % 3600) / 60);
  return hrs ? t("training.duration.hm", { h: hrs, m }) : t("training.duration.m", { m });
}
const marginLabel = (m) => (m % 60 === 0 ? t("training.window.hours", { count: m / 60 }) : t("training.window.minutes", { count: m }));

function tile(key, value, sub) {
  return h("div", { class: "tile" },
    h("div", { class: "label" }, t(`training.tile.${key}`), " ", info(`training.${key}`)),
    h("div", { class: "value" }, value),
    sub ? h("div", { class: "sub" }, sub) : null);
}

function summary(d) {
  const off = d.activity.utcOffsetMinutes;
  const inside = (p) => p[0] >= d.activity.startUtc && p[0] <= d.activity.endUtc;
  const histIn = d.glucose.historic.filter(inside);
  const hrIn = d.hr.filter(inside);
  const first = histIn[0];
  const last = histIn.length > 1 ? histIn.at(-1) : null;
  return h("div", { class: "tiles" },
    tile("sport", d.activity.sportLabel || t("training.tile.sportDefault"), fmtWhen(d.activity.startUtc, off)),
    tile("duration", fmtDuration(d.activity.durationS),
      [d.activity.elapsedS == null ? t("training.endUnknown") : t("training.elapsed", { time: fmtDuration(d.activity.elapsedS) }),
        d.activity.energyKcal ? `${n(d.activity.energyKcal, 0)} ${t("common.unit.kcal")}` : null].filter(Boolean).join(" · ")),
    tile("avgHr", hrIn.length ? `${n(hrIn.reduce((a, p) => a + p[1], 0) / hrIn.length, 0)} ${t("training.chart.bpm")}` : t("training.noData")),
    tile("glucose", first && last ? `${gl(first[1])} → ${gl(last[1])}` : t("training.noData"), L("Kwartierreeks","Quarter-hour series")+" · "+histIn.length+" "+L("punten","points")+(last?" · "+unitLabel():"")));
}

function notes(d, cfg) {
  const out = [t("training.notes.timeZones", { zones: d.glucose.assumedTimeZones.join(", ") || cfg.timeZone })];
  if (d.glucose.dstAdjusted) out.push(t("training.notes.dst", { count: d.glucose.dstAdjusted }));
  if (d.glucose.lluPoints) out.push(t("training.notes.llu", { count: d.glucose.lluPoints }));
  if (!d.glucose.historic.length && !d.glucose.scan.length) out.push(t("training.notes.noGlucose"));
  if (!d.hr.length) out.push(t("training.notes.noHr"));
  if (d.activity.hrDuplicateTimes) out.push(t("training.notes.hrDuplicates", { count: d.activity.hrDuplicateTimes, s: d.hrBucketS }));
  if (d.activity.hrMaxGapS > 10) out.push(t("training.notes.hrGap", { s: n(d.activity.hrMaxGapS, 0) }));
  return h("ul", {}, out.map((x) => h("li", {}, x)));
}

export async function trainingView(root, params) {
  const [cfg, activities] = await Promise.all([get("/api/config"), get("/api/activities")]);
  const head = pageHead(t("training.kicker"), t("training.title"), t("training.intro"));
  if (!activities.length) {
    root.replaceChildren(head, screenIntro("training") ?? "",
      h("div", { class: "card empty" },
        h("p", {}, h("strong", {}, t("training.empty.title")), " ", t("training.empty.text"), " ",
          h("a", { href: "#/gegevens" }, t("training.empty.link"))),
        h("p", { class: "muted small" }, t("training.empty.how"))));
    return;
  }

  let saved = {};
  try { saved = JSON.parse(localStorage.getItem(STORE) || "{}") ?? {}; } catch { /* optional */ }
  const okMargin = (v, def) => (MARGINS.includes(Number(v)) ? Number(v) : def);
  const wanted = params.get("id");
  let id = activities.some((a) => String(a.id) === wanted) ? wanted : String(activities[0].id);

  const brands = new Set(activities.map((a) => a.provider)).size > 1;
  const pick = select(activities.map((a) => [String(a.id),
    [fmtWhen(a.startUtc, a.utcOffsetMinutes), a.sportLabel || t("training.tile.sportDefault"), fmtDuration(a.durationS), brands ? watchLabel(a.provider) : null,
      a.glucoseReadingsInWindow ? null : t("training.picker.noGlucose")].filter(Boolean).join(" · ")]), id);
  pick.dataset.wrapSelection = "";
  const before = select(MARGINS.map((v) => [String(v), marginLabel(v)]), String(okMargin(saved.before, 60)));
  const after = select(MARGINS.map((v) => [String(v), marginLabel(v)]), String(okMargin(saved.after, 120)));

  const sumBox = h("div", { class:"training-summary", "aria-live": "polite" });
  const sessionBox = h("div", {class:"training-session"});
  const watchBox = h("div");
  const notesBox = h("div", { class: "notes" });
  const status = h("div");
  const review = reviewView(params);
  let data = null;
  const chart = detailChart([t("training.chart.title"), " ", info("training.chart")], () => load());
  const host = chart.host;
  host.hidden = true;
  host.append(h("details",{class:"gp-extras"},h("summary",{},I("sourceNotes")),notesBox));
  let revision = 0, reviewId = null;
  const load = async (live = false) => {
    const request = ++revision;
    if (live || reviewId !== id) {
      reviewId=id;
      void review.load(id,live);
      if(!live) {review.setUrl(); drawList();}
    }
    try { localStorage.setItem(STORE, JSON.stringify({ before: before.value, after: after.value })); } catch { /* optional */ }
    const activity = activities.find(a => String(a.id) === id);
    const event = {key:activity.provider + ":" + id, t:activity.startUtc};
    if (!live) {
      host.hidden = true;
      status.textContent = I("loading");
      data = null;
      sumBox.replaceChildren();
      sessionBox.replaceChildren();
      // Another recording may count after a choice, so the list is read again.
      watchBox.replaceChildren(trainingWatches(id, (next) => { if (String(next) !== id) location.hash = "#/trainingen?id=" + next; }));
    }
    try {
      const [next, graph] = await Promise.all([
        get(`/api/activities/${encodeURIComponent(id)}/timeline?before=${before.value}&after=${after.value}`),
        loadChart(event,Number(before.value),Number(after.value),true)
      ]);
      if (request !== revision || !host.isConnected || (live && chart.state.dragging)) return;
      data = next;
      // Preserve the five-second buckets and scan measurements available in the
      // training view. Do not mix the same workout's minute HR into this line.
      const inChart = ([t]) => t >= graph.from && t < graph.to && t <= graph.now;
      const point = ([t,v]) => ({t,v});
      const points = data.hr.filter(p => inChart(p) && p[0] + data.hrBucketS*1000 > activity.startUtc &&
        p[0] <= data.activity.endUtc).map(point);
      if (points.length) {
        graph.heart.training = graph.heart.training.filter(w => w.id !== activity.id);
        graph.heart.training.push({id:activity.id, points, highResolution:true});
      }
      graph.scans = data.glucose.scan.filter(inChart).map(point);
      chart.tools.replaceChildren(h("a",{class:"btn secondary small",href:comparisonHref(event)},L("Vergelijk grafieken","Compare charts")),
        h("a",{class:"btn secondary small",href:"#/coach?workout="+Number(id)},t("coach.workout")),
        points.length ? h("span",{class:"small muted"},I("pulseResolution",{s:data.hrBucketS})) : "");
      chart.show(graph);
      status.replaceChildren();
    } catch (err) {
      if (request !== revision) return;
      status.replaceChildren(notice(t("training.loadFailed", { detail: err.message }), "error"));
      return;
    }
    sumBox.replaceChildren(summary(data));
    sessionBox.replaceChildren();
    const day = local(data.activity.startUtc, data.activity.utcOffsetMinutes).date;
    const reqId = id;
    // The day before too: a session can start the previous evening. A late answer for another workout is ignored.
    get(`/api/v1/sport-glucose?from=${addDays(day, -1)}&to=${addDays(day, 1)}`)
      .then((sg) => {
        const session=sg.sessions.find(s=>s.workoutIds.includes(Number(reqId)));
        if (request === revision && reqId === id) sessionBox.replaceChildren(...(session?[h("a",{class:"btn secondary",href:"#/inzichten?tab=timeline&session="+session.id+"&date="+day},t("personal.trainingLine"))]:[]),sessionCard(sg, Number(reqId)));
      })
      .catch(() => { if (request === revision) sessionBox.replaceChildren(); });
    notesBox.replaceChildren(notes(data, cfg));

  };

  pick.setAttribute("aria-label",t("training.picker.label"));
  const switcher = momentArrows(pick, () => {
    id = pick.value;
    void load();
  },true);
  before.addEventListener("change", () => load());
  after.addEventListener("change", () => load());

  const list=h("nav",{class:"review-rail card","aria-label":t("training.picker.label")});
  function drawList(){
    const i=pick.selectedIndex, offset=Math.max(0,i-3);
    list.replaceChildren(h("h2",{},t("training.picker.label")),
      ...activities.slice(offset,offset+9).map((w,j)=>h("button",{type:"button",
        "aria-current":i===offset+j?"true":null,onclick:()=>{
          const index=offset+j;
          if(index===pick.selectedIndex)return;
          pick.selectedIndex=index;pick.dispatchEvent(new Event("change",{bubbles:true}));
          list.querySelector('[aria-current]')?.focus({preventScroll:true});
        }},h("strong",{},w.sportLabel||t("training.tile.sportDefault")," · ",fmtDuration(w.durationS)),
        h("span",{},fmtWhen(w.startUtc,w.utcOffsetMinutes)))));
  }
  function arrows(e) {
    if(!e.target.matches("button")||e.altKey||e.ctrlKey||e.metaKey||!["ArrowLeft","ArrowRight"].includes(e.key))return;
    e.preventDefault();
    switcher.querySelectorAll(".moment-arrow")[e.key==="ArrowLeft"?0:1].click();
    if(e.currentTarget===list)list.querySelector('[aria-current]')?.focus({preventScroll:true});
  }
  switcher.addEventListener("keydown",arrows);
  list.addEventListener("keydown",arrows);
  review.during.append(h("div",{class:"toolbar training-filters review-margins"},
    field(t("training.window.before"),before),field(t("training.window.after"),after)),
    status,review.evidence,host,review.food,sumBox,
    h("details",{class:"review-details"},h("summary",{},L("Kwartieroverzicht en dag erna","Quarter-hour overview and next day")),sessionBox),
    watchBox,h("p",{class:"muted small"},t("training.lagNote")));
  root.replaceChildren(head, screenIntro("training") ?? "",
    h("div",{class:"review-shell"},list,h("div", { class: "stack training-layout" },
      wanted&&wanted!==id?notice(L("Training niet gevonden. Je ziet de meest recente training.","Workout not found. Showing the most recent workout."),"warn"):null,
      h("div", { class: "toolbar training-filters review-picker" },
        h("div", { class:"field training-picker" },
          h("span", {}, t("training.picker.label"), info("training.window")), switcher)),
      review.tabs, review.status,review.body,review.during)));
  await load();
  onLive(host, () => {
    if (!chart.state.dragging && data?.window.toUtc >= Date.now() - 12 * 3600_000) return load(true);
  });
}
