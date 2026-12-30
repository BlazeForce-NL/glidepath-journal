import { h } from "../lib.js";
import { fold } from "../combobox.js";

// A small set of decorative illustrations for meals without a saved photograph.
// They are never used as evidence for ingredients, weights or nutrition.
const shape = (tag, attrs) => h("svg:" + tag, attrs);
const disc = (x, y, r, fill) => shape("circle", { cx: x, cy: y, r, fill });
const curve = (d, stroke, width) => shape("path", { d, stroke, "stroke-width": width, "stroke-linecap": "round", fill: "none" });
const group = (transform, ...items) => h("svg:g", { transform }, items);
const leaf = (x, y, angle) => group("translate(" + x + " " + y + ") rotate(" + angle + ")",
  shape("path", { d: "M0 0Q-6 -22 27 -18Q26 4 0 0", fill: "#3d9361" }), curve("M0 0L17 -12", "#91c579", 2));
const repeat = (size, callback) => Array.from({ length: size }, (_, i) => callback(i));
const palettes = ["#f3c9b0", "#c5e1d7", "#d9d5ed", "#f0d99e", "#c3dbec", "#eac9d4"];
export function mealCover(name) {
  const title = fold(name);
  const seed = [...title].reduce((a,c) => a + c.charCodeAt(0), 0);
  let fill = "#f3eee1", food;
  if (/boterham|toast|brood|lunch|sandwich/.test(title)) {
    const toast = (x,y,r) => group("translate(" + x + " " + y + ") rotate(" + r + ")",
      shape("rect", { x: -40, y: -44, width: 80, height: 88, rx: 15, fill: "#e5aa65", stroke: "#a46336", "stroke-width": 5 }),
      shape("path", { d: "M-32 -39L35 -28L31 35L-37 27Z", fill: "#ffdb76" }),
      disc(17,11,6,"#efb958"),disc(-22,-7,4,"#efb958"));
    food = [toast(-23,-10,-14), toast(24,12,16), leaf(18,6,-75), leaf(18,6,36)];
  } else if (/kwark|haver|fruit|yog|ontbijt|muesli|berries/.test(title)) {
    fill = "#fff9ee";
    food = [repeat(7, i => group("rotate(" + (i*22-60) + ")", disc(0,-51,14,"#f2d394"), disc(0,-51,11,"#ffe7a6"), disc(0,-51,3,"#d4ad70"))),
      repeat(14, i => group("rotate(" + (i*13) + ")", curve("M16 20L19 24M35 32L39 35M28 46L31 48", "#c89056",5))),
      ...[[-16,22],[2,34],[-9,47],[-43,28],[9,9],[-30,4],[-26,40]].map(([x,y]) =>
        group("", disc(x,y,10,"#36456e"),disc(x-3,y-3,3,"#7187af"))), leaf(-3,6,36), leaf(-3,6,-68)];
  } else if (/pizza|pasta|spaghetti|soep|soup/.test(title)) {
    const pizza = title.includes("pizza"), pasta = /pasta|spaghetti/.test(title);
    fill = pizza ? "#e5a152" : "#c55330";
    food = [pizza && disc(0,0,62,"#f9d38c"), pasta && repeat(9, i => group("rotate(" + i*40 + ")",
      curve("M-41 -19Q-20 -71 28 -37T23 34Q-15 51 -24 27", "#f2bc59", 5))),
      repeat(7,i => group("rotate(" + (i*51) + ")", disc(0,-43,pizza ? 13 : 8,pizza ? "#c44933" : "#923b25"),
        disc(14,-28,4,"#ffdf9a"))), leaf(0,2,20),leaf(0,2,172),leaf(0,2,-80)];
  } else {
    fill = "#f4e3ba";
    food = [repeat(6, i => group("rotate(" + (i*27-132) + ")", disc(1,-46,17,"#357959"),
      disc(-8,-43,12,"#568f54"),disc(5,-52,11,"#7ab161"))),
      repeat(5, i => group("rotate(" + (i*34+16) + ")", disc(0,-48,13,"#eead4d"), disc(4,-44,7,"#ffce72"))),
      ...[-1,0,1].map(i => group("rotate(-30) translate(0 " + 17*i + ")",
        curve("M-27 4L24 -3","#b56542",15),curve("M-27 1L24 -6","#de9462",9))),leaf(5,4,50),leaf(6,4,-42)];
  }
  return h("svg:svg", { viewBox: "0 0 340 210", preserveAspectRatio: "xMidYMid slice", "aria-hidden": "true" },
    shape("rect", { width: 340, height: 210, fill: palettes[seed % palettes.length] }),
    group("translate(170 104) rotate(" + (seed % 35 - 18) + ")",
      shape("rect", { x: -172, y: -130, width: 102, height: 275, fill: "#ffffff", opacity: .21 }),
      curve("M-82 -140V140M-87 -140V140", "#ffffff99", 2),
      curve("M-108 -39V54M-117 -59V-34Q-108 -23 -99 -34V-59M-108 -59V-34M109 -32V54", "#ffffff", 5),
      shape("ellipse", { cx: 109, cy: -42, rx: 12, ry: 21, fill: "#ffffff" }),
      disc(2,7,92,"#34252019"),disc(0,0,91,"#fffdf6"),disc(0,0,76,"#e8e4d8"),disc(0,0,73,fill),food));
}
