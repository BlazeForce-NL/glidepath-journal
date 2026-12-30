import { h, fmtStamp } from "../lib.js";
import { clockAt, I } from "./insights.js";
import { duration } from "./interval-note.js";
import { showGaps } from "./chart-layers.js";

function description(p, zone, dates) {
  const crossesDay = fmtStamp(p.start, "date", zone) !== fmtStamp(p.end, "date", zone);
  const a = dates || crossesDay ? fmtStamp(p.start, "weekday", zone) : clockAt(p.start, zone);
  const b = crossesDay ? fmtStamp(p.end, "weekday", zone) : clockAt(p.end, zone);
  const range = p.open ? I("signal.since", { time:a }) : a + "–" + b;
  const title = I("signal.title") + " · " + duration(p.end - p.start);
  const history = p.history === 1 ? I("signal.single") : I("signal.history", { count:p.history });
  const counts = I("signal.readings", p) + (p.history ? " · " + history : "");
  const status = I("signal." + p.status);
  return { title, range, status, counts, label:[title, range, status, counts].join(" · ") };
}

// x clamps to the visible window. The caption always describes the original
// interval, including when only one edge is on screen.
export function drawGaps(svg, gaps = [], x, top, bottom, zone) {
  if (!showGaps) return;
  for (const p of gaps) {
    const a = x(p.start), b = x(p.end);
    if (b <= a) continue;
    svg.append(h("svg:g", { class:"signal-gap gap-" + p.status },
      h("svg:title", {}, description(p, zone, true).label),
      h("svg:rect", { x:a, y:top, width:b-a, height:bottom-top }),
      h("svg:path", { d:"M" + a + " " + bottom + "V" + top + "M" + b + " " + top + "V" + bottom }),
      h("svg:line", { x1:a, x2:b, y1:top, y2:top })));
  }
}

export function gapRows(gaps, zone, dates, state, select) {
  if (!gaps?.length) return null;
  const recent = gaps.slice().reverse();
  const items = recent.map(p => {
    const { title, range, status, counts } = description(p, zone, dates);
    return h(select ? "button" : "div", {
      class:"signal-row small gap-" + p.status,
      ...(select ? { type:"button", "data-control":"signal-" + p.start, onclick:() => select(p) } : {})
    }, h("span", { class:"signal-head" }, h("strong", {}, title), h("span", {}, range)),
      h("span", {}, h("b", {}, status), " · ", counts));
  });
  const summary = h("summary", { class:"small", "data-control":"signal-summary" });
  const list = h("details", {
    class:"signal-list", open:state.gapsOpen,
    ontoggle:e => { if (e.target.isConnected) state.gapsOpen = e.target.open; }
  }, summary, items);
  // Keep the list in one place while the user adjusts the selection.
  let lastCount;
  function filter(span) {
    let count = 0;
    recent.forEach((p, i) => {
      const hidden = !!span && (p.start >= span.end || p.end <= span.start);
      if (items[i].hidden !== hidden) items[i].hidden = hidden;
      if (!hidden) count++;
    });
    if (count === lastCount) return;
    lastCount = count;
    list.hidden = !count;
    summary.textContent = I("signal.list", { count });
  }
  filter();
  return { list, filter };
}
