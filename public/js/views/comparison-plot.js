import { h, fmtDate, gl, glu, gdelta, unitLabel } from "../lib.js";
import { clockAt, I } from "./insights.js";

const STEP = 15 * 60_000;
// Match the server's 9 comparison checkpoints. Never extend the reference
// beyond elapsed time on the selected day. It is not a forecast.
const checkpoints = (d, now) => Math.min(9, Math.floor((now - d.at) / STEP) + 1);

export function priorValues(d, now) {
  const count = checkpoints(d, now);
  return d.matches.curve?.slice(0,count).map(p => p.max) ??
    d.examples.flatMap(e => e.points.slice(0,count).map(p => p.v));
}

export function drawPrior(svg, key, d, x, y, now, spread) {
  const count = checkpoints(d, now);
  const pos = i => x(d.at + i * STEP);
  const points = values => values.map((v,i) => pos(i) + "," + y(v));
  function line(label, values, index) {
    const cls = index === 1 ? "past-two" : "past-one";
    key.append(h("span", { class:"past-label " + cls }, label));
    svg.append(h("svg:polyline", { class:"past-line " + cls, points:points(values).join(" ") }));
    values.forEach((v,i) => svg.append(h("svg:circle", { class:"past-dot " + cls, cx:pos(i), cy:y(v), r:2.6 },
      h("svg:title", {}, label + " · +" + i * 15 + " min · " + glu(v)))));
  }
  if (d.matches.curve) {
    const band = d.matches.curve.slice(0,count);
    if (spread && count >= 2) {
      const area = [...points(band.map(p => p.max)), ...points(band.map(p => p.min)).reverse()];
      svg.append(h("svg:polygon", {class:"past-area", points:area.join(" ")}));
    }
    line(I("medianDays", {n:d.matches.count}), band.map(p => p.median), 0);
  } else d.examples.forEach((e,i) => line(fmtDate(e.date), e.points.slice(0,count).map(p => p.v), i));
}

export function priorReading(d, tm, now) {
  if (tm < d.at || tm > d.at + 8 * STEP) return "";
  const i = Math.min(checkpoints(d,now)-1, Math.round((tm-d.at)/STEP));
  const when = i === 0 ? I("start") : "+" + i*15 + " min";
  const current = d.points[i], p = d.matches.curve?.[i];
  const rows = [when];
  if (p) {
    rows.push(I("band", { median:gl(p.median), lo:gl(p.min), hi:glu(p.max) }));
    if (current) rows.push(clockAt(current.t,d.zone) + " · " + glu(current.v) + " · " +
      I("diff", {value:gdelta(current.v-p.median) + " " + unitLabel()}));
  } else {
    for (const e of d.examples) rows.push(fmtDate(e.date) + " " + clockAt(e.points[i].t,d.zone) + " · " + glu(e.points[i].v));
  }
  return rows.join(" · ");
}
