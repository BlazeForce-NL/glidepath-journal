import { fold } from "./combobox.js";
import { h, t, select } from "./lib.js";
import { locale } from "./i18n.js";

const collators = new Map();
const absent = v => v == null || v === "" || Number.isNaN(v);
// Order underlying quantities, never formatted dates or values such as "1.200,5 g".
// Missing values stay at the bottom in either direction. A real zero is a value.
export function compareValues(a, b, descending = false) {
  if (absent(a) || absent(b)) return Number(absent(a)) - Number(absent(b));
  const lang = locale();
  if (!collators.has(lang)) collators.set(lang, new Intl.Collator(lang, { numeric: true, sensitivity: "base" }));
  const result = typeof a === "number" && typeof b === "number" ? a - b : collators.get(lang).compare(a, b);
  return descending ? -result : result;
}

export const localTimeKey = (row) => row.localDate + "T" + String(row.localMinute).padStart(4, "0");

// Keep the help button separate so the two controls remain independently keyboard accessible.
export function sortHeaders(head, onSort, skip = []) {
  const headers = [...head.rows[0].cells];
  const buttons = headers.map((cell, index) => {
    if (skip.includes(index) || cell.firstChild?.nodeType !== Node.TEXT_NODE) return;
    const label = cell.firstChild.textContent.trim();
    if (!label) return;
    const button = h("button", { class: "sort-column", type: "button", onclick: () =>
      onSort(index, cell.getAttribute("aria-sort") === "ascending") }, label,
      h("span", { "aria-hidden": "true", class: "sort-mark" }));
    cell.firstChild.replaceWith(button);
    cell.scope = "col";
    return { button, label };
  });
  const indicate = (index, descending) => {
    buttons.forEach((entry, i) => {
      if (!entry) return;
      const isActive = i === index;
      if (isActive) headers[i].setAttribute("aria-sort", descending ? "descending" : "ascending");
      else headers[i].removeAttribute("aria-sort");
      const action = t(isActive && !descending ? "common.sortDesc" : "common.sortAsc", { label: entry.label });
      entry.button.title = action;
      entry.button.setAttribute("aria-label", action);
    });
  };
  indicate();
  return indicate;
}

const keys = new WeakMap();
export function dataRow(values, ...cells) {
  const row = h("tr", {}, cells);
  keys.set(row, values);
  return row;
}

// Only data rows move. Footers, filter messages and rows being edited keep their place.
export function sortableTable(attrs, head, body, foot = null, skip = []) {
  const table = h("table", attrs, head, body, foot);
  let column, desc;
  const indicate = sortHeaders(head, (index, descending) => {
    column = index;
    desc = descending;
    indicate(column, desc);
    table.resort();
  }, skip);
  table.resort = () => {
    if (column == null) return;
    const rows = [...body.rows];
    const sorted = rows.filter(row => keys.has(row)).sort((a, b) =>
      compareValues(keys.get(a)[column], keys.get(b)[column], desc));
    let i = 0;
    body.replaceChildren(...rows.map(row => keys.has(row) ? sorted[i++] : row));
  };
  return table;
}

