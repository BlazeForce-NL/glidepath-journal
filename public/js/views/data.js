import { copyViewState, onLive } from "../live.js";
import { libreCard } from "../librelinkup.js";
import { searchable, sortableTable, dataRow } from "../sorting.js";
// Gegevens: upload exports, import history, LibreLinkUp status, AI proposals and MCP connections.
// The help centre moved to help-center.js; the re-export below keeps the router working.
import { h, get, send, n, t, pageHead, notice, field, chosenDate, addDays, fmtStamp } from "../lib.js";
import { has } from "../i18n.js";
import { info, screenIntro } from "../help.js";
import { monitorCard, refreshMonitor } from "../personal.js";
import { proposalInbox } from "./proposal-inbox.js";

export { helpView } from "./help-center.js";

const typeLabel = (type) => (has(`data.type.${type}`) ? t(`data.type.${type}`) : type);
const when = (ms) => (ms ? fmtStamp(ms, "weekday") : "–");
const day = (ms) => (ms ? fmtStamp(ms, "dateLong") : "");
/** Inventory categories are still Dutch codes from the server (docs/i18n-server.md, "Still Dutch only"). */
const categoryLabel = (c) => (has(`data.yourData.category.${c}`) ? t(`data.yourData.category.${c}`) : c);
const importStatus = (s) => (has(`data.imports.status.${s}`) ? t(`data.imports.status.${s}`) : s);
const heading = (tag, key, helpKey) => h(tag, {}, t(key), helpKey ? [" ", info(helpKey)] : null);

