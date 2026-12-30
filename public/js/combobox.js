// Progressive enhancement for both the application and the training timeline.
// Keep the original select as the source of truth for forms and change listeners.
import { t } from "./i18n.js";

const U = (key, params) => t("library.mealUi." + key, params);
export const fold = (text) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().trim();
export function matches(options, query) {
  const typed = fold(query);
  if (!typed) return options;
  const tokens = typed.split(/\s+/);
  const groups = [[], [], [], []];
  for (const o of options) {
    if (!tokens.every((t) => o.key.includes(t))) continue;
    const label = o.labelKey ?? o.key;
    // "kwark" should rank above "bakmix voor kwarktaart". Preserve order within a tier.
    const rank = label === typed || o.alias === typed ? 0 : label.startsWith(typed) ? 1 :
      tokens.every((t) => label.includes(t)) ? 2 : 3;
    groups[rank].push(o);
  }
  return groups.flat();
}

let serial = 0;
let active;
const controls = new WeakMap();
// Large catalogues share a single option index. Only the chosen option lives in the form.
const catalogues = new WeakMap();
export function setCatalogue(select, records) {
  catalogues.set(select, records);
}

function enhance(select) {
  if (select.multiple || select.size > 1 || !select.isConnected) return;
  const old = controls.get(select);
  if (old) {
    // The journal reuses controls when switching entry types.
    if (select.parentNode !== old.wrapper) {
      select.before(old.wrapper);
      old.wrapper.append(select);
      old.refresh();
    }
    return;
  }
  const wrapper = document.createElement("span");
  wrapper.className = "filter-select";
  const input = document.createElement("input");
  const id = "filter-list-" + ++serial;
  input.id = id + "-input";
  input.type = "text";
  input.autocomplete = "off";
  input.spellcheck = false;
  input.placeholder = U("filterPlaceholder");
  input.setAttribute("role", "combobox");
  input.setAttribute("aria-expanded", "false");
  input.setAttribute("aria-autocomplete", "list");
  input.setAttribute("aria-haspopup", "listbox");
  input.setAttribute("aria-description", U("filterHelp"));
  const label = select.getAttribute("aria-label") || select.labels?.[0]?.firstChild?.textContent?.trim();
  if (label) input.setAttribute("aria-label", label);
  const marker = document.createElement("span");
  marker.className = "filter-arrow";
  marker.setAttribute("aria-hidden", "true");
  select.before(wrapper);
  wrapper.append(input, marker, select);
  // Training labels can span multiple lines. Keep the real text input available
  // to touch, pointer and keyboard users and wrap its label when not searching.
  const multiline = select.hasAttribute("data-wrap-selection");
  if (multiline) wrapper.classList.add("wrap-selection");
  select.hidden = true;
  select.tabIndex = -1;
  let options, visible, cursor, list, status;
  function sync() {
    input.disabled = select.disabled;
    input.value = select.selectedOptions[0]?.label ?? "";
    input.title = input.value + " · " + U("filterTitle");
    if (multiline) wrapper.dataset.label = input.value;
  }
  function close() {
    if (active?.select !== select) return;
    list.remove();
    status.remove();
    input.setAttribute("aria-expanded", "false");
    input.removeAttribute("aria-controls");
    input.removeAttribute("aria-activedescendant");
    active = null;
    options = visible = list = status = null;
    sync();
  }
  function position() {
    if (!list) return;
    if (!input.isConnected || !input.getClientRects().length) return close();
    const box = input.getBoundingClientRect();
    const viewport = window.visualViewport;
    const top = viewport?.offsetTop ?? 0;
    const footer = input.closest(".meal-proposal")?.querySelector(".proposal-save");
    const bottom = Math.min(top + (viewport?.height ?? innerHeight),footer?.getBoundingClientRect().top ?? Infinity);
    const room = bottom - box.bottom;
    const above = room < 175 && box.top - top > room;
    const width = Math.min(Math.max(260, box.width), document.documentElement.clientWidth - 16);
    Object.assign(list.style, {
      width: width + "px",
      left: Math.max(8, Math.min(box.left, document.documentElement.clientWidth - width - 8)) + "px",
      maxHeight: Math.max(70, Math.min(290, (above ? box.top - top : room) - 12)) + "px",
    });
    // Measure after applying the height limit, including on narrow screens.
    list.style.top=(above ? box.top - list.offsetHeight - 4 : box.bottom + 4) + "px";
  }
  function highlight(i) {
    list.querySelector(".current")?.classList.remove("current");
    cursor = i;
    if (i >= list.childElementCount && i < visible.length) extend();
    const item = list.children[i];
    if (!item || !visible.length) {
      input.removeAttribute("aria-activedescendant");
      return;
    }
    input.setAttribute("aria-activedescendant", item.id);
    item.classList.add("current");
    if (item.offsetTop < list.scrollTop) list.scrollTop = item.offsetTop;
    else if (item.offsetTop + item.offsetHeight > list.scrollTop + list.clientHeight)
      list.scrollTop = item.offsetTop + item.offsetHeight - list.clientHeight;
  }
  function commit(i) {
    const option = visible?.[i]?.option;
    if (!option || select.disabled || option.disabled) return;
    if (catalogues.has(select)) {
      select.replaceChildren(new Option(option.label, option.value, true, true));
    } else {
      if (!select.contains(option)) return;
      select.selectedIndex = option.index;
    }
    close();
    input.setSelectionRange(0, input.value.length);
    // Re-selecting a suggested meal explicitly confirms it.
    select.dispatchEvent(new Event("input", { bubbles: true }));
    select.dispatchEvent(new Event("change", { bubbles: true }));
  }
  const isSelected = ({ option }) => catalogues.has(select) ? option.value === select.value : option.selected;
  function extend() {
    // All products remain searchable. Do not mount thousands of rows per keystroke.
    const start = list.childElementCount;
    const end = Math.min(start + 60, visible.length);
    const fragment = document.createDocumentFragment();
    for (let i = start; i < end; i++) {
      const row = document.createElement("div");
      row.id = id + "-" + i;
      row.setAttribute("role", "option");
      row.setAttribute("aria-posinset", String(i + 1));
      row.setAttribute("aria-setsize", String(visible.length));
      row.setAttribute("aria-selected", String(isSelected(visible[i])));
      row.textContent = visible[i].option.label;
      row.addEventListener("click", () => commit(i));
      fragment.append(row);
    }
    list.append(fragment);
  }
  function render(query) {
    visible = matches(options, query);
    let selected = visible.findIndex(isSelected);
    if (!query && selected >= 60) {
      visible = [visible[selected], ...visible.slice(0, selected), ...visible.slice(selected + 1)];
      selected = 0;
    }
    status.textContent = visible.length ? U("options", { count: visible.length }) : U("noResult");
    list.replaceChildren();
    if (visible.length) extend();
    else {
      const empty = document.createElement("div");
      empty.className = "muted";
      empty.textContent = U("noResultLong");
      list.append(empty);
    }
    list.scrollTop = 0;
    position();
    if (list) highlight(query ? 0 : selected);
  }
  function open() {
    if (list || input.disabled) return;
    active?.close();
    options = catalogues.get(select) ?? Array.from(select.options).filter((o) => !o.disabled && !o.hidden)
      .map((option) => ({ option, key: fold(option.label) }));
    list = document.createElement("div");
    list.className = "filter-menu";
    list.id = id;
    list.setAttribute("role", "listbox");
    list.setAttribute("aria-label", label || U("optionsLabel"));
    list.addEventListener("scroll", (e) => {
      if (e.target === list && list.childElementCount < visible.length &&
          list.scrollTop + list.clientHeight >= list.scrollHeight - 160) extend();
    });
    // Prevent mouse blur before click, without cancelling touch scrolling.
    list.addEventListener("mousedown", (e) => e.preventDefault());
    status = document.createElement("span");
    status.className = "filter-status";
    status.setAttribute("role", "status");
    (input.closest("dialog[open]") || document.body).append(list, status);
    input.setAttribute("aria-controls", id);
    input.setAttribute("aria-expanded", "true");
    active = { select, position, close, list };
    render("");
  }
  input.addEventListener("focus", () => { open(); input.select(); });
  input.addEventListener("click", () => { if (!list) open(); if (input.value === select.selectedOptions[0]?.label) input.select(); });
  input.addEventListener("input", (e) => {
    e.stopPropagation();
    open();
    if (list) render(input.value);
  });
  input.addEventListener("change", (e) => e.stopPropagation());
  input.addEventListener("blur", close);
  input.addEventListener("keydown", (e) => {
    if (e.isComposing) return;
    if (e.key === "Escape" && list) {
      e.preventDefault(); e.stopPropagation(); close(); input.select();
    } else if (e.key === "Enter" && list) {
      e.preventDefault();
      if (visible.length) commit(cursor < 0 ? 0 : cursor);
    } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      open();
      if (visible.length) highlight(Math.max(0, Math.min(visible.length - 1, cursor + (e.key === "ArrowDown" ? 1 : -1))));
    }
  });
  select.addEventListener("change", sync);
  select.addEventListener("selectionrefresh", sync);
  controls.set(select, { wrapper, refresh() { close(); sync(); } });
  sync();
}

export function installFilters() {
  const refresh = (e) => { if (active && e.target !== active.list) active.position(); };
  window.addEventListener("resize", refresh);
  window.addEventListener("scroll", refresh, true);
  window.visualViewport?.addEventListener("resize", refresh);
  window.visualViewport?.addEventListener("scroll", refresh);
  const watch = new MutationObserver((records) => {
    const changed = new Set();
    if (active && !active.select.isConnected) active.close();
    for (const r of records) {
      if (r.target instanceof HTMLSelectElement) changed.add(r.target);
      for (const node of r.addedNodes) {
        if (node instanceof HTMLSelectElement) enhance(node);
        else if (node instanceof Element && node.childElementCount) node.querySelectorAll("select").forEach(enhance);
      }
    }
    changed.forEach((s) => controls.get(s)?.refresh());
  });
  watch.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["disabled"] });
  document.querySelectorAll("select").forEach(enhance);
}
