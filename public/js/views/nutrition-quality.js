// Voedingsdata (docs/nutrition-quality.md): how good the nutritional data is, what was found, and corrections in one review.
// Nothing changes before the user approves it here; every approved correction can be taken back.
import { h, t, get, send, n, pageHead, notice, field, select, fmtStamp } from "../lib.js";
import { locale } from "../i18n.js";
import { fold } from "../combobox.js";
import { screenIntro } from "../help.js";
import { invalidateRef } from "../ref.js";
import { proposalBody } from "./food-proposals.js";

const Q = (key, params) => t("quality." + key, params);
const API = "/api/v1/nutrition";
const PAGE = 40, MAX_BATCH = 250;
const button = (label, onclick, cls = "secondary small") => h("button", { type: "button", class: "btn " + cls, onclick }, label);
const pill = (label, cls = "") => h("span", { class: "pill " + cls }, label);
const HREF = {
  product: (e) => "#/ingredienten?q=" + encodeURIComponent(e.name),
  recipe: (e) => "#/maaltijden?id=" + e.id,
  meal: (e) => `#/logboek?date=${localDate(e.at)}&edit=${e.id}`,
};
/** What to say on top of the batch that was just made. */
let carry = null;
const localDate = (ms) => { const d = new Date(ms), p = (x) => String(x).padStart(2, "0"); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`; };

export async function nutritionQualityView(root, params) {
  const batch = Number(params?.get("batch"));
  const note = carry;
  carry = null;
  return batch ? batchView(root, batch, note) : overview(root);
}

// ---------- dashboard and findings ----------

async function overview(root, state = {}) {
  const d = await get(API), o = d.overview;
  const reload = (next = {}) => overview(root, { ...state, ...next });
  const msg = h("div", { role: "status" });
  const fail = (err) => { msg.replaceChildren(notice(err.message, "error")); msg.scrollIntoView({ block: "center" }); };
  const pick = (next) => { Object.assign(state, { severity: "", rule: "", type: "", confidence: "", q: "", shown: PAGE }, next); findings.draw(); findings.node.scrollIntoView({ block: "start" }); };

  const tile = (label, value, sub, filter) => {
    const inner = [h("div", { class: "label" }, label), h("div", { class: "value" }, value), sub ? h("div", { class: "small muted" }, sub) : null];
    return filter && value ? h("button", { type: "button", class: "stat quality-tile", onclick: () => pick(filter) }, inner) : h("div", { class: "stat" }, inner);
  };
  const of = (x) => Q("of", { value: n(x, 0), total: n(o.products, 0) });
  const tiles = h("div", { class: "tiles quality-tiles" },
    tile(Q("tile.score"), o.scoreInUse === null ? "–" : `${o.scoreInUse} / 100`, Q("tile.scoreAll", { score: o.score ?? "–" })),
    tile(Q("tile.products"), o.products, Q("tile.inUse", { count: o.productsInUse })),
    tile(Q("tile.verified"), of(o.verified), Q("tile.verifiedSub")),
    tile(Q("tile.nevo"), o.nevoLinked, null, { rule: "nevo_suggestion" }),
    tile(Q("tile.label"), o.manufacturerVerified, null, { rule: "label_missing" }),
    tile(Q("tile.withoutCarbs"), o.withoutCarbs, null, { rule: "missing_carbs" }),
    tile(Q("tile.missing"), o.missingNutrients, null, { rule: "missing_nutrients" }),
    tile(Q("tile.duplicates"), o.duplicates, null, { rule: "duplicate" }),
    tile(Q("tile.recipes"), o.recipes, Q("tile.recipesSub", { incomplete: o.recipesIncomplete, totals: o.recipesWithoutTotals }), { type: "recipe" }));

  const check = button(Q("check"), async () => {
    check.disabled = true;
    check.textContent = Q("checking");
    try {
      const r = await send("POST", API + "/audit", {});
      await reload({ note: Q("checked", { count: r.newFindings }) });
    } catch (err) { check.disabled = false; check.textContent = Q("check"); fail(err); }
  }, "secondary");

  const open = d.batches.filter((b) => b.pending), done = d.batches.filter((b) => !b.pending && b.items);
  const batchLine = (b) => h("li", {}, h("a", { href: "#/voedingsdata?batch=" + b.id }, b.title), " ",
    h("span", { class: "small muted" }, [fmtStamp(b.createdAt, "short"), b.pending ? Q("batch.open", { count: b.pending }) : null,
      b.accepted ? Q("batch.accepted", { count: b.accepted }) : null, b.rejected ? Q("batch.rejected", { count: b.rejected }) : null, b.undone ? Q("batch.undone", { count: b.undone }) : null].filter(Boolean).join(" · ")));
  const findings = findingList(d.findings, state, fail, reload);

  if (state.note) { msg.append(notice(state.note, "ok")); delete state.note; }
  root.replaceChildren(pageHead(t("nav.section.library"), t("nav.route.voedingsdata"), Q("intro"), check), msg,
    d.notice ? notice(h("span", {}, Q("notice", { count: d.notice.newFindings }), " ", d.notice.batchId ? h("a", { href: "#/voedingsdata?batch=" + d.notice.batchId }, Q("noticeBatch")) : null)) : "",
    tiles,
    h("p", { class: "small muted" }, Q("scoreNote"), " ", o.lastAudit ? Q("lastAudit", { when: fmtStamp(o.lastAudit) }) : Q("noAudit"), " ", Q(d.automatic ? "autoOn" : "autoOff"), " ", h("a", { href: "#/instellingen" }, t("nav.route.instellingen"))),
    open.length ? h("section", { class: "card" }, h("h2", {}, Q("batch.waiting")), h("ul", { class: "quality-batches" }, open.map(batchLine))) : "",
    findings.node,
    done.length ? h("details", { class: "card" }, h("summary", {}, Q("batch.history")), h("ul", { class: "quality-batches" }, done.map(batchLine))) : "",
    screenIntro("quality"));
  // Seen once: the notice on Vandaag goes away, the findings stay.
  if (d.notice) send("POST", API + "/seen", {}).catch(() => {});
}

function findingList(all, state, fail, reload) {
  const chosen = new Set();
  const list = h("div", {}), foot = h("div", { class: "toolbar quality-actions" }), count = h("p", { class: "small muted", role: "status" });
  const rules = [...new Set(all.map((f) => f.rule))].map((r) => [r, Q("rule." + r)]).sort((a, b) => a[1].localeCompare(b[1], locale()));
  // Both kinds of duplicates in one choice, for the tile.
  if (rules.some(([r]) => r.startsWith("duplicate"))) rules.unshift(["duplicate", Q("rule.duplicate")]);
  const any = (key, values) => [["", Q("filter.all")], ...values.map((v) => [v, Q(`${key}.${v}`)])];
  const set = (key) => (e) => { state[key] = e.target.value; state.shown = PAGE; draw(); };
  const inputs = {
    severity: select(any("severity", ["error", "check", "info"]), "", { onchange: set("severity") }),
    type: select(any("type", ["product", "recipe", "meal"]), "", { onchange: set("type") }),
    confidence: select(any("confidence", ["high", "medium", "low"]), "", { onchange: set("confidence") }),
    impact: select(any("impact", ["used", "many"]), "", { onchange: set("impact") }),
    rule: select([["", Q("filter.all")], ...rules], "", { onchange: set("rule") }),
    q: h("input", { type: "search", oninput: set("q") }),
  };
  const aside = h("input", { type: "checkbox", onchange: () => { state.aside = aside.checked; chosen.clear(); draw(); } });
  const hit = (f) => Boolean(f.dismissed) === Boolean(state.aside) && (!state.severity || f.severity === state.severity) && (!state.type || f.entity.type === state.type) &&
    (!state.confidence || f.confidence === state.confidence) && (!state.rule || f.rule === state.rule || (state.rule === "duplicate" && f.rule.startsWith("duplicate"))) &&
    (!state.impact || f.impact.recipes + f.impact.meals >= (state.impact === "many" ? 5 : 1)) && (!state.q || fold(f.entity.name).includes(fold(state.q)));

  const make = async (button) => {
    const title = titleInput.value.trim() || Q("batch.defaultTitle", { date: fmtStamp(Date.now(), "dateLong") });
    button.disabled = true;
    try {
      const r = await send("POST", API + "/batches", { title, keys: [...chosen].slice(0, MAX_BATCH) });
      if (r.skipped.length) carry = notice(h("div", {}, h("p", {}, Q("batch.skipped", { count: r.skipped.length })), h("ul", {}, [...new Set(r.skipped.map((x) => x.reason))].map((x) => h("li", {}, x)))), "warn");
      location.hash = "#/voedingsdata?batch=" + r.batchId;
    } catch (err) { button.disabled = false; fail(err); }
  };
  const titleInput = h("input", { maxlength: 120, placeholder: Q("batch.titleHint") });
  const setAside = async (f, dismissed) => {
    try { await send("POST", API + "/findings", { key: f.key, dismissed }); f.dismissed = dismissed; chosen.delete(f.key); draw(); } catch (err) { fail(err); }
  };

  function row(f) {
    const box = f.canPropose && !f.dismissed ? h("input", { type: "checkbox", checked: chosen.has(f.key), "aria-label": Q("select", { name: f.entity.name }),
      onchange: (e) => { if (e.target.checked) chosen.add(f.key); else chosen.delete(f.key); actions(); } }) : h("span", {});
    const uses = [f.impact.recipes && f.entity.type !== "recipe" ? Q("inRecipes", { count: f.impact.recipes }) : null, f.impact.meals && f.entity.type !== "meal" ? Q("inMeals", { count: f.impact.meals }) : null].filter(Boolean).join(" · ");
    return h("article", { class: "quality-row" }, box, h("div", {},
      h("p", {}, h("a", { href: HREF[f.entity.type](f.entity) }, h("b", {}, f.entity.name)), " ",
        f.entity.at ? h("span", { class: "small muted" }, fmtStamp(f.entity.at, "weekday")) : null, " ",
        pill(Q("severity." + f.severity), "sev-" + f.severity), " ", pill(Q("rule." + f.rule)), " ", f.canPropose ? pill(Q("confidence." + f.confidence), "src") : null),
      h("p", {}, f.reason),
      f.current || f.recommended ? h("p", { class: "quality-values" }, f.current ? h("span", {}, h("small", { class: "muted" }, Q("now") + " "), f.current) : null,
        f.recommended ? h("span", {}, h("small", { class: "muted" }, Q("proposal") + " "), h("b", {}, f.recommended)) : null) : null,
      h("p", { class: "small muted" }, [uses, f.canPropose ? null : Q("byHand")].filter(Boolean).join(" · ")),
      f.evidence.length ? h("details", { class: "small" }, h("summary", {}, Q("evidence")), h("ul", {}, f.evidence.map((x) => h("li", {}, x)))) : null,
      f.dismissed ? button(Q("bringBack"), () => setAside(f, false), "ghost small") : button(Q("dismiss"), () => setAside(f, true), "ghost small")));
  }
  function actions(hits = all.filter(hit)) {
    const can = hits.filter((f) => f.canPropose && !f.dismissed), high = can.filter((f) => f.confidence === "high");
    const add = (items) => { for (const f of items) { if (chosen.size >= MAX_BATCH) break; chosen.add(f.key); } draw(); };
    const go = h("button", { type: "button", class: "btn", disabled: !chosen.size, onclick: (e) => make(e.currentTarget) }, Q("batch.make", { count: chosen.size }));
    foot.replaceChildren(...[
      high.length ? button(Q("selectHigh", { count: Math.min(high.length, MAX_BATCH) }), () => add(high)) : null,
      can.length ? button(Q("selectAll", { count: Math.min(can.length, MAX_BATCH) }), () => add(can)) : null,
      chosen.size ? button(Q("selectNone"), () => { chosen.clear(); draw(); }) : null,
      chosen.size ? field(Q("batch.title"), titleInput) : null, can.length || chosen.size ? go : null].filter(Boolean));
  }
  function draw() {
    for (const [k, el] of Object.entries(inputs)) if (el !== document.activeElement) el.value = state[k] ?? "";
    aside.checked = Boolean(state.aside);
    const hits = all.filter(hit), shown = state.shown ?? PAGE;
    count.textContent = Q("found", { count: hits.length });
    list.replaceChildren(...hits.slice(0, shown).map(row),
      ...(hits.length > shown ? [button(Q("more", { count: hits.length - shown }), () => { state.shown = shown + PAGE; draw(); })] : []),
      ...(hits.length ? [] : [h("p", { class: "muted" }, Q("none"))]));
    actions(hits);
  }
  draw();
  const dismissedCount = all.filter((f) => f.dismissed).length;
  const node = h("section", { class: "card quality-findings" }, h("h2", {}, Q("findings")), h("p", { class: "small muted" }, Q("findingsNote")),
    h("div", { class: "toolbar quality-filters" }, ["q", "severity", "rule", "type", "confidence", "impact"].map((k) => field(Q("filter." + k), inputs[k]))),
    dismissedCount ? h("label", { class: "quality-aside" }, aside, " ", Q("showDismissed", { count: dismissedCount })) : null, count, foot, list);
  return { node, draw };
}

// ---------- one batch ----------

async function batchView(root, id, note = null) {
  const b = await get(`${API}/batches/${id}`);
  // Certain ones are ticked on the first look only; after a decision the user picks again.
  const chosen = new Set(b.pending < b.items ? [] : b.list.filter((i) => i.status === "pending" && i.confidence === "high").map((i) => i.id));
  const msg = h("div", { role: "status" }, note ?? "");
  const state = { type: "", confidence: "" };
  const list = h("div", {}), bar = h("div", { class: "toolbar quality-actions" });
  const names = new Map(b.list.map((i) => [i.id, i.title]));
  let busy = false;

  async function run(action, ids) {
    if (busy) return;
    busy = true;
    for (const el of root.querySelectorAll("button, input[type=checkbox]")) el.disabled = true;
    try {
      // In parts, so one request stays short. The server skips what was already decided, so a repeat is safe.
      const total = { done: 0, skipped: 0, failed: 0, list: [] };
      for (let i = 0; i < ids.length; i += 50) {
        const r = await send("POST", `${API}/batches/${id}`, { action, ids: ids.slice(i, i + 50) });
        for (const k of ["done", "skipped", "failed"]) total[k] += r[k];
        total.list.push(...r.list);
      }
      invalidateRef();
      const failed = total.list.filter((r) => r.result === "failed");
      await batchView(root, id, notice(h("div", {}, h("p", {}, Q("result." + action, { count: total.done }), total.skipped ? " " + Q("result.skipped", { count: total.skipped }) : "", failed.length ? " " + Q("result.failed", { count: failed.length }) : ""),
        failed.length ? h("ul", {}, failed.map((r) => h("li", {}, `${names.get(r.id) ?? r.id}: ${r.error}`))) : null), failed.length ? "warn" : "ok"));
      root.scrollIntoView({ block: "start" });
    } catch (err) {
      // Unknown outcome: read the batch again instead of assuming.
      await batchView(root, id, notice(Q("result.unknown", { error: err.message }), "error")).catch(() => msg.replaceChildren(notice(err.message, "error")));
    }
  }
  const visible = () => b.list.filter((i) => (!state.type || i.kind === state.type) && (!state.confidence || i.confidence === state.confidence));
  function actions() {
    const open = visible().filter((i) => i.status === "pending" || i.status === "failed"), ids = b.list.filter((i) => chosen.has(i.id)).map((i) => i.id);
    const add = (items) => { for (const i of items) chosen.add(i.id); draw(); };
    const high = open.filter((i) => i.confidence === "high");
    const undoable = b.list.filter((i) => i.undoable);
    bar.replaceChildren(...[
      high.length ? button(Q("selectHigh", { count: high.length }), () => add(high)) : null,
      open.length ? button(Q("selectAll", { count: open.length }), () => add(open)) : null,
      ids.length ? button(Q("selectNone"), () => { chosen.clear(); draw(); }) : null,
      b.pending ? h("button", { type: "button", class: "btn", disabled: !ids.length, onclick: () => run("apply", ids) }, Q("apply", { count: ids.length })) : null,
      b.pending ? h("button", { type: "button", class: "btn secondary", disabled: !ids.length, onclick: () => run("reject", ids) }, Q("reject", { count: ids.length })) : null,
      undoable.length > 1 ? twice(Q("undoAll", { count: undoable.length }), Q("undoSure"), () => run("undo", undoable.map((i) => i.id))) : null].filter(Boolean));
  }
  function item(i) {
    const open = i.status === "pending" || i.status === "failed";
    const box = open ? h("input", { type: "checkbox", checked: chosen.has(i.id), "aria-label": Q("select", { name: i.title }), onchange: (e) => { if (e.target.checked) chosen.add(i.id); else chosen.delete(i.id); actions(); } }) : h("span", {});
    return h("article", { class: "quality-row" }, box, h("div", {},
      h("p", {}, pill(Q("status." + i.status), "bs-" + i.status), " ", i.confidence ? pill(Q("confidence." + i.confidence), "src") : null, i.preview ? null : [" ", h("b", {}, i.title)]),
      i.error ? notice(i.error, "warn") : null,
      i.preview ? proposalBody({ kind: i.kind, name: i.title, reason: i.reason, preview: i.preview }) : [
        i.reason ? h("p", { class: "muted" }, i.reason) : null, i.status === "outdated" ? h("p", { class: "small" }, Q("outdatedNote")) : null],
      i.status === "outdated" ? button(Q("discardOne"), () => run("reject", [i.id])) : null,
      i.undoable ? button(Q("undoOne"), () => run("undo", [i.id])) : null));
  }
  function draw() {
    list.replaceChildren(...visible().map(item));
    actions();
  }
  const set = (key) => (e) => { state[key] = e.target.value; draw(); };
  const any = (key, values) => [["", Q("filter.all")], ...values.map((v) => [v, Q(`${key}.${v}`)])];
  const nevo = b.list.some((i) => i.preview?.fields.some((f) => f.field === "nevo"));
  draw();
  root.replaceChildren(pageHead(h("a", { href: "#/voedingsdata" }, t("nav.route.voedingsdata")), b.title, Q("batch.intro")), msg,
    h("p", { class: "small muted" }, [fmtStamp(b.createdAt), Q("batch.open", { count: b.pending }), Q("batch.accepted", { count: b.accepted }), Q("batch.rejected", { count: b.rejected }), Q("batch.undone", { count: b.undone })].join(" · ")),
    nevo ? notice(Q("batch.nevoDose")) : "",
    h("section", { class: "card" },
      b.list.length > 5 ? h("div", { class: "toolbar quality-filters" }, field(Q("filter.type"), select(any("type", ["product", "recipe", "meal"]), "", { onchange: set("type") })),
        field(Q("filter.confidence"), select(any("confidence", ["high", "medium", "low"]), "", { onchange: set("confidence") }))) : null,
      bar, list));
}

/** A button that asks once more before it does something to everything. */
function twice(label, sure, run) {
  let asked = false;
  const b = button(label, () => { if (asked) return run(); asked = true; b.textContent = sure; });
  return b;
}
