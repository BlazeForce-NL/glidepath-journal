// More than one watch brand (docs/wearables.md): connecting Garmin, choosing the main watch, and what each watch
// measures in its own way. The Garmin key goes to the server once and is never sent back or kept here.
import { h, get, send, t, n, notice, field, select, fmtDate, fmtStamp, addDays, todayLocal } from "../lib.js";
import { has } from "../i18n.js";
import { info } from "../help.js";
import { BRANDS, watchLabel } from "../watch-brand.js";

const W = (key, params) => t("watch." + key, params);
const GARMIN = "/api/v1/garmin-sync", WATCHES = "/api/v1/wearables";
const KEY_PAGE = "https://connect.garmin.com/app/settings/personalApiToken";
const fullDate = (date) => fmtStamp(Date.parse(date + "T12:00:00Z"), "dateLong");
const stamp = (at) => (at ? fmtStamp(at) : "–");
const button = (label, onclick, attrs = {}) => h("button", { type: "button", class: "btn secondary", onclick, ...attrs }, label);
const why = (code) => (has("watch.error." + code) ? W("error." + code) : W("error.other"));

// ---------- settings: connecting Garmin ----------

export function garminCard(first) {
  if (!first?.enabled) return null;
  const card = h("section", { class: "card pi-card", id: "garmin", "data-garmin-sync": "" });
  let s = first, timer, form = !first.connected && !first.hasData, message = null;

  async function act(method, path, body, ok) {
    try {
      s = await send(method, GARMIN + path, body);
      message = ok ? notice(ok, "ok") : null;
      return true;
    } catch (e) {
      message = notice(why(e.message), "error");
      return false;
    } finally { draw(); }
  }

  function connectForm() {
    const key = h("input", { type: "password", autocomplete: "off", spellcheck: "false", autocapitalize: "off", required: true, maxlength: 4096 });
    const today = todayLocal(), start = s.historyFrom ?? addDays(today, -90);
    const from = h("input", { type: "date", value: start, max: today, min: "2010-01-01", required: true });
    const ranges = [["90", W("history.d90")], ["365", W("history.y1")], ["all", W("history.all")], ["own", W("history.own")]];
    const range = select(ranges, start === addDays(today, -90) ? "90" : "own");
    const own = field(W("history.from"), from);
    const setRange = () => { own.style.display = range.value === "own" ? "" : "none"; if (range.value !== "own") from.value = range.value === "all" ? "2010-01-01" : addDays(today, -Number(range.value)); };
    range.addEventListener("change", setRange);
    const days = select([["", W("valid.unknown")], ...[30, 90, 180, 365].map((d) => [String(d), W("valid.days", { count: d })])], "");
    const files = h("input", { type: "checkbox", checked: s.keepFiles });
    const share = h("input", { type: "checkbox", required: true });
    const other = h("input", { type: "checkbox" });
    const otherRow = h("label", { class: "assistant-confirm", style: "display:none" }, other, h("span", {}, W("otherAccount")));
    const status = h("div", { role: "status" });
    const save = h("button", { type: "submit", class: "btn" }, W(s.connected ? "replace" : "connect"));
    setRange();
    return h("form", { class: "stack", onsubmit: async (e) => {
      e.preventDefault();
      save.disabled = true;
      status.textContent = W("checking");
      try {
        s = await send("POST", GARMIN + "/connect", { key: key.value.trim(), historyFrom: from.value, keepFiles: files.checked, validDays: days.value ? Number(days.value) : null, shareOk: share.checked, otherAccount: other.checked });
        form = false;
        message = notice(W("connected"), "ok");
        draw();
      } catch (err) {
        if (err.message === "account") otherRow.style.display = "";
        status.replaceChildren(notice(why(err.message), "error"));
        save.disabled = false;
      } finally { key.value = ""; }
    } },
      h("ol", { class: "small" }, h("li", {}, W("step1") + " ", h("a", { href: KEY_PAGE, target: "_blank", rel: "noopener noreferrer" }, W("keyPage"))), h("li", {}, W("step2")), h("li", {}, W("step3"))),
      field(W("key"), key),
      h("div", { class: "form-grid" }, field(W("valid.label"), days), field(W("history.label"), range), own),
      h("label", { class: "assistant-confirm" }, files, h("span", {}, W("keepFiles"), h("small", { class: "muted", style: "display:block" }, W("keepFilesHint")))),
      h("label", { class: "assistant-confirm" }, share, h("span", {}, W("share"))),
      otherRow, h("div", { class: "actions" }, save, s.connected || s.hasData ? button(t("common.cancel"), () => { form = false; draw(); }, { class: "btn ghost" }) : null), status);
  }

  function progress() {
    const waiting = s.datasets.filter((d) => d.progress !== null && d.progress < 1 && !["unsupported", "forbidden"].includes(d.state));
    const row = (d) => h("tr", {}, h("td", {}, W("dataset." + d.name)),
      h("td", {}, h("span", { class: "pill " + ({ failed: "flinke", partial: "matig" }[d.state] ?? "") }, W("state." + d.state)), d.error ? h("div", { class: "small muted" }, why(d.error)) : null),
      h("td", { class: "n" }, d.progress === null ? "–" : `${n(Math.floor(d.progress * 100), 0)}%`), h("td", {}, stamp(d.newest)));
    return [
      waiting.length && !s.error ? h("p", { class: "small", role: "status" }, W("progress", { from: fullDate(s.historyFrom), count: waiting.length })) : null,
      h("details", {}, h("summary", {}, W("perKind")), h("p", { class: "small muted" }, W("perKindHint")),
        h("div", { class: "table-wrap" }, h("table", { class: "data" }, h("thead", {}, h("tr", {}, ["kind", "status", "history", "newest"].map((c, i) => h("th", { class: i === 2 ? "n" : "" }, W("col." + c))))), h("tbody", {}, s.datasets.map(row)))),
        s.filesWaiting ? h("p", { class: "small muted" }, W("filesWaiting", { count: s.filesWaiting })) : null),
    ];
  }

  function removeBox() {
    const word = h("input", { autocomplete: "off", spellcheck: "false" });
    const go = button(W("removeDo"), async () => { go.disabled = true; await act("POST", "/purge", { confirm: word.value.trim() }, W("removed")); }, { class: "btn danger", disabled: true });
    word.addEventListener("input", () => { go.disabled = word.value.trim() !== "Garmin"; });
    return h("details", {}, h("summary", {}, W("removeTitle")), h("p", { class: "small" }, W("removeText")), field(W("removeWord"), word), go);
  }

  function draw() {
    clearTimeout(timer);
    const expires = s.keyExpires ? Math.round((Date.parse(s.keyExpires) - Date.parse(todayLocal())) / 86_400_000) : null;
    const cooling = s.lastAttempt && Date.now() - s.lastAttempt < 60_000;
    const facts = s.connected ? [
      h("div", { class: "pi-row" }, W("keyStored"), h("strong", {}, "••••••••", s.fromDeployment ? " " + W("fromServer") : "")),
      h("div", { class: "pi-row" }, W("validated"), h("strong", {}, stamp(s.validatedAt))),
      expires === null ? null : h("div", { class: "pi-row" }, W("expires"), h("strong", {}, fullDate(s.keyExpires))),
      h("div", { class: "pi-row" }, t("personal.syncLast"), h("strong", {}, stamp(s.lastSuccess))),
      h("div", { class: "pi-row" }, t("personal.syncNext"), h("strong", {}, s.busy ? t("personal.syncBusy") : stamp(s.next))),
      s.error ? notice(why(s.error), "warn") : expires !== null && expires <= 14 ? notice(W("expiresSoon", { count: Math.max(0, expires) }), "warn") : null,
      s.removedPeriods ? h("p", { class: "small muted" }, W("removedPeriods")) : null,
      progress(),
    ] : null;
    card.replaceChildren(...[h("h2", {}, W("title"), " ", info("watch.garmin", W("title"))), h("p", { class: "small" }, W("intro")), message,
      !s.available ? notice(W("unavailable"), "warn") : null, facts, form && s.available ? connectForm() : null,
      form || !s.available ? null : h("div", { class: "pi-actions" },
        s.connected && !["key", "storage"].includes(s.error) ? button(t("personal.syncRun"), () => act("POST", "/run"), { disabled: s.busy || !!cooling || s.error === "limited", class: "btn" }) : null,
        button(W(s.connected ? "newKey" : "connect"), () => { form = true; message = null; draw(); }, s.connected ? {} : { class: "btn" }),
        s.connected && !s.fromDeployment ? button(t("personal.disconnect"), () => window.confirm(W("disconnectConfirm")) && act("DELETE", "", undefined, W("disconnected"))) : null),
      s.connected && s.fromDeployment ? h("p", { class: "small muted" }, W("deploymentKey")) : null,
      !s.connected && s.hasData && s.available && !form ? removeBox() : null].flat(3).filter(Boolean));
    // Leave the form alone while someone is typing in it.
    if (s.connected && !form) timer = setTimeout(async () => {
      if (!card.isConnected || form || card.querySelector("details[open]")?.contains(document.activeElement)) return card.isConnected && !form ? draw() : undefined;
      const open = [...card.querySelectorAll("details")].map((d) => d.open);
      try { s = await get(GARMIN); } catch { /* the next round tries again */ }
      if (form) return;
      draw();
      card.querySelectorAll("details").forEach((d, i) => { d.open = open[i] ?? false; });
    }, s.busy ? 2000 : 30_000);
  }
  draw();
  return card;
}

