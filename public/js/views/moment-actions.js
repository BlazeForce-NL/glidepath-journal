import { h, get, send, t, n, glu, fmtDate, fmtMinute, notice } from "../lib.js";
import { ref, invalidateRef } from "../ref.js";
import { panel, icon } from "../panel.js";

const M = (id, args) => t("logbook.manage." + id, args);
const message = error => [404, 409].includes(error?.status) ? M("changed") : M("failed");
const endpoint = target => `/api/v1/${target.store}/${target.id}`;

export function journalMoment(entry) {
  return { editable:{ store:"journal", id:entry.id, version:entry.updatedAt ?? entry.createdAt },
    time:entry.data?.allDay ? t("journal.allDay") : entry.time, description:entry.text || t("journal.kind." + entry.kind) };
}

// A source key is not a write target. Only an explicit personal record supplied
// by the server can expose actions, even on a combined watch + Libre row.
export function momentActions(event, refresh, compact = false) {
  const target = event.editable;
  if (!target || !Number.isSafeInteger(target.id) || !Number.isSafeInteger(target.version)) return null;
  const when = event.time ?? (event.localMinute != null ? fmtMinute(event.localMinute) : "");
  const label = [event.localDate && fmtDate(event.localDate), when, event.description].filter(Boolean).join(" · ");
  const control = action => {
    const title = t("common." + action);
    const visible = !compact && action === "edit";
    return h("button", { type:"button", class:"moment-action " + action,
      "aria-label":[title, label].filter(Boolean).join(" · "), title, "aria-haspopup":"dialog",
      onclick:() => openAction(event, action, refresh) }, icon(action,18), visible ? h("span", {}, title) : null);
  };
  return h("span", { class:"moment-actions no-print", role:"group", "aria-label":M("actions") },
    control("edit"), control("delete"));
}

function banner(...children) {
  let stack = document.querySelector(".moment-notices");
  if (!stack) {
    stack = h("div", { class:"moment-notices no-print" });
    document.body.append(stack);
  }
  const el = h("div", { class:"moment-notice" }, ...children);
  stack.append(el);
  return el;
}

// A fresh quick entry can be corrected immediately, even when it is a
// measurement that does not appear on the glucose chart.
export function savedMoment(text, target, time, refresh) {
  document.querySelector(".moment-notice.saved")?.remove();
  const el = banner(h("span", {role:"status"}, text),
    target ? momentActions({ editable:target, time, description:text }, refresh) : null);
  el.classList.add("saved");
  const dismiss = () => { el.remove(); removeEventListener("hashchange", dismiss); };
  addEventListener("hashchange", dismiss);
  setTimeout(dismiss, target ? 9000 : 3500);
}

async function update(refresh) {
  invalidateRef();
  try { await refresh?.(); }
  catch { savedMoment(M("reload")); }
}

function showUndo(target, undo, label, refresh) {
  const view = document.querySelector("#view .view");
  const line = h("span", {role:"status"}, M("deleted", { time:label }));
  const restore = h("button", { type:"button", onclick: async () => {
    if (restore.disabled) return;
    restore.disabled = true;
    clearTimeout(timer);
    try {
      await send("POST", endpoint(target) + "/restore", { undo });
      el.remove();
      savedMoment(M("restored"));
      if (document.querySelector("#view form.editor")) savedMoment(M("reload"));
      else if (view?.isConnected) await update(refresh);
      else dispatchEvent(new Event("moment-restored"));
    } catch {
      restore.remove();
      line.textContent = M("undoFailed");
      setTimeout(() => el.remove(), 7500);
    }
  } }, M("undo"));
  const dismiss = h("button", { type:"button", class:"notice-dismiss", "aria-label":t("common.close"),
    onclick:() => el.remove() }, icon("close",18));
  const el = banner(line, restore, dismiss);
  const timer = setTimeout(() => el.remove(), 30000);
}

export const editMoment = (event, refresh) => openAction(event, "edit", refresh);
export const confirmRemoval = (event, refresh) => openAction(event, "delete", refresh, true);

