// Shared drawing for small curves: gaps stay open and only the part outside the range is coloured.
import { h } from "../lib.js";
import { outsidePath } from "../curve-math.js";

export { curvePath } from "../curve-math.js";

export const outside = (values, s, x, y) => [["high", s.high], ["low", s.low]].map(([side, limit]) => {
  const d = outsidePath(values, limit, side, x, y);
  return d ? h("svg:path", { d, class: "mini-" + side }) : null;
});