// ---------- settings: which watch counts ----------

export function mainWatchCard(first) {
  if (!first || (first.used.length < 2 && !first.used.includes("garmin"))) return null;
  const card = h("section", { class: "card", id: "main-watch" });
  let w = first, message = null;
  const current = () => w.choices.at(-1)?.provider ?? "suunto";
  function draw() {
    const pick = select(Object.entries(BRANDS), current());
    const from = h("input", { type: "date", value: todayLocal(), max: addDays(todayLocal(), 1), required: true });
    const all = h("input", { type: "checkbox" });
    all.addEventListener("change", () => { from.disabled = all.checked; });
    const save = async (choices) => {
      try { const r = await send("PUT", WATCHES + "/choices", { choices }); w = { ...(await get(WATCHES)), choices: r.choices }; message = notice(W("main.saved"), "ok"); }
      catch { message = notice(W("error.other"), "error"); }
      draw();
    };
    const list = [{ from: null, provider: "suunto" }, ...w.choices];
    const other = w.recent.filter((r) => r.reason === "coverage");
    card.replaceChildren(...[h("h2", {}, W("main.title"), " ", info("watch.main", W("main.title"))), h("p", { class: "small" }, W("main.intro")), message,
      h("form", { class: "form-grid", onsubmit: (e) => {
        e.preventDefault();
        const start = all.checked ? "1900-01-01" : from.value;
        void save([...w.choices.filter((c) => c.from < start), { from: start, provider: pick.value }]);
      } }, field(W("main.watch"), pick), field(W("main.from"), from),
        h("label", { class: "assistant-confirm" }, all, h("span", {}, W("main.always"))), h("div", { class: "actions" }, h("button", { type: "submit", class: "btn secondary" }, t("common.save")))),
      h("ul", { class: "small" }, list.filter((c, i) => c.from !== null || list[i + 1]?.from !== "1900-01-01").map((c) => h("li", {}, watchLabel(c.provider), " · ", c.from === null || c.from === "1900-01-01" ? W("main.start") : W("main.since", { date: fullDate(c.from) })))),
      w.choices.length ? button(W("main.undo"), () => save(w.choices.slice(0, -1)), { class: "btn ghost small" }) : null,
      other.length ? h("p", { class: "small muted" }, W("main.coverage", { list: other.map((r) => `${fmtDate(r.date)} ${W("domain." + r.domain)}: ${watchLabel(r.provider)}`).join(", ") })) : null,
      h("details", {}, h("summary", {}, W("matrix.title")), h("p", { class: "small muted" }, W("matrix.intro")),
        h("div", { class: "table-wrap" }, h("table", { class: "data" }, h("thead", {}, h("tr", {}, [W("col.kind"), W("matrix.proof"), W("matrix.seen")].map((x) => h("th", {}, x)))),
          h("tbody", {}, w.capabilities.filter((c) => c.provider === "garmin").map((c) => h("tr", {}, h("td", {}, has("watch.dataset." + c.dataset) ? W("dataset." + c.dataset) : c.dataset),
            h("td", {}, W("evidence." + c.evidence)), h("td", {}, has("watch.state." + c.observed) ? W("state." + c.observed) : "–"))))))),
    ].filter(Boolean));
  }
  draw();
  return card;
}

