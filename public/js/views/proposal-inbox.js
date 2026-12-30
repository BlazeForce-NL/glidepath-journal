// Everything only the owner can confirm, in one card: what an assistant prepared (journal entries and food) and, on
// Vandaag, the scheduled insulin (basal.js) and the usual meal (meal-card.js). Each row is decided on its own; there is no "confirm all".
import { h, get, send, grams, t, notice, fmtDate, fmtStamp } from "../lib.js";
import { has } from "../i18n.js";
import { info } from "../help.js";
import { icon } from "../panel.js";
import { describe } from "./journal.js";
import { foodTitle, proposalBody } from "./food-proposals.js";
import { savedMoment } from "./moment-actions.js";

const Q = (key, params) => t("data.proposals." + key, params);
const SHOWN = 3;
// Rows move up after a decision, so a double tap must not decide the next one too.
const SETTLE_MS = 600;

function journalItem(p) {
  const values = describe(p), kind = has("data.proposals.kind." + p.kind) ? Q("kind." + p.kind) : p.kind;
  return { key: "proposals:journal:" + p.id, data: p, title: p.text,
    // A period already carries its start and end in the values.
    facts: [kind, p.data.intervalEndUtc ? null : fmtStamp(p.occurredUtc, "weekday", p.timeZone), values],
    // Insulin is entered in the app itself; the server refuses it from a proposal.
    canAccept: p.kind !== "insulin",
    decide: (accept) => send("POST", `/api/proposals/${p.id}/${accept ? "accept" : "reject"}`) };
}

function foodItem(p) {
  const v = p.preview, item = { key: "proposals:food:" + p.id, data: p, title: v?.title ?? p.name ?? t("data.food.kind." + p.kind), canAccept: !!v,
    decide: (accept) => send("POST", "/api/v1/food-proposals/" + p.id, { accept }) };
  if (!v) return { ...item, facts: [t("data.food.kind." + p.kind)], warning: t("data.food.outdated") };
  const guess = v.lines.some((l) => l.estimated), changed = v.action !== "new" && v.carbsWas !== null && v.carbsWas !== v.carbs;
  const total = (v.unknown ? "≥ " : guess ? "≈ " : "") + grams(v.carbs);
  return { ...item, body: () => proposalBody(p),
    // Something that already exists changes, or a value deserves attention: show it all before it can be confirmed.
    lookFirst: v.action !== "new" || v.kind !== "meal" || !!v.unknown || v.nevoDiffers.length > 0,
    facts: [foodTitle(v), v.date ? `${fmtDate(v.date)} ${v.time}` : null, v.kind === "product" ? null
      : changed ? t("data.food.totalChange", { was: grams(v.carbsWas), now: total }) : t(v.kind === "recipe" ? "data.food.totalPortion" : "data.food.total", { grams: total })] };
}

/**
 * An item: { key, data, title, facts, decide(accept) } and optionally accept / reject (button texts), canAccept, canReject,
 * edit (a link or button to change it first), body + lookFirst (the full preview), warning, urgent (never in the fold),
 * waiting: false (not counted), saved(accept, result) for the message, failed(err) and reload().
 * @param onDecided runs after a decision, to update the rest of the screen.
 * @param onCount gets the number of rows that wait for an answer whenever the list is drawn.
 */
