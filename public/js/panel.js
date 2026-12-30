import { h } from "./lib.js";
import { t } from "./i18n.js";

// Simple line icons (24 px grid, stroke = currentColor); drawn here so the CSP needs no image files.
const ICON_PATHS = {
  expand: "M4 10V4h6M14 4h6v6M20 14v6h-6M10 20H4v-6",
  layers: "m12 3 10 5-10 5L2 8zM2 12l10 5 10-5M2 16l10 5 10-5",
  today: "M12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.6l1.4 1.4M17 17l1.4 1.4M5.6 18.4 7 17M17 7l1.4-1.4M12 8a4 4 0 1 0 0 8a4 4 0 0 0 0-8z",
  log: "M5 4h14v16H5zM8 8h8M8 12h8M8 16h5",
  analysis: "M4 20V10M10 20V4M16 20v-7M22 20H2",
  sport: "M3 12h4l3-7 4 14 3-7h4",
  sleep: "M20.5 14A9 9 0 0 1 10 3.5 9 9 0 1 0 20.5 14Z",
  library: "M5 4h5v16H5zM10 4h4v16h-4zM15 5l4 1-3 14-4-1",
  data: "M4 6c0-1.7 3.6-3 8-3s8 1.3 8 3-3.6 3-8 3-8-1.3-8-3zM4 6v12c0 1.7 3.6 3 8 3s8-1.3 8-3V6M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3",
  settings: "M4 6h9M17 6h3M4 12h3M11 12h9M4 18h11M19 18h1M15 4v4M9 10v4M17 16v4",
  find: "M20.5 20.5l-5.3-5.3M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0",
  close: "M6 6l12 12M6 18 18 6",
  next: "M9 5l7 7-7 7",
  back: "M15 5l-7 7 7 7",
  speak: "M12 3a3 3 0 0 0-3 3v5a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3zM5 11a7 7 0 0 0 14 0M12 18v3M9 21h6",
  meal: "M4 3v6a3 3 0 0 0 6 0V3M7 3v18M19 3c-3 1-5 5-5 11h5M19 3v18",
  insulin: "M4 20l3-3M5 15 15 5l4 4L9 19zM13 4l7 7M17 7l3-3M18 2l4 4M9 11l2 2",
  note: "M12 5H5v15h15v-7M10 14v-3L19 2l3 3-9 9z",
  feeling: "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M9 9v1M15 9v1M8 14q4 5 8 0",
  weight: "M5 3h14q2 0 2 2v14q0 2-2 2H5q-2 0-2-2V5q0-2 2-2M7 8q5-4 10 0l-2 5H9zM12 12l1-3",
  medication: "M4 13l9-9a5 5 0 0 1 7 7l-9 9a5 5 0 0 1-7-7M8 9l7 7",
  rapport: "M6 2h8l5 5v15H5V2zM14 2v6h5M9 12h6M9 16h6",
  trend: "M3 18l6-7 4 3 8-9M15 5h6v6",
  timeline: "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 7v5l4 2",
  help: "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M9 9a3 3 0 1 1 4 3q-1 .5-1 2M12 17v.1",
  feedback: "M3 4h18v13H9l-6 4zM7 9h10M7 13h6",
  more: "M5 12h.01M12 12h.01M19 12h.01",
  add: "M12 5v14M5 12h14",
  life: "M12 20S4 15 4 9a4 4 0 0 1 8-1.5A4 4 0 0 1 20 9c0 6-8 11-8 11z",
  party: "M5 3h14l-7 9zM12 12v8M8 20h8M8 7h8",
  trip: "M4 8h16v12H4zM9 8V4h6v4M9 12v4M15 12v4",
  medal: "M12 3a6 6 0 1 0 0 12 6 6 0 0 0 0-12zM8.6 14.2 7 21l5-2.6L17 21l-1.6-6.8",
  star: "M12 3l2.7 5.8 6.3.8-4.6 4.3 1.2 6.2-5.6-3.1-5.6 3.1 1.2-6.2L3 9.6l6.3-.8z",
  box: "M4 8l8-4 8 4v9l-8 4-8-4zM4 8l8 4 8-4M12 12v9",
  shield: "M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6zM12 8v8M8 12h8",
  edit: "M15 5l4 4M4 20l5-1L21 7a2.8 2.8 0 0 0-4-4L5 15z",
  strength: "M8 12h8M5 7v10M8 5v14M16 5v14M19 7v10M2 10v4M22 10v4",
  check: "M5 12.5l4.5 4.5L19 7",
  thumb: "M7 11v9H4v-9zM7 11l4-8a2.5 2.5 0 0 1 2.5 2.5V9H19a2 2 0 0 1 2 2.4l-1.3 7A2 2 0 0 1 17.7 20H7",
  swap: "M4 8h14M14 4l4 4-4 4M20 16H6M10 12l-4 4 4 4",
  play: "M7 4.5v15l12-7.5z",
  up: "M6 15l6-6 6 6",
  down: "M6 9l6 6 6-6",
  delete: "M4 6h16M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7",
};
export function icon(name, size = 22) {
  return h("svg:svg", { class: "icon", viewBox: "0 0 24 24", width: size, height: size, "aria-hidden": "true", fill: "none", stroke: "currentColor", "stroke-width": name === "more" ? 3 : 1.8, "stroke-linecap": "round", "stroke-linejoin": "round" },
    h("svg:path", { d: ICON_PATHS[name] }));
}


// Native modality keeps focus, the on-screen keyboard and nested dialogs
// (e.g. the meal assistant) on the active surface. Opening saves nothing.
export function panel(title, extraClass = "", busy = () => false) {
  const close = () => { if (!busy()) dialog.close(); };
  const button = h("button", { type: "button", class: "gp-icon-btn", "aria-label": t("common.close"), onclick: close }, icon("close"));
  const heading = h("h2", {}, title);
  const head = h("div", { class: "gp-panel-head" }, heading, button);
  const content = h("div", { class: "gp-panel-content" });
  const dialog = h("dialog", { class: "gp-panel " + extraClass, "aria-label": title }, head, content);
  const resize = () => {
    const viewport = window.visualViewport;
    if (!viewport) return;
    dialog.style.setProperty("--panel-size", Math.floor(viewport.height * .96) + "px");
    dialog.style.setProperty("--panel-offset", Math.max(0, innerHeight - viewport.height - viewport.offsetTop) + "px");
  };
  const open = focus => {
    resize();
    window.visualViewport?.addEventListener("resize", resize);
    document.body.append(dialog);
    dialog.showModal();
    (focus ?? button).focus({ preventScroll: true });
    addEventListener("hashchange", close);
  };
  dialog.addEventListener("cancel", e => {
    if (busy() || dialog.querySelector(".help-panel, [aria-expanded=true][role=combobox]")) e.preventDefault();
  });
  dialog.addEventListener("close", () => {
    removeEventListener("hashchange", close);
    window.visualViewport?.removeEventListener("resize", resize);
    dialog.remove();
  }, { once: true });
  dialog.addEventListener("click", e => {
    if (e.target !== dialog) return;
    const rect = dialog.getBoundingClientRect();
    if (e.clientX < rect.left || e.clientX > rect.right || e.clientY < rect.top || e.clientY > rect.bottom) close();
  });
  return { dialog, head, heading, content, open, close };
}
