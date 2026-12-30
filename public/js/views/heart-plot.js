import { h, n } from "../lib.js";
import { rollingMean, sensorPath } from "../sensor-curve.js";

const MIN = 60_000;

// Today and the Suunto timeline use the same gap rules. A watch reading,
// a training minute and an hourly average have different time resolutions.
// With `means` (a Map) the line is an average, collected there by reading time. The watch only measures once every
// ten minutes, so five minutes would average nothing: it takes the reading before and after. A training has a value
// per minute and gets five minutes.
export function drawHeart(svg, d, x, yH, interval, means = null) {
  const put = (tag, attrs, ...items) => svg.append(h("svg:" + tag, attrs, ...items));
  function hrLine(measured, gap, stroke, half) {
    const points = means ? rollingMean(measured, half, gap) : measured;
    if (means) for (const p of points) means.set(p.t, p.v);
    put("path", { class: stroke, d: sensorPath(points, x, yH, gap) });
    points.forEach((p, i) => {
      if ((!means && points.length <= 90) || ((!i || p.t - points[i - 1].t > gap) &&
        (i + 1 === points.length || points[i + 1].t - p.t > gap)))
        put("circle", { class: "sg-hr-dot", cx: x(p.t), cy: yH(p.v), r: 1.8 });
    });
  }
  // Split the watch line at training samples, even if a workout was short.
  const detailed = d.training.flatMap(w => w.points).sort((a,b) => a.t - b.t);
  let group = [], next = 0;
  for (const p of d.watch) {
    while (next < detailed.length && detailed[next].t <= p.t) {
      if (group.length) hrLine(group, 13 * MIN, "sg-heart", 11 * MIN);
      group = [];
      next++;
    }
    group.push(p);
  }
  if (group.length) hrLine(group, 13 * MIN, "sg-heart", 11 * MIN);
  for (const w of d.training) hrLine(w.points, w.highResolution ? 30000 : 100000, "sg-heart sg-training-hr", 2.5 * MIN);
  for (const p of d.hours) {
    put("line", { class: "sg-hour", x1: x(p.start), x2: x(Math.min(d.now, p.end)), y1: yH(p.v), y2: yH(p.v) },
      h("svg:title", {}, interval(p) + " · " + n(p.v, 0) + " bpm"));
  }
  return detailed;
}