export function proposalInbox(onDecided = () => {}, onCount = () => {}) {
  const host = h("div", { class: "inbox" });
  // Rows stay the same node while their proposal is unchanged, so live updates never fold or reset what is being read.
  const rows = new Map(), decided = new Set(), lists = { basal: [], meal: [], proposals: [] };
  let version = 0, settledAt = 0, more = null, trouble = null;
  const settle = () => { settledAt = Date.now() + SETTLE_MS; };

  function row(item) {
    const status = h("div", { "aria-live": "polite" }), actions = h("div", { class: "inbox-actions" }), reject = item.reject ?? Q("reject");
    const body = item.body ? h("details", {}, h("summary", {}, Q("details"))) : null;
    const entry = { item, busy: false };
    const button = (label, cls, run, attrs = {}) => h("button", { type: "button", class: "btn small " + cls, disabled: entry.busy, onclick: () => { if (Date.now() >= settledAt) run(); }, ...attrs }, label);
    const fill = () => { if (body.childElementCount === 1) body.append(h("div", { class: "inbox-body" }, item.body())); };
    function choose(focus) {
      const look = item.lookFirst && !body.open;
      actions.classList.remove("asking");
      actions.replaceChildren(...[
        item.canAccept === false ? null : look ? button(Q("look"), "", () => { settle(); body.open = true; }) : button(item.accept ?? Q("accept"), "", () => decide(true)),
        item.canReject === false ? null : button(icon("close", 18), "secondary inbox-no", discard, { "aria-label": reject, title: reject }),
      ].filter(Boolean));
      if (focus) actions.querySelector("button")?.focus({ preventScroll: true });
    }
    function discard() {
      settle();
      actions.classList.add("asking");
      actions.replaceChildren(button(reject, "secondary", () => decide(false)), button(Q("keep"), "ghost", () => choose(true)));
      actions.querySelector("button").focus({ preventScroll: true });
    }
    async function decide(accept) {
      if (entry.busy) return;
      entry.busy = true;
      let result;
      for (const b of actions.children) b.disabled = true;
      try {
        result = await item.decide(accept);
      } catch (err) {
        // The outcome may be unknown. The server never applies a proposal twice; reading the list again shows what is open.
        entry.busy = false;
        status.replaceChildren(notice(item.failed?.(err) ?? (err.status === 409 ? Q("changed") : Q("failed", { error: err.message })), "error"),
          button(Q("reload"), "secondary", () => { rows.delete(item.key); void (item.reload ?? refresh)(); }));
        choose();
        return;
      }
      const hadFocus = entry.el.contains(document.activeElement) || document.activeElement === document.body;
      decided.add(item.key);
      settle();
      paint();
      if (hadFocus) host.querySelector(".inbox-actions button")?.focus({ preventScroll: true });
      const { text, target, time } = item.saved?.(accept, result) ?? { text: Q(accept ? "accepted" : "rejected", { name: item.title }) };
      savedMoment(text, target, time, onDecided);
      await onDecided();
    }
    body?.addEventListener("toggle", () => { if (body.open) fill(); if (!entry.busy) choose(); });
    choose();
    entry.el = h("li", { class: "inbox-row", "data-key": item.key },
      h("div", { class: "inbox-text" }, h("b", {}, item.title), item.help ? [" ", info(item.help)] : null, h("div", { class: "muted small" }, item.facts.filter(Boolean).join(" · "))),
      item.warning ? h("div", { class: "inbox-warning" }, notice(item.warning, "warn")) : null, body, item.edit ?? null, actions, status);
    return entry;
  }

  function paint() {
    let items = Object.values(lists).flat().filter((i) => !decided.has(i.key));
    onCount(items.filter((i) => i.waiting !== false).length);
    const keep = new Set(items.map((i) => i.key));
    for (const key of rows.keys()) if (!keep.has(key)) rows.delete(key);
    if (!items.length) return host.replaceChildren(...(trouble ? [h("section", { class: "card" }, trouble)] : []));
    // What is on screen keeps its place; a newcomer joins at the end instead of pushing away the row being read.
    // Scheduled insulin is the exception: it comes first, so it never ends up in the fold.
    const order = [...rows.keys()], place = (i) => (i.urgent ? -1 : rows.has(i.key) ? order.indexOf(i.key) : order.length);
    items = items.sort((a, b) => place(a) - place(b));
    const nodes = items.map((item) => {
      const signature = JSON.stringify(item.data), old = rows.get(item.key);
      // A row that is being saved keeps its message and its buttons.
      if (old && (old.signature === signature || old.busy)) return old.el;
      const entry = Object.assign(row(item), { signature });
      rows.set(item.key, entry);
      return entry.el;
    });
    // Nothing moved: leave the focus and the scroll position alone.
    const shown = [...host.querySelectorAll(".inbox-row")];
    if (shown.length === nodes.length && shown.every((el, i) => el === nodes[i]) && (trouble ? host.contains(trouble) : !host.querySelector(".inbox-trouble"))) return;
    if (shown.length) settle();
    const limit = Math.max(SHOWN, items.filter((i) => i.urgent).length), rest = nodes.slice(limit), wasOpen = more?.open;
    more = rest.length ? h("details", { class: "inbox-more", open: !!wasOpen }, h("summary", {}, Q("more", { count: rest.length })), h("ul", { class: "inbox-list" }, rest)) : null;
    host.replaceChildren(h("section", { class: "card", "aria-labelledby": "inbox-title" },
      h("h2", { id: "inbox-title" }, Q("title", { count: nodes.length }), " ", info("data.proposals")),
      h("ul", { class: "inbox-list" }, nodes.slice(0, limit)), more, trouble));
  }

  /** Replace the open items of one source. */
  function set(source, items) {
    lists[source] = items;
    // Once a source no longer offers something, a later offer with the same key is a new one.
    for (const key of decided) if (key.startsWith(source + ":") && !items.some((i) => i.key === key)) decided.delete(key);
    paint();
  }

  /** @param count open proposals when already known; zero saves a request. */
  async function refresh(count) {
    const request = ++version;
    if (count === 0) { trouble = null; return set("proposals", []); }
    const [food, journal] = await Promise.allSettled([get("/api/v1/food-proposals"), get("/api/proposals")]);
    if (request !== version) return;
    const failed = [food, journal].find((r) => r.status === "rejected");
    if (failed) {
      // A failed read is not the same as "no proposals" (review GP-029). Rows already on screen stay.
      if (!lists.proposals.length) trouble = h("div", { class: "inbox-trouble" }, notice(Q("loadFailed", { error: failed.reason.message }), "error"),
        h("button", { class: "btn secondary small", type: "button", onclick: () => void refresh() }, Q("retry")));
      return paint();
    }
    trouble = null;
    set("proposals", [...journal.value.map(journalItem), ...food.value.map(foodItem)]);
  }
  return { host, refresh, set };
}
