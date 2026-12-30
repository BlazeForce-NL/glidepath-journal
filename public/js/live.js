import { invalidateRef } from "./ref.js";
// Register only nodes that own dynamic data. Detached screens disappear from
// the query and their handlers can be garbage-collected with them.
const handlers = new WeakMap();
export function onLive(node, paint) {
  node.setAttribute("data-auto-update", "");
  let busy = false, queued = false;
  handlers.set(node, async () => {
    if (busy) { queued = true; return; }
    busy = true;
    try {
      do {
        queued = false;
        if (!node.isConnected || document.hidden) return;
        try { await paint(); } catch { /* Keep the last complete screen on a transient error. */ }
      } while (queued);
    } finally { busy = false; }
  });
}

// Share one authenticated, same-origin signal stream per visible app window.
// Do not cache readings in the browser or keep a connection open in the background.
export function startLive(refreshMonitor) {
  let stream, lastSignal = 0, refreshedAt = 0, retryAt = 0;
  let reconnect = false;
  const refresh = () => {
    if (document.hidden) return;
    refreshedAt = Date.now();
    invalidateRef();
    void refreshMonitor();
    for (const node of document.querySelectorAll("[data-auto-update]")) void handlers.get(node)?.();
  };
  const disconnect = () => {
    stream?.close();
    stream = undefined;
    reconnect = true;
  };
  function connect() {
    if (stream || document.hidden || !navigator.onLine || !window.EventSource) return;
    lastSignal = Date.now();
    let source;
    try { source = new EventSource("/api/v1/live"); }
    catch { retryAt = Date.now() + 30_000; return; }
    stream = source;
    source.onmessage = event => {
      if (source !== stream) return;
      lastSignal = Date.now();
      if (event.data === "update" || (event.data === "ready" && reconnect && Date.now() - refreshedAt > 1000)) refresh();
      reconnect = false;
    };
    source.onerror = () => {
      if (source !== stream) return;
      disconnect();
      retryAt = Date.now() + 10_000;
    };
  }
  function resume() {
    disconnect();
    if (document.hidden) return;
    refresh();
    connect();
  }
  document.addEventListener("visibilitychange", resume);
  window.addEventListener("online", resume);
  window.addEventListener("offline", resume);
  window.addEventListener("pagehide", disconnect);
  window.addEventListener("pageshow", e => { if (e.persisted) resume(); });
  setInterval(() => {
    if (document.hidden) return;
    const now = Date.now();
    if (stream && now - lastSignal > 45_000) disconnect();
    // Refresh ages and outage warnings even when no new reading arrives.
    if (now - refreshedAt >= (stream && !reconnect ? 65_000 : 15_000)) refresh();
    if (!stream && now >= retryAt) connect();
  }, 5000);
  refreshedAt = Date.now();
  connect();
}

// Restore display choices in refreshed read-only analytics and import lists.
// Forms, notes, pickers and editor hosts remain mounted outside these blocks.
export function copyViewState(old, next) {
  function pair(selector, apply) {
    const targets = next.querySelectorAll(selector);
    old.querySelectorAll(selector).forEach((el, i) => { if (targets[i]) apply(el, targets[i]); });
  }
  pair("details:not(.sg-timeline *, .sport-records .compact-record *)", (a, b) => { b.open = a.open; });
  pair(".table-search input[type=search], .table-search select", (a, b) => {
    b.value = a.value;
    b.dispatchEvent(new Event(b.tagName === "SELECT" ? "change" : "input"));
  });
  pair(".compact-controls", (a, b) => {
    const menu = b.querySelector("select");
    const value = a.querySelector("select")?.value;
    if (!value || !menu || a.querySelector("button")?.disabled) return;
    menu.value = value;
    menu.dispatchEvent(new Event("change"));
    if (a.querySelector("button")?.textContent !== b.querySelector("button")?.textContent)
      b.querySelector("button")?.click();
  });
  pair("table", (a, b) => {
    const th = a.querySelector("th[aria-sort]");
    if (!th) return;
    const target = b.tHead?.rows[0]?.cells[th.cellIndex];
    const button = target?.querySelector(".sort-column");
    if (button && target.getAttribute("aria-sort") !== th.getAttribute("aria-sort")) {
      button.click();
      if (target.getAttribute("aria-sort") !== th.getAttribute("aria-sort")) button.click();
    }
  });
  for (const group of old.querySelectorAll("[data-record-group]")) {
    const nextGroup = next.querySelector('[data-record-group="' + group.dataset.recordGroup + '"]');
    if (!nextGroup) continue;
    if (group.classList.contains("show-table")) nextGroup.querySelector(".record-toolbar .seg button:last-child").click();
    if (group.querySelector(".record-limit[aria-expanded=true]")) nextGroup.querySelector(".record-limit").click();
    const open = new Set([...group.querySelectorAll(".compact-record:has(details[open])")].map(row => row.dataset.record));
    // Search/sort may materialise different cards in a mutation observer.
    if (open.size) queueMicrotask(() => {
      for (const row of nextGroup.querySelectorAll(".compact-record")) {
        if (open.has(row.dataset.record)) row.querySelector("details").open = true;
      }
    });
  }
  pair(".table-wrap", (a, b) => {
    const x = a.scrollLeft, y = a.scrollTop;
    if (x || y) requestAnimationFrame(() => { if (b.isConnected) b.scrollTo(x, y); });
  });
}

// These screens keep their period picker, optional daily question and report
// notes. Only swap the read-only region once its new data has loaded.
export function followAnalysis(root, key, redraw, params) {
  if (!["dashboard", "dagen", "sport", "sport-glucose", "rapport"].includes(key)) return;
  const editing = () => root.querySelector(".table-search:focus-within, .filter-select input[aria-expanded=true], .sport-records .table-wrap:focus-within");
  onLive(root, async () => {
    if (editing() || !root.firstElementChild) return;
    const next = document.createElement("div");
    const currentHeader = root.firstElementChild;
    await redraw(next, params, root);
    if (!root.isConnected || root.firstElementChild !== currentHeader || !next.firstElementChild || editing()) return;
    copyViewState(root, next);
    // Refresh the source count and last measurement without replacing the active date picker.
    if (currentHeader.matches(".page-head") && next.firstElementChild.matches(".page-head"))
      currentHeader.firstElementChild.replaceWith(next.firstElementChild.firstElementChild);
    const slot = next.querySelector(":scope > [data-live-plot]");
    const chart = slot && root.querySelector(":scope > .sg-timeline");
    const keep = ".feeling, .report-share, .report-editor";
    const end = root.querySelector(":scope > .report-editor, :scope > .report-share");
    const content = [...next.children].slice(1).filter(node => !node.matches(keep));
    for (const child of [...root.children].slice(1)) {
      if (child !== chart && !child.matches(keep)) child.remove();
    }
    const fragment = document.createDocumentFragment();
    for (const child of content) {
      if (child === slot) root.insertBefore(fragment, chart);
      else fragment.append(child);
    }
    root.insertBefore(fragment, end);
  });
}