// ---------- one training, more than one watch ----------

/** Which watches recorded this training, and whether they count as one. Empty when there is only one recording. */
export function trainingWatches(id, changed) {
  const box = h("div", {});
  const clock = (at) => fmtStamp(at, "short");
  function draw(d, message = null) {
    if (!d.others.length) { box.replaceChildren(); return; }
    const line = (x) => h("li", {}, h("strong", {}, watchLabel(x.provider)), " · ", clock(x.start), " · ", W("pair.minutes", { n: n(x.durationS / 60, 0) }),
      x.distanceM ? ` · ${n(x.distanceM / 1000, 2)} km` : "", x.avgHr ? ` · ♥ ${n(x.avgHr, 0)}` : "", " ", h("span", { class: "pill" }, W(x.duplicateOf === null ? "pair.counts" : "pair.kept")));
    const decide = async (o, verdict) => {
      try {
        const next = await send("POST", WATCHES + "/pair", { one: d.id, other: o.id, verdict });
        draw(next, notice(W("pair.saved"), "ok"));
        // The other recording may count from now on: the list of trainings changes with it.
        changed?.(next.duplicateOf ?? next.id);
      } catch { draw(d, notice(W("error.other"), "error")); }
    };
    box.replaceChildren(h("section", { class: "card" }, h("h2", {}, W("pair.title"), " ", info("watch.pair", W("pair.title"))), ...[message].filter(Boolean),
      h("ul", {}, line(d), d.others.map(line)),
      ...d.others.map((o) => h("div", { class: "toolbar" },
        h("span", { class: "small muted" }, W(o.verdict ? "pair.byYou" : o.sameTraining ? "pair.same" : "pair.unsure", { share: n(o.sharedPart * 100, 0), brand: watchLabel(o.provider) })),
        button(W(o.sameTraining ? "pair.split" : "pair.join"), () => decide(o, o.sameTraining ? "separate" : "same"), { class: "btn secondary small" }),
        o.verdict ? button(W("pair.auto"), () => decide(o, null), { class: "btn ghost small" }) : null))));
  }
  get(`${WATCHES}/training?id=${Number(id)}`).then((d) => draw(d)).catch(() => box.replaceChildren());
  return box;
}

