import { h, n, glu, gl, gdelta, unitLabel, fmtStamp, t } from "../lib.js";
import { clockAt } from "./insights.js";
import { chartMinute, clipPeriod, selectionStats } from "../chart-interval.js";
import { duration, nameInterval } from "./interval-note.js";
import { intervalHints } from "./interval-hints.js";
import { momentActions } from "./moment-actions.js";
import { gapRows } from "./signal-gaps.js";
import { visibleAxis } from "./glucose-plot.js";
import { icon } from "../panel.js";

export const dayLabel = p => p.condition && p.condition !== "other" ? t("personal."+p.condition) : t("journal.kind."+(p.dayKind ?? p.kind));

const M = 60_000;
const L = (k, params) => t("insights.selection." + k, params);
const btn = (label, action, attrs = {}) =>
  h("button", { type: "button", class: "btn secondary small", onclick: action, ...attrs }, label);

export function intervalPicker(
  svg,
  { state, width, height, top, axis, x, from, until, timeZone, samples, pulse, moments, periods, dragging, intervals = [], refresh,
    dayEntries = [], recognise = true, live = null, onSelection, interruptions = [], zoomInterval, focused = false },
) {
  if (until <= from) return { toggle: null, panel: null };
  const clock = t => clockAt(t, timeZone);
  const acrossDates = fmtStamp(from, "date", timeZone) !== fmtStamp(until - 1, "date", timeZone);
  const dateTime = tm => fmtStamp(tm, "weekday", timeZone);
  const saved = intervals.map(p => ({ ...p, kind:"named" }));
  const current = state.namedKey && saved.find(p => p.key === state.namedKey);
  if (current && state.active) {
    state.start = current.start;
    state.end = current.end;
    state.clipped = false;
  } else state.namedKey = null;
  const marks = [...svg.querySelectorAll(".tl-mark")];
  const ticks = [...svg.querySelectorAll(".tl-tick")].map(el => [el, Number(el.getAttribute("x"))]);
  const title = h("svg:text", { class: "ti-duration", y: top - 14, "text-anchor": "middle" });
  const stamp = h("svg:text", { class: "ti-stamp", y: axis + 19, "text-anchor": "middle" });
  const fill = h("svg:rect", { class: "ti-area", y: top, height: axis - top });
  const edge = () =>
    h(
      "svg:g",
      {},
      h("svg:line", { y1: top, y2: axis }),
      h("svg:rect", { x: -6, width: 12, y: (axis + top) / 2 - 15, height: 30, rx: 6 }),
      h("svg:path", { d: "M-1.6 -6v12M1.6 -6v12", transform: "translate(0 " + (axis + top) / 2 + ")" }),
    );
  const left = edge(),
    right = edge();
  const badge = (text, w, cy) =>
    h("svg:g", {}, h("svg:rect", { x: -w / 2, y: cy - 12, width: w, height: 24, rx: 6 }), text);
  const above = badge(title, 112, top - 19),
    below = badge(stamp, 120, axis + 14);
  const drawing = h("svg:g", { class: "ti-drawing", "aria-hidden": "true" }, fill, left, right, above, below);
  svg.append(drawing);

  const handle = (name, direction) =>
    btn(
      direction === 1 ? "+" : "−",
      () => {
        const next = state[name] + direction * M;
        if (name === "start") state.start = Math.max(from, Math.min(next, state.end - M));
        else state.end = Math.min(until, Math.max(next, state.start + M));
        state.clipped = false;
        state.namedKey = null;
        paint();
      },
      {
        "data-control": "ti-" + name + direction,
        "aria-label": L(name) + " · " + L(direction === 1 ? "later" : "earlier"),
      },
    );
  const control = name => {
    const label = h("strong", {}),
      minus = handle(name, -1),
      plus = handle(name, 1);
    const el = h("div", { class: "ti-bound" }, minus, h("span", {}, h("small", {}, L(name)), label), plus);
    return { el, label, minus, plus };
  };
  const start = control("start"),
    end = control("end");
  const edges = h("div", { class: "ti-edges" }, start.el, end.el);
  const text = h("div", { class: "ti-info", role: "status", "aria-atomic": "true" });
  const presets = h("div", { class: "ti-presets" });
  const labels = h("div", { class:"ti-labels", role:"group", "aria-label":L("named") });
  const days = h("div", {class:"ti-days small"});
  const chips = dayEntries.map(p => {
    const label = dayLabel(p);
    const el = h("a", {href:"#/logboek?date="+p.date}, [
      acrossDates ? fmtStamp(p.start,"date",timeZone) : "", t("journal.allDay"), label,
      p.ongoing ? t("personal.ongoing") : p.until ? t("personal.until")+" "+fmtStamp(p.end-1,"date",timeZone) : "",
    ].filter(Boolean).join(" · "));
    days.append(el);
    return {p,el};
  });
  const focusChart = () => {
    toggle.focus({ preventScroll:true });
    const box = svg.getBoundingClientRect();
    if (box.top < 64 || box.bottom > window.innerHeight - 80)
      svg.scrollIntoView({ block:"center", behavior:"instant" });
  };
  const gapList = gapRows(interruptions, timeZone, acrossDates, state, p => {
    const span = clipPeriod(p.start, p.end, from, until);
    if (!span) return;
    Object.assign(state, span, { active:true, namedKey:null, clipped:p.start < from || p.end > until });
    paint();
    focusChart();
  });
  function showSelection() {
    // At a chart edge a saved note can extend beyond the loaded samples.
    // Reopen that full record instead of presenting a fragment as the whole.
    const original = state.clipped && saved.find(p => p.key === state.namedKey);
    if (original) location.hash = "#/vandaag?interval=" + original.editable.id;
    else zoomInterval();
  }
  const shortcuts = [...saved, ...periods]
    .sort((a, b) => a.start - b.start)
    .flatMap(p => {
      const span = clipPeriod(p.start, p.end, from, until);
      if (!span) return [];
      const named = p.kind === "named";
      const shortcut = (chip = false) => btn(
        [p.label, " · ", acrossDates ? dateTime(span.start) : clock(span.start), "–", clock(span.end)],
        () => {
          Object.assign(state, span, { active:true, namedKey:named ? p.key : null, clipped:p.start < from || p.end > until });
          paint();
          if (named && zoomInterval) showSelection();
          else focusChart();
        },
        { class:"ti-preset small", "data-control":named ? (chip ? "ti-chip-" : "ti-named-") + p.editable.id : "ti-period-" + p.start, "data-kind":p.kind },
      );
      if (named) labels.append(shortcut(true));
      return [shortcut()];
    });
  presets.append(
    ...shortcuts,
    btn(
      L("full"),
      () => {
        Object.assign(state, { start: from, end: until, clipped: false, namedKey:null });
        paint();
        toggle.focus({ preventScroll: true });
      },
      { class: "ti-preset small", "data-control": "ti-full" },
    ),
  );
  const reset = btn(
    L("restart"),
    () => {
      state.start = state.end = null;
      state.clipped = false;
      state.namedKey = null;
      paint();
      toggle.focus({ preventScroll: true });
    },
    { "data-control": "ti-clear" },
  );
  const close = btn(
    L("close"),
    () => {
      toggle.click();
      focusChart();
    },
    { "data-control": "ti-close" },
  );
  const annotateSelection = (suggestedName = "") => {
    const {start, end} = state;
    nameInterval(start, end, timeZone, id => {
      Object.assign(state, {active:true, start, end, namedKey:"journal:" + id});
      void refresh();
    }, suggestedName, suggestedName ? null : hints.result());
  };
  const hints = intervalHints({zone:timeZone, from, until, enabled:recognise && !!refresh, live, state,
    open:({start,end})=>{
      Object.assign(state, {active:true,start,end,clipped:false,namedKey:null});
      paint();
      focusChart();
    }, useName:annotateSelection});
  const annotate = btn(L("name"), () => annotateSelection(),
    {class:"btn ti-name", "data-control":"ti-name", "aria-haspopup":"dialog"});
  const zoom = btn([icon("find",17), L("zoom")], showSelection, {
    class:"btn secondary ti-zoom", "data-control":"ti-zoom", "aria-label":L("zoomLabel"),
  });
  const tools = h("div", {class:"ti-selection-actions"}, zoom, annotate);
  const names = h("div", {class:"ti-names"});
  const actions = h("div", { class: "ti-actions" }, reset, close);
  const panel = h("section", { class: "ti-panel", "aria-label": L("details") }, tools, names, hints.info, edges, text, presets, actions);
  const toggle = btn(
    L("button"),
    () => {
      state.active = !state.active;
      state.start = state.end = null;
      state.clipped = false;
      state.namedKey = null;
      paint();
    },
    { class: "ti-toggle small", "data-control": "ti-toggle" },
  );
  const escape = ev => {
    if (ev.key === "Escape" && state.active && !focused) {
      ev.preventDefault();
      close.click();
    }
  };
  panel.addEventListener("keydown", escape);
  toggle.addEventListener("keydown", escape);
  const translate = (el, pos) => el.setAttribute("transform", "translate(" + pos + " 0)");
  const hide = (el, yes) => el.setAttribute("visibility", yes ? "hidden" : "visible");
  function positionBadges(a,b){
    const window = visibleAxis(svg,width);
    const lo = a == null ? 0 : x(a), hi = b == null ? lo : x(b);
    const c = window.center((lo + hi) / 2,61);
    const show = !focused && state.active && a != null && lo <= window.to && hi >= window.from;
    hide(above,!show);
    hide(below,!show);
    translate(above,c);
    translate(below,c);
    for (const [el, tick] of ticks) el.classList.toggle("ti-obscured", show && Math.abs(tick - c) < 87);
  }
  svg.addEventListener("gp-pan",()=>positionBadges(state.start,state.end));
  const clipped = () => clipPeriod(state.start, state.end, from, until);
  const summary = (s, a, b) => {
    const sameDay = fmtStamp(a, "date", timeZone) === fmtStamp(b, "date", timeZone);
    const when = tm => (sameDay ? clock(tm) : fmtStamp(tm, "weekday", timeZone));
    const stat = (name, r) => h("div", {}, h("small", {}, name), h("strong", {}, gl(r.v)), h("span", {}, when(r.t)));
    const result = [h("span", { class: "ti-sr" }, L("span", { duration: duration(s.duration) }))];
    if (!sameDay) result.push(h("div", { class: "small" }, when(a) + " – " + when(b)));
    if (state.clipped) result.push(h("p", { class: "ti-note small" }, L("clipped")));
    const heart = s.heart ? n(s.heart.low, 0) + (s.heart.high !== s.heart.low ? "–" + n(s.heart.high, 0) : "") : null;
    if (s.count) {
      result.push(
        h(
          "div",
          { class: "ti-head" },
          h("strong", {}, s.delta == null ? L("single") : gl(s.first.v) + " → " + glu(s.last.v)),
          s.delta == null
            ? glu(s.first.v) + " · " + when(s.first.t)
            : h("strong", { class: "ti-delta" }, gdelta(+s.delta.toFixed(5)) + " " + unitLabel()),
        ),
      );
      if (s.delta != null) {
        result.push(
          h(
            "div",
            { class: "ti-facts" },
            stat(L("low"), s.low),
            stat(L("high"), s.high),
            heart ? h("div", {}, h("small", {}, L("heart")), h("strong", {}, heart), h("span", {}, "bpm")) : null,
          ),
        );
        result.push(
          h(
            "div",
            { class: "small muted" },
            L("readings", { count: s.count, from: when(s.first.t), to: when(s.last.t) }),
          ),
        );
      }
      if (s.gap) result.push(h("p", { class: "ti-note small" }, L("gap", { duration: duration(s.gap) })));
    } else result.push(h("p", { class: "ti-note small" }, L("empty")));
    if (s.delta == null && heart) result.push(h("div", { class: "small" }, L("heart") + " · " + heart + " bpm"));
    const items = [
      ...s.periods.map(p => ({
        t: p.start,
        activityId:p.activityId,
        label: p.label + " · " + duration(Math.min(b, p.end) - Math.max(a, p.start)),
      })),
      ...s.moments,
    ].sort((a, b) => a.t - b.t);
    if (items.length)
      result.push(
        h(
          "div",
          { class: "ti-moments small" },
          items.map(e => h("div", {}, h("strong", {}, when(Math.max(e.t, a))), " ",
            e.activityId ? h("a", {href:"#/trainingen?id=" + e.activityId}, t("insights.activity") + " · " + e.label) : e.label)),
        ),
      );
    return result;
  };
  function paint() {
    const active = !!state.active;
    const valid = state.start != null && state.end != null ? clipped() : null;
    if (valid) {
      if (valid.start !== state.start || valid.end !== state.end) state.clipped = true;
      Object.assign(state, valid);
    } else if (state.start < from || state.start > until || state.end != null) {
      state.start = state.end = null;
    }
    const a = state.start,
      b = state.end;
    const selecting = active && !focused;
    if (svg.classList.contains("ti-selecting") !== selecting) {
      svg.classList.toggle("ti-selecting", selecting);
      for (const mark of marks) mark.setAttribute("tabindex", selecting ? "-1" : "0");
    }
    panel.hidden = !active;
    gapList?.filter(active ? valid : null);
    labels.hidden = active || !labels.childElementCount;
    for (const {p,el} of chips) el.hidden = active && b != null && (p.end <= a || p.start >= b);
    days.hidden = !chips.some(({el}) => !el.hidden);
    toggle.setAttribute("aria-pressed", String(active));
    hide(drawing, !active || a == null);
    svg.classList.toggle("ti-bounds", active && a != null);
    positionBadges(a,b);
    const matching = b == null ? [] : saved.filter(p => p.key === state.namedKey || (p.start === a && p.end === b))
      .sort((a,b) => Number(b.key===state.namedKey) - Number(a.key===state.namedKey));
    hints.update(active, a, b, matching[0], state.clipped);
    if (!drag) onSelection?.();
    if (!active) return;
    annotate.hidden = !refresh || b == null || !!matching.length;
    zoom.hidden = !zoomInterval || !valid || focused;
    tools.hidden = zoom.hidden && annotate.hidden;
    actions.hidden = focused;
    names.replaceChildren(...matching.map(p => h("div", { class:"ti-entry" },
      h("div", {}, h("strong", {}, p.label), p.note ? h("div", {class:"small"}, p.note) : null),
      momentActions({editable:p.editable, time:clock(p.start), description:p.label}, () => {
        state.namedKey = p.key;
        return refresh();
      }))));
    edges.hidden = focused || b == null;
    reset.hidden = a == null;
    presets.hidden = b != null;
    hide(right, b == null);
    if (a == null) {
      text.textContent = L("hint");
      return;
    }
    const lo = x(a),
      hi = x(b ?? a);
    translate(left, lo);
    translate(right, hi);
    fill.setAttribute("x", lo);
    fill.setAttribute("width", hi - lo);
    title.textContent = b == null ? L("start") : duration(b - a);
    stamp.textContent = clock(a) + (b == null ? "" : " – " + clock(b));
    if (b == null) {
      text.textContent = L("second", { time: clock(a) });
      return;
    }
    start.label.textContent = clock(a);
    end.label.textContent = clock(b);
    start.minus.disabled = a <= from;
    end.plus.disabled = b >= until;
    start.plus.disabled = end.minus.disabled = b - a <= M;
    const others = saved.filter(p => !matching.includes(p));
    text.replaceChildren(...summary(selectionStats(a, b, samples, pulse, moments, [...periods, ...others]), a, b));
  }
  let drag = null;
  const toTime = pos => chartMinute(from + ((pos - x(from)) * (until - from)) / (x(until) - x(from)), from, until);
  function point(ev, begin) {
    const rect = svg.getBoundingClientRect();
    const pos = ((ev.clientX - rect.left) * width) / rect.width;
    const y = ((ev.clientY - rect.top) * height) / rect.height;
    if (begin) {
      if (!ev.isPrimary || ev.button !== 0 || y < top - 4 || y > axis + 3 || pos < x(from) - 7 || pos > x(until) + 7)
        return;
      const { start: a, end: b } = state;
      const adjust = b != null && Math.min(Math.abs(pos - x(a)), Math.abs(pos - x(b))) < 15;
      const anchor = adjust
        ? Math.abs(pos - x(a)) < Math.abs(pos - x(b))
          ? b
          : a
        : a != null && b == null
          ? a
          : toTime(pos);
      drag = {
        id: ev.pointerId,
        anchor,
        px: ev.clientX,
        prev: { ...state },
        adjust,
        first: !adjust && (a == null || b != null),
      };
      svg.setPointerCapture(ev.pointerId);
      dragging(true);
    }
    if (!drag || drag.id !== ev.pointerId) return;
    const tm = Math.abs(ev.clientX - drag.px) < 4 && drag.first ? drag.anchor : toTime(pos);
    if (drag.adjust && Math.abs(ev.clientX - drag.px) < 3) return;
    const a = Math.min(drag.anchor, tm),
      b = Math.max(drag.anchor, tm);
    if (a === state.start && (b === a ? null : b) === state.end) return;
    state.start = a;
    state.end = b === a ? null : b;
    state.clipped = false;
    state.namedKey = null;
    paint();
  }
  function finish(ev, cancelled) {
    if (!drag || drag.id !== ev.pointerId) return;
    if (cancelled) {
      Object.assign(state, drag.prev);
      paint();
    }
    drag = null;
    dragging(false);
    onSelection?.();
  }
  svg.addEventListener("pointerdown", e => {
    if (state.active && !focused) point(e, true);
  });
  svg.addEventListener("pointermove", e => {
    if (drag) point(e, false);
  });
  svg.addEventListener("pointerup", e => {
    if (drag) point(e, false);
    finish(e, false);
  });
  for (const name of ["pointercancel", "lostpointercapture"]) svg.addEventListener(name, e => finish(e, true));
  paint();
  return { toggle:focused ? null : toggle, panel, labels, days, gapList:gapList?.list, recent:hints.recent };
}