// For read-only lists without totals, filter the current table locally. The
// underlying period, other charts and order of the rows are left untouched.
export function searchable(wrap, column, state = {}, searchColumns) {
  const table = wrap.querySelector("table");
  const rows = [...table.tBodies[0].rows];
  if (rows.length < 2 && !state.query && !state.category) return wrap;
  const indexed = rows.map(row => ({
    row,
    text: fold([...row.cells].filter((_, i) => !searchColumns || searchColumns.includes(i))
      .map(cell => [...cell.childNodes].map(c => c.textContent).join(" ")).join(" ")),
    category: keys.get(row)?.[column],
  }));
  const choices = [...new Set(indexed.map(r => r.category).filter(Boolean))].sort(compareValues);
  const label = table.tHead.rows[0].cells[column].querySelector(".sort-column").firstChild.textContent;
  const search = h("input", { type: "search", placeholder: t("common.findRows"), "aria-label": t("common.findRows"),
    value: state.query ?? "", autocomplete: "off" });
  if (!choices.includes(state.category)) state.category = "";
  const category = choices.length > 1 ? select([["", t("common.anyValue", { label })], ...choices.map(v => [v,v])],
    state.category, { "aria-label": label }) : null;
  const count = h("span", { class: "muted small", role: "status" });
  const reset = h("button", { class: "btn secondary small", type: "button", onclick: () => {
    search.value = "";
    if (category) {
      category.value = "";
      category.dispatchEvent(new Event("selectionrefresh"));
    }
    update();
    search.focus();
  } }, t("library.browse.reset"));
  function update() {
    state.query = search.value;
    state.category = category?.value ?? "";
    const words = fold(state.query).split(/\s+/);
    let shown = 0;
    for (const entry of indexed) {
      entry.row.hidden = "off" in entry.row.dataset || Boolean(state.category && entry.category !== state.category) || !words.every(w => entry.text.includes(w));
      if (!entry.row.hidden) shown++;
    }
    count.textContent = t("library.browse.results", { shown, total: rows.length });
    reset.hidden = !state.query && !state.category;
  }
  search.addEventListener("input", update);
  category?.addEventListener("change", update);
  update();
  return h("div", {}, h("div", { class: "table-search no-print" }, search, category, reset, count), wrap);
}

