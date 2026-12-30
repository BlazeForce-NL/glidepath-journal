// One menu and one period for every analysis screen. It lives above #view, so a screen that refreshes
// itself never replaces the control someone is using.
import { h, t, addDays, todayLocal, chosenDate, rememberDate } from "./lib.js";
import { locale } from "./i18n.js";
import { THEMES, INSIGHT_DAYS, daysOf, themeOf, periodOf, insightHref, readPeriod } from "./navigation.js";

const T = (key, params) => t("overview.hub." + key, params);
const STORE = "glidepath.insights.days";

/** The period last chosen on this device, for screens opened without one. */
export function insightDays() {
  const days = Number(localStorage.getItem(STORE));
  return INSIGHT_DAYS.includes(days) ? days : 28;
}

/** Where one step back or forward lands: a whole period further, or one night for the morning screen. */
function step(view, now, dir) {
  return addDays(now.date, dir * (view === "morning" ? 1 : now.length));
}

export function drawHub(nav, view, params) {
  const today = todayLocal(), theme = themeOf(view), stored = insightDays();
  const now = readPeriod(view, params, { days: stored, date: chosenDate(), today });
  if (now.date > today) now.date = today;
  const keep = { days: now.length>0 ? now.length : stored, date: now.date, today, tab: params.get("tab") };
  const link = (id, label, current) => {
    const canKeep=daysOf(id).includes(keep.days) || (periodOf(id)==="range" && keep.days<=90);
    const fallback=!canKeep && (periodOf(id)||id==="rapport");
    const days=canKeep?keep.days:stored;
    const href=insightHref(id,{...keep,days});
    return h("a", { href:href+(fallback?(href.includes("?")?"&":"?")+"requested="+keep.days:""),
      "aria-current":current?"page":null }, label, fallback?" · "+days+" "+T("daysWord"):"");
  };
  const themes = h("div", { class: "hub-themes" }, THEMES.map(x => link(x.views[0], T("theme." + x.id), x === theme)));
  const views = theme.views.length > 1 ? h("div", { class: "hub-views" }, theme.views.map(id => link(id, T("view." + id), id === view))) : null;
  nav.setAttribute("aria-label", t("nav.section.analysis"));
  const requested=Number(params.get("requested"));
  const info=Number.isSafeInteger(requested)&&requested>0&&requested!==now.length?
    h("p",{class:"small hub-fallback",role:"status"},T("fallback",{from:requested,to:now.length,date:now.date})):null;
  nav.replaceChildren(...[themes,views,info,periodOf(view)?controls(view,now,keep):null].filter(Boolean));
}

function controls(view, now, keep) {
  const go = change => {
    const next = { ...keep, ...change };
    rememberDate(next.date);
    location.hash = insightHref(view, next);
  };
  const press = (label, on, run) => h("button", { type: "button", "aria-pressed": String(on), onclick: run }, label);
  return h("div", { class: "hub-period" },
    h("div", { class: "seg", role: "group", "aria-label": T("period") },
      daysOf(view).map(days => press(days === 1 ? T("oneDay") : days > 90 ? T("months", { n: 6 }) : [days, h("span", {}, " " + T("daysWord"))], now.days === days, () => {
        if (INSIGHT_DAYS.includes(days)) localStorage.setItem(STORE, days);
        go({ days });
      }))),
    h("div", { class: "hub-date" },
      h("button", { type: "button", class: "btn secondary small", "aria-label": t("common.previousPeriod"), title: t("common.previousPeriod"),
        onclick: () => go({ date: step(view, now, -1) }) }, "‹"),
      h("input", { type: "date", value: now.date, min: "2000-01-01", max: keep.today, lang: locale(), "aria-label": T(view === "morning" ? "morning" : "until"),
        onchange: e => { if (e.target.value && e.target.value <= keep.today) go({ date: e.target.value }); } }),
      h("button", { type: "button", class: "btn secondary small", "aria-label": t("common.nextPeriod"), title: t("common.nextPeriod"), disabled: now.date >= keep.today,
        onclick: () => { const date = step(view, now, 1); go({ date: date > keep.today ? keep.today : date }); } }, "›"),
      now.date !== keep.today ? h("button", { type: "button", class: "btn secondary small", onclick: () => go({ date: keep.today }) }, t("common.today")) : null));
}

/** Own start and end dates: rarely needed next to the shared period, so folded unless they are in use. */
export function customRange(view, ...fields) {
  const [from, to] = fields.map(x => x.querySelector("input").value);
  const length = Math.round((Date.parse(to) - Date.parse(from)) / 864e5) + 1;
  return h("details", { class: "hub-custom", open: !daysOf(view).includes(length) }, h("summary", {}, T("custom")), h("div", { class: "toolbar" }, fields));
}