async function postAction(path) {
  let res;
  try {
    res = await fetch(path, { method: "POST", credentials: "same-origin", headers: { "X-Glidepath-Action": "1" } });
  } catch {
    throw new Error(t("data.noConnection"));
  }
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

/** Optional reads: a failure is shown as "unknown", never as "off" or "empty" (review GP-029). */
const UNKNOWN = Symbol("unknown");
const maybe = (p) => p.catch(() => UNKNOWN);

function claudeSharing(access) {
  if (!access || (!access.connection && !access.multiple)) return null;
  const box = h("div", { class: "proposal" });
  const render = (state) => {
    const feedback = h("div", { "aria-live": "polite" });
    const change = h("button", { type: "button", class: "btn secondary small", onclick: async () => {
      change.disabled = true;
      try {
        const next = await send("POST", "/api/mcp/claude-read", { enabled: !state.enabled, connection: state.connection });
        render(next);
      } catch {
        change.disabled = false;
        feedback.replaceChildren(notice(t("data.mcp.claudeFailed"), "error"));
      }
    } }, t(state.enabled ? "data.mcp.claudeDisable" : "data.mcp.claudeEnable"));
    box.replaceChildren(h("p", { "aria-live": "polite" }, h("b", {}, t(state.enabled ? "data.mcp.claudeOn" : "data.mcp.claudeOff"))));
    if (state.multiple) box.append(notice(t("data.mcp.claudeMultiple"), "warn"));
    const details = h("details", { class: "more" }, h("summary", {}, t("data.mcp.claudeDetails")), h("p", {}, t("data.mcp.claudeExplanation")));
    if (state.enabled) box.append(change);
    else if (state.connection) details.append(change);
    box.append(details, feedback);
  };
  render(access);
  return box;
}

export async function dataView(root) {
  const [status, imports, conn, mcp, sync, watches] = await Promise.all([
    get("/api/v1/status"), get("/api/imports"), maybe(get("/api/connectors")), maybe(get("/api/mcp")), maybe(get("/api/v1/sync")), maybe(get("/api/v1/wearables")),
  ]);
  const unknown = t("data.unknown");
  const result = h("div", { class: "upload-result", "aria-live": "polite" });
  const input = h("input", { type: "file", multiple: true, accept: ".csv,.json,text/csv,application/json" });
  input.addEventListener("change", async () => {
    const files = [...input.files];
    input.value = "";
    const ul = h("ul", {});
    result.replaceChildren(ul);
    let added = 0;
    for (const file of files) {
      const li = h("li", {}, t("data.upload.busy", { name: file.name }));
      ul.append(li);
      try {
        const res = await fetch(`/api/import?name=${encodeURIComponent(file.name)}`, {
          method: "POST", credentials: "same-origin",
          headers: { "Content-Type": "application/octet-stream", "X-Glidepath-Import": "1" }, body: file,
        });
        const r = await res.json().catch(() => ({}));
        if (!res.ok) { li.textContent = t("data.upload.failed", { name: file.name, error: r.error || res.status }); li.className = "err"; continue; }
        added += r.rowsNew;
        li.textContent = t("data.upload.result", {
          name: file.name, type: typeLabel(r.sourceType), new: n(r.rowsNew, 0), duplicate: n(r.rowsDuplicate, 0), rejected: n(r.rowsRejected, 0),
        });
      } catch {
        li.textContent = t("data.upload.failed", { name: file.name, error: t("data.noConnection") });
        li.className = "err";
      }
    }
    void refreshMonitor();
    if (added > 0) result.append(h("button", { class: "btn secondary small", type: "button", onclick: () => dataView(root) }, t("data.upload.refresh")));
  });

  const g = Object.fromEntries(status.glucose.map((x) => [x.series, x]));
  const llu = conn === UNKNOWN ? UNKNOWN : conn?.librelinkup;
  const garmin = watches?.sources?.find((x) => x.provider === "garmin");
  const inbox = proposalInbox(() => dataView(root));
  await inbox.refresh();

  const scopeWords = (scope) => scope.includes(":read") ? scope.split(" ").map(s => s.replace(":read","").replaceAll("_"," ")).join(", ") : [["demo", "data.mcp.scope.demo"], ["weekly", "data.mcp.scope.weekly"], ["health", "data.mcp.scope.health"],
    ["read", "data.mcp.scope.read"], ["propose", "data.mcp.scope.propose"], ["import", "data.mcp.scope.import"]]
    .filter(([s]) => scope.split(" ").includes("glidepath." + s)).map(([, k]) => t(k)).join(", ");
  const mcpTitle = () => heading("h2", "data.mcp.title", "data.mcp");
  const mcpCard = mcp === UNKNOWN
    ? h("section", { class: "card" }, mcpTitle(), notice(t("data.mcp.unknown", { unknown }), "error"))
    : mcp.enabled ? h("section", { class: "card", id: "mcp" }, mcpTitle(),
      h("p", {}, t("data.mcp.address"), " ", h("code", {}, mcp.url)),
      claudeSharing(mcp.claude),
      mcp.connections.length ? mcp.connections.map((c) => h("div", {class:"access-card"},
        t("data.mcp.connection", { client: c.clientName, scope: scopeWords(c.scope), last: when(c.lastCallAt) }),
        h("ul", {class:"small"}, [
          c.claudeHealth ? t("data.mcp.extended") : "",
          c.coachWrite ? t(c.profileWrite ? "data.mcp.profileWrite" : "data.mcp.coachWrite") : "",
          !c.researchRead ? t("data.mcp.notebookOff") : [t("data.mcp.notebookRead"), c.researchPropose ? t("data.mcp.suggest") : "", c.researchRun ? t("data.mcp.run") : ""].filter(Boolean).join(" · "),
          c.lastSaveAt ? t("data.mcp.saved", {at:when(c.lastSaveAt)}) : ""
        ].filter(Boolean).map(s=>h("li",{},s))),
        h("a",{href:"#/onderzoek",class:"btn small secondary"},t("data.mcp.accessLink")), " ",
        h("button", { type: "button", class: "secondary", onclick: async (e) => {
          e.target.disabled = true;
          try {
            await postAction(`/api/mcp/revoke?client=${encodeURIComponent(c.clientId)}`);
            dataView(root);
          } catch (err) {
            e.target.disabled = false;
            e.target.after(notice(t("data.mcp.revokeFailed", { error: err.message }), "error"));
          }
        } }, t("data.mcp.revoke"))))
        : h("p", { class: "muted" }, t("data.mcp.none")),
      mcp.audit.length ? h("details", { class: "more" }, h("summary", {}, t("data.mcp.audit")), h("ul", { class: "small" }, mcp.audit.map((a) => h("li", {},
        t("data.mcp.auditLine", { at: when(a.at), tool: a.tool, args: a.args, outcome: a.outcome, items: n(a.items, 0), bytes: n(a.bytes, 0) }))))) : null)
      : null;

  const lluText = (llu, g) => {
    if (llu === UNKNOWN) return unknown;
    if (!llu?.enabled) return t("data.status.lluOff");
    const base = g.llu ? t("data.status.lluValue", { count: g.llu.n, n: n(g.llu.n, 0), last: when(g.llu.last) }) : t("data.status.lluNone");
    return llu.state?.lastError ? `${base}${t("data.status.lluError", { error: llu.state.lastError })}` : base;
  };
  const statusRow = (key, value) => [h("dt", {}, t(`data.status.${key}`), " ", info(`data.status_${key}`)), h("dd", {}, value)];

  const fileLabel = g => g.historic ? t("data.status.sensorValue", { count: g.historic.n, n: n(g.historic.n, 0), first: when(g.historic.first), last: when(g.historic.last) }) : t("data.status.nothingYet");
  const scanLabel = g => g.scan ? t("data.status.scansValue", { count: g.scan.n, n: n(g.scan.n, 0) }) : "–";
  const liveText = h("span", {}, lluText(llu, g));
  const fileText = h("span", {}, fileLabel(g));
  const scanText = h("span", {}, scanLabel(g));
  const linkHost = h("div", {}, libreCard(llu, g.llu?.last, () => dataView(root)));
  const importName = (r) => r.runs === null ? r.fileName : t("data.imports.automatic", { count: r.runs, n: n(r.runs, 0) });
  const importsCard = imports => h("section", { class: "card" }, heading("h2", "data.imports.title", "data.imports"),
      h("p", { class: "muted small" }, t("data.imports.scope")),
      imports.length ? searchable(h("div", { class: "table-wrap" }, sortableTable({ class: "data" },
        h("thead", {}, h("tr", {}, ["at", "file", "type", "new", "duplicate", "rejected", "status"].map((c, i) =>
          h("th", { class: i >= 3 && i <= 5 ? "n" : "" }, t(`data.imports.col.${c}`), i >= 3 ? [" ", info(`data.imports_${c}`)] : null)))),
        h("tbody", {}, imports.map((r) => dataRow([r.importedAt, importName(r), typeLabel(r.sourceType), r.rowsNew, r.rowsDuplicate, r.rowsRejected, importStatus(r.status)],
          h("td", {}, when(r.importedAt)), h("td", {}, importName(r)), h("td", {}, typeLabel(r.sourceType)),
          h("td", { class: "n" }, n(r.rowsNew, 0)), h("td", { class: "n" }, n(r.rowsDuplicate, 0)), h("td", { class: "n" }, n(r.rowsRejected, 0)), h("td", {}, importStatus(r.status))))))), 2)
        : h("p", { class: "muted" }, t("data.imports.none")));
  let importSection = importsCard(imports);
  onLive(linkHost, async () => {
    const [stats, connection, jobs] = await Promise.all([get("/api/v1/status"), get("/api/connectors"), get("/api/imports")]);
    if (!linkHost.isConnected || !stats.glucose || !connection.librelinkup || !Array.isArray(jobs)) return;
    const series = Object.fromEntries(stats.glucose.map(row => [row.series, row]));
    const linked = connection.librelinkup;
    liveText.textContent = lluText(linked, series);
    fileText.textContent = fileLabel(series);
    scanText.textContent = scanLabel(series);
    if (!linkHost.querySelector("form:not([hidden]),button:disabled") && !linkHost.contains(document.activeElement)) {
      linkHost.replaceChildren();
      const card = libreCard(linked, series.llu?.last, () => dataView(root));
      if (card) linkHost.append(card);
    }
    if (!importSection.contains(document.activeElement)) {
      const replacement = importsCard(jobs);
      copyViewState(importSection, replacement);
      importSection.replaceWith(replacement);
      importSection = replacement;
    }
  });

  root.replaceChildren(
    pageHead(t("data.kicker"), t("data.title"), t("data.intro")),
    screenIntro("data"),
    linkHost,
    monitorCard(),
    inbox.host,
    h("div", { class: "grid grid-2" },
      h("section", { class: "card", id: "libre-import" }, heading("h2", "data.upload.title", "data.upload"),
        h("label", { class: "btn upload-btn" }, t("data.upload.choose"), input),
        h("p", { class: "muted small" }, t("data.upload.hint")),
        result),
      h("section", { class: "card" }, heading("h2", "data.status.title", "data.status"),
        h("dl", { class: "prose" },
          statusRow("sensor", fileText),
          statusRow("scans", scanText),
          statusRow("llu", liveText),
          statusRow("suunto", sync === UNKNOWN ? unknown : sync?.lastImportAt
            ? t("data.status.suuntoValue", { last: when(sync.lastImportAt), workouts: n(sync.workouts.total, 0), days: n(sync.dailyWellness.days, 0), sleeps: n(sync.sleep.sessions, 0) })
            : t("data.status.suuntoNone")),
          garmin?.inUse ? statusRow("garmin", t("data.status.garminValue", { last: when(garmin.lastReceivedAt), workouts: n(garmin.workouts, 0), days: n(garmin.days, 0), nights: n(garmin.nights, 0) })) : null,
          statusRow("libreMoments", t("data.status.libreMomentsValue", { n: n(status.libreMoments, 0) })),
          statusRow("logJournal", t("data.status.logJournalValue", { log: n(status.logEntries, 0), journal: n(status.journalEntries, 0) })),
          statusRow("timeZone", status.timeZone)))),
    h("div", { style: "height:16px" }),
    importSection,
    ...(mcpCard ? [h("div", { style: "height:16px" }), mcpCard] : []),
    h("div", { style: "height:16px" }),
    await yourDataCard());
  const release=await get("/api/release").catch(()=>null);
  if(release)root.append(h("details",{class:"gp-extras"},h("summary",{},t("data.release.title")),
    h("p",{}, "GlidePath ",release.version," · ",t("data.release.schema")," ",release.migration," · Node ",release.node),
    h("p",{class:"muted small"},"Git · ",h("code",{class:"release-id"},release.commit||t("data.release.local"))),
    h("p",{class:"muted small"},"CLIP · Xenova/clip-vit-base-patch32 · 583fd111 · ONNX Runtime Web ",release.onnx)));
  if (root.isConnected) void refreshMonitor();
}

/** GP-031: what is stored where, a readable export, and a delete preview that changes nothing. */
async function yourDataCard() {
  let inv;
  try {
    inv = await get("/api/v1/data/inventory");
  } catch (e) {
    return h("section", { class: "card" }, heading("h2", "data.yourData.title", "data.yourData"), notice(t("data.yourData.loadFailed", { error: e.message }), "error"));
  }
  const to = addDays(chosenDate(), 1);
  const fromIn = h("input", { type: "date", value: addDays(to, -1), "aria-label": t("data.yourData.from") });
  const toIn = h("input", { type: "date", value: addDays(to, -1), "aria-label": t("data.yourData.to") });
  const out = h("div", { "aria-live": "polite" });
  const previewOut = h("div", { "aria-live": "polite" });
  let revision = 0;
  const clearPreview = () => { revision++; previewOut.replaceChildren(); };
  const photos = h("input", { type: "checkbox", onchange: clearPreview });
  const settings = h("input", { type: "checkbox", onchange: clearPreview });
  for (const el of [fromIn, toIn]) el.addEventListener("input", () => { clearPreview(); out.replaceChildren(); });
  const download = async (range) => {
    const seq = ++revision;
    const q = range ? `?from=${range.from}&to=${range.to}&photos=${+photos.checked}&settings=${+settings.checked}` : "";
    previewOut.replaceChildren(t("data.preparing"));
    try {
      // Preview and save the very same object, even if a sync runs in between.
      const data = await get(`/api/v1/data/export${q}`);
      if (seq !== revision) return;
      if (range && (range.from !== data.range?.from || range.to !== data.range?.to ||
          (!settings.checked && data.tables.app_setting) || (!photos.checked && data.tables.recipe_details?.some(x => x.photo))))
        throw new Error(t("data.scopeMismatch"));
      const counts = inv.tables.filter(x => data.tables[x.table]?.length);
      const photoCount = data.tables.recipe_details?.filter(x => x.photo).length ?? 0;
      const save = () => {
        if (seq !== revision) return;
        const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }));
        const a = h("a", { href: url, download: `glidepath-export${range ? `-${range.from}-${addDays(range.to, -1)}` : ""}.json` });
        document.body.append(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 10_000);
        clearPreview();
      };
      previewOut.replaceChildren(h("h3", {}, range ? `${range.from} – ${addDays(range.to, -1)}` : t("data.yourData.exportAll")),
        h("p", {}, t("data.scopeCount", { photos: photoCount, settings: data.tables.app_setting?.length ?? 0 })),
        h("ul", {}, counts.map(x => h("li", {}, `${x.label} · ${data.tables[x.table].length}`))),
        h("button", { class: "btn", type: "button", onclick: save }, t("data.saveFile")),
        h("button", { class: "btn secondary", type: "button", onclick: clearPreview }, t("common.cancel")));
      previewOut.scrollIntoView({ block: "nearest" });
    } catch (e) {
      if (seq === revision) previewOut.replaceChildren(notice(t("data.yourData.exportFailed", { error: e.message }), "error"));
    }
  };
  const range = () => ({ from: fromIn.value, to: addDays(toIn.value, 1) });
  // Deleting for good (US-003, GP-031). The user types the period as shown; the server checks the same phrase.
  const deleteBox = (r, p) => {
    if (p.rows.every((x) => !x.rows) && !p.sourceRecords) return null;
    const phrase = h("input", { autocomplete: "off", spellcheck: "false", "aria-label": t("data.delete.confirmLabel"), placeholder: p.confirmPhrase });
    const msg = h("div", {});
    const btn = h("button", { class: "btn danger", type: "button", disabled: true }, t("data.delete.button"));
    phrase.addEventListener("input", () => (btn.disabled = phrase.value.trim() !== p.confirmPhrase));
    btn.addEventListener("click", async () => {
      btn.disabled = true;
      try {
        const d = await send("POST", "/api/v1/data/delete", { from: r.from, to: r.to, confirm: phrase.value.trim() });
        const total = Object.values(d.rows).reduce((a, x) => a + x, 0);
        out.replaceChildren(h("div", { class: "prose" },
          notice(t("data.delete.done", { rows: n(total, 0), source: n(d.sourceRecords, 0), period: p.confirmPhrase }), "ok"),
          d.rawFilesRemoved.length ? h("p", {}, t("data.delete.filesRemoved", { files: d.rawFilesRemoved.join(", ") })) : null,
          d.rawFilesKept.length ? h("div", {}, h("p", {}, t("data.delete.filesKept")), h("ul", {}, d.rawFilesKept.map((k) => h("li", {}, `${k.fileName}: ${k.reason}`)))) : null,
          h("p", { class: "small" }, t("data.delete.backups"))));
      } catch (e) {
        msg.replaceChildren(notice(t("data.delete.failed", { error: e.message }), "error"));
        btn.disabled = false;
      }
    });
    return h("div", { class: "card", style: "margin-top:16px;border-color:var(--r-low)" },
      heading("h3", "data.delete.title", "data.delete"),
      h("p", {}, t("data.delete.warning")),
      h("p", {}, t("data.delete.typeBefore"), h("b", {}, p.confirmPhrase), t("data.delete.typeAfter")),
      h("div", { class: "toolbar" }, field(t("data.delete.confirmLabel"), phrase), btn), msg);
  };
  const preview = async () => {
    try {
      const r = range();
      const p = await get(`/api/v1/data/delete-preview?from=${r.from}&to=${r.to}`);
      out.replaceChildren(h("div", { class: "prose" },
        notice(t("data.preview.onlyOverview"), "ok"),
        h("h3", {}, t("data.preview.database")),
        h("ul", {}, p.rows.filter((x) => x.rows).map((x) => h("li", {}, `${x.label}: ${n(x.rows, 0)}`)),
          h("li", {}, t("data.preview.sourceRecords", { n: n(p.sourceRecords, 0) }))),
        p.rows.every((x) => !x.rows) ? h("p", { class: "muted" }, t("data.preview.noTimeData")) : null,
        h("h3", {}, t("data.preview.files")),
        p.importJobs.length ? h("ul", {}, p.importJobs.map((j) => h("li", {},
          t("data.preview.file", { name: j.fileName, type: typeLabel(j.sourceType), date: day(j.importedAt) }),
          j.alsoOutsideRange ? t("data.preview.otherDays") : "")))
          : h("p", { class: "muted" }, t("data.preview.none")),
        h("h3", {}, t("data.preview.notTouched")), h("ul", {}, p.notTouched.map((x) => h("li", {}, x))),
        h("h3", {}, t("data.preview.outside")), h("ul", {}, p.outsideCopies.map((x) => h("li", {}, x))),
        h("p", { class: "small" }, p.reimportPolicy),
        deleteBox(r, p)));
    } catch (e) {
      out.replaceChildren(notice(t("data.preview.failed", { error: e.message }), "error"));
    }
  };
  const th = (key, cls) => h("th", cls ? { class: cls } : {}, t(`data.yourData.col.${key}`));
  return h("section", { class: "card" }, heading("h2", "data.yourData.title", "data.yourData"),
    h("p", { class: "muted small" }, t("data.yourData.intro")),
    searchable(h("div", { class: "table-wrap" }, sortableTable({ class: "data" },
      h("thead", {}, h("tr", {}, th("category"), th("data"), th("rows", "n"), th("period"))),
      h("tbody", {}, inv.tables.map((x) => dataRow([categoryLabel(x.category), x.label, x.rows, x.firstUtc], h("td", {}, categoryLabel(x.category)),
        h("td", {}, x.label, x.inExport ? null : h("span", { class: "muted small" }, ` ${t("data.yourData.notInExport")}`)),
        h("td", { class: "n" }, n(x.rows, 0)), h("td", {}, x.firstUtc ? `${day(x.firstUtc)} – ${day(x.lastUtc)}` : "")))))), 0),
    h("p", { class: "small" }, t("data.yourData.rawFiles", { count: inv.rawFiles.count, n: n(inv.rawFiles.count, 0), mb: n(inv.rawFiles.bytes / 1_048_576, 1) })),
    inv.deletedPeriods?.length ? h("p", { class: "small" }, t("data.yourData.deletedPeriods", {
      periods: inv.deletedPeriods.map((d) => t("data.yourData.period", { from: d.from, to: addDays(d.to, -1) })).join(", "),
    })) : null,
    h("div", { class: "toolbar" }, h("button", { class: "btn", type: "button", onclick: () => download(null) }, t("data.yourData.exportAll")), info("data.export")),
    heading("h3", "data.yourData.previewTitle", "data.delete"),
    h("div", { class: "toolbar" }, field(t("data.yourData.from"), fromIn), field(t("data.yourData.to"), toIn),
      h("button", { class: "btn secondary", type: "button", onclick: () => {
        if (fromIn.value && toIn.value && fromIn.value <= toIn.value) download(range());
        else { clearPreview(); previewOut.replaceChildren(notice(t("data.scopeMismatch"), "error")); }
      } }, t("data.preview.export"))),
    h("p", { class: "muted small" }, t("data.scopeHelp")),
    h("div", { class: "toolbar" }, h("label", {}, photos, " ", t("data.withPhotos")), h("label", {}, settings, " ", t("data.withSettings"))),
    previewOut,
    h("div", { class: "toolbar" },
      h("button", { class: "btn secondary", type: "button", onclick: preview }, t("data.yourData.previewButton"))),
    out);
}