async function openAction(event, action, refresh, inline = false) {
  if (!inline && document.querySelector("#view form.editor")) {
    savedMoment(M("draft"));
    return;
  }
  const target = event.editable;
  const journal = target.store === "journal";
  let busy = false, form;
  const sheet = panel(M(action), "gp-log-form moment-panel",
    () => busy || form?.getAttribute("aria-busy") === "true");
  sheet.content.append(h("p", {role:"status"}, t("common.loading")));
  sheet.open();
  try {
    const data = await get(endpoint(target));
    if (!sheet.dialog.open) return;
    const entry = journal ? data.entry : data;
    if (!entry || entry.deletedAt != null || (entry.updatedAt ?? entry.createdAt) !== target.version ||
        (target.workoutLink ?? null) !== (entry.workoutLink ?? null)) {
      sheet.content.replaceChildren(notice(M("changed"),"warn"));
      return;
    }
    const version = { version:target.version, workoutLink:entry.workoutLink ?? null, basalStatus:entry.basalStatus ?? null };
    if (action === "delete") {
      const msg = h("div", {role:"alert"});
      const remove = h("button", { class:"btn danger", type:"button", onclick: async () => {
        if (busy) return;
        busy = true;
        sheet.content.inert = true;
        try {
          const result = await send("POST", endpoint(target) + "/remove", version);
          busy = false;
          sheet.close();
          document.querySelector(".moment-notice.saved")?.remove();
          showUndo(target, result.undo, entry.data?.allDay ? t("journal.allDay") : entry.time, refresh);
          await update(refresh);
        } catch (error) {
          busy = false;
          sheet.content.inert = false;
          msg.replaceChildren(notice(message(error),"error"));
        }
      } }, t("common.delete"));
      const cancel = h("button", { class:"btn secondary", type:"button", onclick:sheet.close }, t("common.cancel"));
      const title = journal ? t("journal.kind." + entry.kind) : entry.mealName || entry.insulinName || entry.exerciseType || entry.moment;
      const facts = journal ? (await import("./journal.js")).describe(entry) : [
        entry.portion != null ? n(entry.portion, entry.portion % 1 ? 2 : 0) + " ×" : null,
        entry.carbsTotal != null ? t(entry.carbsComplete === false ? "logbook.detail.carbsAtLeast" : "logbook.detail.carbs",
          { value:n(entry.carbsTotal,1) }) + (event.carbsQuality === "estimated" ? " " + t("library.recipe.estimateMark") : "") : null,
        entry.insulinUnits != null ? [entry.insulinName, n(entry.insulinUnits,1),t("common.unit.insulin")].filter(Boolean).join(" ") : null,
        entry.exerciseMin != null ? n(entry.exerciseMin,0) + " " + t("common.unit.minutes") : null,
        entry.glucose != null ? t("logbook.detail.fingerPrick",{value:glu(entry.glucose)}) : null,
      ].filter(Boolean).join(" · ");
      if (!sheet.dialog.open) return;
      const description = entry.note || entry.text || (!facts && !title ? event.description : "");
      sheet.content.replaceChildren(h("div", {class:"moment-preview"},
        h("strong", {}, [fmtDate(entry.date),entry.data?.allDay ? t("journal.allDay") : entry.time,title].filter(Boolean).join(" · ")),
        facts ? h("p", {}, facts) : null,
        description && description !== title ? h("p", {}, description) : null),
        entry.basalStatus ? notice(M("basal"),"warn") : h("p", {}, M(journal ? "journal" :
          entry.libreRecordId || entry.workoutLink ? "linked" : entry.mealName ? "meal" : "own")),
        h("p", {class:"muted small"}, M("undoTime")), msg,
        h("div", {class:"actions"}, cancel, remove));
      cancel.focus({ preventScroll:true });
      return;
    }
    const onSaved = () => {
      sheet.close();
      savedMoment(M("saved"));
      void update(refresh);
    };
    if (journal) {
      const { journalEditor } = await import("./journal.js");
      form = journalEditor({ kind:entry.kind, entry, date:entry.date, onSaved, onCancel:sheet.close });
    } else {
      const [{ logEditor }, r, s] = await Promise.all([import("./logbook.js"), ref(true), get("/api/v1/settings")]);
      if (!sheet.dialog.open) return;
      form = logEditor({ date:entry.date, row:{...event, workoutLink:entry.workoutLink}, entry, r, s,
        compact:true, onSaved, onCancel:sheet.close });
    }
    if (!sheet.dialog.open) return;
    sheet.content.replaceChildren(form);
    const heading = form.querySelector(":scope > h3");
    if (heading) { sheet.heading.textContent = heading.textContent; heading.remove(); }
    form.addEventListener("submit", () => {
      const fail = form.querySelector(".notice.error");
      if (fail) fail.scrollIntoView({block:"nearest"});
    });
  } catch (error) {
    if (sheet.dialog.open) sheet.content.replaceChildren(notice(message(error),"error"));
  }
}