// GP-046. One ordered and filtered set of rows. The compact view reuses
// the formatted cells, including links, and opens secondary fields on demand.
export function compactRows(container, fields, action = null, group = "") {
  const table = container.querySelector("table");
  const body = table.tBodies[0];
  const labels = [...table.tHead.rows[0].cells].map(th =>
    (th.querySelector(".sort-column")?.textContent || th.firstChild?.textContent || "").trim());
  const list = h("div", { class: "compact-list" });
  const cards = new WeakMap();
  const build = row => {
    const cells = [...row.cells];
    const stamp = cells[0].textContent;
    const day = cells[0].querySelector("a")?.cloneNode(true);
    const values = fields.map(i => {
      const quality = i === "quality";
      const val = quality ? row.querySelector("[data-quality]")?.dataset.quality
        : cells[i].dataset.delta || [...cells[i].childNodes].map(el => el.textContent.trim()).filter(Boolean).join(" · ");
      return h("div", {}, h("span", { class: "muted small" }, quality ? t("common.recordQuality") : labels[i]), h("strong", {}, val || "–"));
    });
    const details = h("details", {}, h("summary", {}, t("common.showRecord"),
      h("span", { class:"visually-hidden" }, " · " + stamp)),
      h("dl", {}, cells.flatMap((cell, i) => {
        if (i === action || !cell.childNodes.length || (group && (i === 0 || fields.includes(i)))) return [];
        const copy = cell.cloneNode(true);
        return [h("dt", {}, labels[i]), h("dd", {}, [...copy.childNodes])];
      })));
    const link = action == null ? null : cells[action].querySelector("a")?.cloneNode(true);
    const card = h("article", { class:"compact-record", "data-record":row.dataset.record },
      h("div", { class:"compact-head" }, h("b", {}, day ?? stamp), link),
      h("div", { class: "compact-values" }, values), details);
    if (group) {
      // The expanded data spans the whole row, even on a medium-width tablet.
      const content = details.querySelector("dl");
      content.replaceChildren(...[...content.querySelectorAll("dt")].map(dt => h("div", {}, dt, dt.nextElementSibling)));
    }
    cards.set(row, card);
    return card;
  };
  const expand = h("button", {type:"button", class:"btn secondary small record-limit no-print", hidden:true, "aria-expanded":"false",
    onclick:() => {
      const shown = expand.getAttribute("aria-expanded") !== "true";
      expand.setAttribute("aria-expanded", String(shown));
      render();
      if (!shown) expand.scrollIntoView({block:"nearest"});
    }
  });
  const render = () => {
    const visible = [...body.rows].filter(row => !row.hidden);
    const all = !group || expand.getAttribute("aria-expanded") === "true";
    expand.hidden = visible.length <= 6;
    expand.textContent = all ? t("common.fewerRecords") : t("common.moreRecords", {n:visible.length - 6});
    list.replaceChildren(...(all ? visible : visible.slice(0,6)).map(row => cards.get(row) ?? build(row)));
    if (!list.childElementCount) list.append(h("p", { class: "muted" }, t("common.nothingMatched")));
  };
  // Sorted rows and search visibility both change in the underlying table.
  new MutationObserver(render).observe(body, { childList: true, subtree: true, attributes: true, attributeFilter: ["hidden"] });
  render();
  const menu = h("select", { "aria-label": t("common.orderCards") }, h("option", { value: "" }, t("common.orderCards")));
  [...table.tHead.rows[0].cells].forEach((th, i) => {
    if (th.querySelector(".sort-column")) menu.append(new Option(labels[i], String(i)));
  });
  const direction = h("button", { class: "btn secondary small", type: "button", disabled: true }, "↑");
  const apply = () => {
    if (!menu.value) return;
    const th = table.tHead.rows[0].cells[Number(menu.value)];
    th.querySelector(".sort-column").click();
    const down = th.getAttribute("aria-sort") === "descending";
    direction.textContent = down ? "↓" : "↑";
    direction.disabled = false;
    direction.setAttribute("aria-label", t(down ? "common.sortAsc" : "common.sortDesc", { label: labels[Number(menu.value)] }));
  };
  // WebKit can select the first real column when a disabled placeholder
  // is mounted. A hidden placeholder keeps the original (newest first) order.
  menu.firstChild.hidden = true;
  menu.value = "";
  menu.addEventListener("change", apply);
  direction.addEventListener("click", apply);
  const wrap = table.closest(".table-wrap");
  table.classList.add("all");
  if (group) {
    // All widths start with the same readable summary. Keep the table as the
    // single source for search, sort, links, help and the full comparison.
    const host = h("div", { class:"responsive-records sport-records", "data-record-group":group });
    if (container !== wrap) wrap.replaceWith(host);
    const choice = h("div", { class:"seg", role:"group", "aria-label":t("common.recordLayout") });
    const setTable = full => {
      host.classList.toggle("show-table", full);
      [...choice.children].forEach((btn, i) => btn.setAttribute("aria-pressed", String(full === (i === 1))));
    };
    for (const [i, key] of ["overview", "allColumns"].entries()) choice.append(
      h("button", {type:"button", onclick:() => setTable(i === 1)}, t("common." + key)));
    setTable(false);
    const syncSort = () => {
      const current = table.querySelector("th[aria-sort]");
      if (!current) return;
      menu.value = String(current.cellIndex);
      menu.dispatchEvent(new Event("selectionrefresh"));
      direction.disabled = false;
      const down = current.getAttribute("aria-sort") === "descending";
      direction.textContent = down ? "↓" : "↑";
      direction.setAttribute("aria-label", t(down ? "common.sortAsc" : "common.sortDesc", {label:labels[current.cellIndex]}));
    };
    new MutationObserver(syncSort).observe(table.tHead, {attributes:true, subtree:true, attributeFilter:["aria-sort"]});
    wrap.tabIndex = 0;
    wrap.setAttribute("role", "region");
    wrap.setAttribute("aria-label", t("common.scrollColumns"));
    host.append(h("div", {class:"record-toolbar no-print"}, choice,
      h("div", {class:"compact-controls"}, menu, direction)), list, expand,
      h("p", {class:"scroll-hint small muted no-print"}, t("common.scrollColumns")), wrap);
    return container === wrap ? host : container;
  }
  const expanded = h("details", { class: "full-table" }, h("summary", {}, t("common.allColumns")));
  const host = h("div", { class: "responsive-records" }, h("div", { class: "compact-controls" }, menu, direction), list, expanded);
  if (container !== wrap) wrap.replaceWith(host);
  expanded.append(wrap);
  // Desktop and print use the original table. CSS handles a later resize.
  expanded.open = matchMedia("(min-width: 801px)").matches;
  const observer = new ResizeObserver(() => {
    if (!host.isConnected) { observer.disconnect(); return; }
    const desktop = matchMedia("(min-width: 801px)").matches;
    if (desktop !== host.classList.contains("wide-table")) requestAnimationFrame(()=>{
      if(!host.isConnected || desktop!==matchMedia("(min-width: 801px)").matches)return;
      host.classList.toggle("wide-table", desktop);
      expanded.open = desktop;
    });
  });
  observer.observe(host);
  return container === wrap ? host : container;
}