// ---------- sport and recovery: what one brand measures in its own way ----------

const GROUPS = [
  ["recovery", ["body_battery_max", "body_battery_min", "body_battery_charged", "body_battery_drained", "stress_avg", "stress_max", "respiration_avg", "spo2_min"]],
  ["night", ["sleep_score", "hrv_night_avg", "hrv_week_avg", "hrv_baseline_low", "hrv_baseline_high", "hrv_status", "sleep_stress", "sleep_respiration"]],
  ["fitness", ["resting_hr", "vo2max_running", "vo2max_cycling", "fitness_age", "intensity_moderate_min", "intensity_vigorous_min", "floors_up", "active_kcal"]],
  ["logged", ["hydration_ml", "food_kcal", "food_carbs_g", "food_protein_g", "food_fat_g", "weight_goal_kg"]],
];
const UNIT = { "0-100": "", label: "", floors: "", years: "" };
/** Per day, per brand. A missing value stays a dash: not worn, not supported or not received. */
export function ownMetrics(from, to) {
  const box = h("div", {});
  get(`${WATCHES}/metrics?start=${from}&end=${to}`).then((d) => {
    const providers = [...new Set(d.rows.map((r) => r.provider))];
    box.replaceChildren(...providers.map((p) => section(p, d.rows.filter((r) => r.provider === p), d)));
  }).catch(() => box.replaceChildren());
  const show = (r, i) => (!r ? "–" : r.text !== null ? (has("watch.status." + r.text) ? W("status." + r.text) : r.text) : n(r.value, i.digits) + (UNIT[i.unit] ?? " " + i.unit));
  function section(p, rows, d) {
    const at = new Map(rows.map((r) => [r.date + r.metric, r])), dates = [...new Set(rows.map((r) => r.date))].sort().reverse();
    const latest = (m) => rows.findLast((r) => r.metric === m);
    const tiles = ["body_battery_max", "stress_avg", "sleep_score", "hrv_night_avg", "vo2max_running", "resting_hr"].flatMap((m) => { const r = latest(m); return r ? [h("div", { class: "tile" },
      h("div", { class: "label" }, W("metric." + m)), h("div", { class: "value" }, r.text === null ? n(r.value, d.info[m].digits) : show(r, d.info[m]), r.text === null && (UNIT[d.info[m].unit] ?? d.info[m].unit) ? h("small", {}, UNIT[d.info[m].unit] ?? d.info[m].unit) : null), h("div", { class: "sub" }, fmtDate(r.date)))] : []; });
    const tables = GROUPS.flatMap(([g, keys]) => {
      const cols = keys.filter((m) => rows.some((r) => r.metric === m));
      return cols.length ? [h("details", {}, h("summary", {}, W("group." + g)), h("div", { class: "table-wrap" }, h("table", { class: "data" },
        h("thead", {}, h("tr", {}, h("th", {}, W("col.date")), cols.map((m) => h("th", { class: "n" }, W("metric." + m))))),
        h("tbody", {}, dates.map((date) => h("tr", {}, h("td", {}, fmtDate(date)), cols.map((m) => h("td", { class: "n" }, show(at.get(date + m), d.info[m])))))))))] : [];
    });
    const zones = latest("hr_zones");
    return h("section", { class: "card" }, h("h2", {}, W("own.title", { brand: watchLabel(p) }), " ", info("watch.own", W("own.title", { brand: watchLabel(p) }))), h("p", { class: "small muted" }, W("own.note", { brand: watchLabel(p) })),
      tiles.length ? h("div", { class: "tiles" }, tiles) : null, tables, zones ? zoneBox(zones) : null);
  }
  /** Shown next to the own zones. Taking them over is a separate step in the coach profile, never automatic. */
  function zoneBox(r) {
    let zones;
    try { zones = JSON.parse(r.text); } catch { return null; }
    if (!Array.isArray(zones)) return null;
    return h("details", {}, h("summary", {}, W("zones.title")), h("p", { class: "small muted" }, W("zones.note", { date: fmtDate(r.date) }), " ", h("a", { href: "#/coach" }, W("zones.link"))),
      h("ul", { class: "small" }, zones.map((z) => h("li", {}, h("strong", {}, String(z.sport).toLowerCase().replaceAll("_", " ")), ": ", z.floors.join(" · "), " bpm"))));
  }
  return box;
}
