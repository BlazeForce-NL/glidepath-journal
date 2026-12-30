// How a meal went down: one tap for the verdict, optional taps for complaints (src/meal-rating.ts). Every tap is saved at once.
import { h, t, get, send, notice } from "../lib.js";

const R = (key, params) => t("logbook.rating." + key, params);
const SCORES = ["good", "ok", "bad"];
const COMPLAINTS = ["full", "bloated", "heartburn", "nausea", "cramps", "diarrhea", "tired", "hungry"];
const HIDE_KEY = "glidepath.hideMealRating";

export const complaintLabel = key => R("complaint." + key);
/** "bad:bloated,tired" as words. */
export function ratingLabel(v) {
  const [score, list] = v.split(":");
  return [R(score), ...(list ? list.split(",").map(k => complaintLabel(k).toLowerCase()) : [])].join(", ");
}
const text = r => ratingLabel([r.score, r.complaints.join(",")].filter(Boolean).join(":"));

function control(entryId, rating, changed) {
  let now = rating, wanted = rating, busy = false;
  const status = h("div", { role: "alert" });
  const chip = (key, label, on, next) => h("button", { type: "button", class: "chip", "data-key": key, "aria-pressed": String(on), onclick: () => { wanted = next(); draw(key); void save(); } }, label);
  const scores = h("div", { class: "chips", role: "group", "aria-label": R("label") }), more = h("div", { class: "chips", role: "group", "aria-label": R("complaints") });
  const ask = h("p", { class: "small muted" }, R("complaints"));
  function draw(focus) {
    scores.replaceChildren(...SCORES.map(k => chip(k, R(k), wanted?.score === k, () => ({ score: k, complaints: wanted?.complaints ?? [] }))));
    more.replaceChildren(...(wanted ? COMPLAINTS.map(k => chip(k, complaintLabel(k), wanted.complaints.includes(k),
      () => ({ ...wanted, complaints: wanted.complaints.includes(k) ? wanted.complaints.filter(x => x !== k) : [...wanted.complaints, k] }))) : []));
    ask.hidden = more.hidden = !wanted;
    if (focus) box.querySelector(`[data-key="${focus}"]`)?.focus({ preventScroll: true });
  }
  // One request at a time, so quick taps end with the last choice.
  async function save() {
    if (busy) return;
    busy = true;
    try {
      while (now !== wanted) {
        const next = wanted;
        await send("POST", "/api/v1/meal-ratings", next ? { entryId, ...next } : { entryId, score: null });
        now = next;
      }
      status.replaceChildren();
      changed(now);
    } catch (e) {
      wanted = now;
      draw();
      status.replaceChildren(notice(e.message || R("failed"), "warn"));
    } finally { busy = false; }
  }
  const box = h("div", { class: "meal-rating" }, scores, ask, more, status);
  draw();
  return { box, clear: () => { wanted = null; draw(); void save(); } };
}

/** Folded line under a meal in the logbook. */
export function ratingRow(entry) {
  const summary = h("summary", {}), clear = h("button", { type: "button", class: "btn ghost small", onclick: () => c.clear() }, R("clear"));
  const show = r => { entry.rating = r; summary.textContent = r ? R("label") + " " + text(r) : R("label"); clear.hidden = !r; };
  const c = control(entry.id, entry.rating, show);
  show(entry.rating);
  c.box.append(h("div", {}, clear));
  return h("details", { class: "meal-rate" }, summary, c.box);
}

/** One question on Today about the last meal. Once answered it stays until "Klaar", so complaints can be added. */
export function ratingCard() {
  const host = h("div", {});
  let shown = null, touched = false, request = 0;
  const hide = () => { host.replaceChildren(); shown = null; touched = false; };
  async function refresh() {
    if (touched || !host.isConnected) return;
    const mine = ++request;
    let open;
    try { ({ open } = await get("/api/v1/meal-ratings")); } catch { return; }
    if (mine !== request || touched || !host.isConnected) return;
    let hidden = "";
    try { hidden = localStorage.getItem(HIDE_KEY) || ""; } catch { /* Tab only. */ }
    if (!open || hidden === String(open.entryId)) return hide();
    if (shown === open.entryId) return;
    shown = open.entryId;
    const close = h("button", { type: "button", class: "btn ghost small", onclick: () => {
      if (!touched) try { localStorage.setItem(HIDE_KEY, String(open.entryId)); } catch { /* Tab only. */ }
      hide();
    } }, R("later"));
    const c = control(open.entryId, null, () => { close.textContent = R("done"); });
    c.box.addEventListener("click", e => { if (e.target.closest(".chip")) touched = true; }, true);
    host.replaceChildren(h("section", { class: "card fp-meal" }, h("h2", {}, R("title", { name: open.name || R("meal") })), c.box, close));
  }
  return { host, refresh };
}
