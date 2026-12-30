import { h, kindPill } from "../lib.js";
import { I } from "./insights.js";

const kinds = ["meal", "insulin", "exercise", "sleep", "note"];
export const initialMomentLayers = () => new Set(kinds);

// Today opens calm: the glucose line, the target range, meals and insulin. Everything else is one tick away and
// remembered on this device. Its own key, so choices from before the calm chart do not fill it up again.
const TODAY_KEY = "glidepath.today.layers";
const TODAY_LAYERS = [...kinds, "heart", "factor", "peaks"];
export function todayLayers() {
  try {
    const saved = JSON.parse(localStorage.getItem(TODAY_KEY));
    if (Array.isArray(saved)) return new Set(saved.filter(k => TODAY_LAYERS.includes(k)));
  } catch { /* Optional display preference. */ }
  return new Set(["meal", "insulin"]);
}
export function saveTodayLayers(visible) {
  try { localStorage.setItem(TODAY_KEY, JSON.stringify([...visible])); } catch { /* This tab only. */ }
}

// Only the shading is optional. Curves, cursors and quality indicators must
// always use the full interruption data, even when this layer is off.
const GAP_KEY = "glidepath.showSignalGaps";
export let showGaps = false;
const FACTOR_KEY = "glidepath.showFactors";
export let showFactors = true;
try { showFactors = localStorage.getItem(FACTOR_KEY) !== "0"; } catch { /* Optional display preference. */ }
try { showGaps = localStorage.getItem(GAP_KEY) === "1"; } catch { /* Optional display preference. */ }

export function gapLayer(redraw) {
  return h("label", { class:"check" },
    h("input", { type:"checkbox", checked:showGaps, onchange:e => {
      showGaps = e.target.checked;
      try { localStorage.setItem(GAP_KEY, showGaps ? "1" : "0"); } catch { /* This tab only. */ }
      redraw();
    } }), I("signal.layer"));
}

export function chartLayers(redraw, ...options) {
  const factors = h("label", {class:"check"}, h("input", {type:"checkbox", checked:showFactors, onchange:e=>{
    showFactors=e.target.checked;
    try { localStorage.setItem(FACTOR_KEY,showFactors?"1":"0"); } catch { /* This tab only. */ }
    redraw();
  }}),I("factor.layer"));
  return h("details", { class:"gp-layers" }, h("summary", {}, I("layers")),
    h("div", { class:"gp-layer-picks" }, options, factors, gapLayer(redraw)));
}

export function momentLayers(visible, redraw) {
  return kinds.map(kind => layerPick(visible, kind, kind === "sleep" ? I("sleep") : kindPill(kind), redraw));
}

export function layerPick(visible, kind, label, redraw, attrs = {}) {
  return h("label", { class:"check", ...attrs }, h("input", {
    type:"checkbox", checked:visible.has(kind), onchange:e => {
      if (e.target.checked) visible.add(kind); else visible.delete(kind);
      redraw();
    }
  }), label);
}
