// A named selection is a journal note. Keep the actual UTC endpoints, never
// a screenshot, an interpolated glucose or a local clock string.
import { clockOffset, field, fmtStamp, h, notice, send, t } from "../lib.js";
import { panel } from "../panel.js";
import { clockAt } from "./insights.js";
import { savedMoment } from "./moment-actions.js";

const M = 60_000;
const L = (key, params) => t("insights.selection." + key, params);

export function duration(ms) {
  const minutes = Math.round(ms / M);
  if (!minutes) return L("lessThanMinute");
  return [minutes >= 60 && Math.floor(minutes / 60) + " " + L("h"), minutes % 60 && (minutes % 60) + " min"]
    .filter(Boolean)
    .join(" ");
}

export function intervalCaption(start, end, zone) {
  const same = fmtStamp(start, "date", zone) === fmtStamp(end, "date", zone);
  const first = fmtStamp(start, "weekday", zone);
  const last = same ? clockAt(end, zone) : fmtStamp(end, "weekday", zone);
  const a = clockOffset(start, zone), b = clockOffset(end, zone);
  const span = a === b ? first + " – " + last : `${first} ${a} – ${last} ${b}`;
  return span + " · " + duration(end - start);
}

export function nameInterval(start, end, zone, onSaved, suggestedName = "", match = null) {
  // Capture the bounds now. Live chart refreshes cannot replace the form or
  // move a partially entered note to a different time.
  const sheet = panel(L("name"), "gp-log-form moment-panel", () => form.hasAttribute("aria-busy"));
  const form = intervalForm({ start, end, zone, suggestedName, match, onCancel:sheet.close, onSaved: result => {
    sheet.close();
    savedMoment(L("saved"));
    onSaved(result.id);
  } });
  sheet.content.append(form);
  sheet.open(form.querySelector("input"));
}

export function intervalForm({ entry, start, end, zone, onSaved, onCancel, suggestedName = "", match = null }) {
  const name = h("input", { type:"text", maxlength:80, required:true, autocomplete:"off", placeholder:L("example"),
    value:entry?.text ?? suggestedName, "aria-label":L("label") });
  const idea = h("div", {class:"ti-form-idea"});
  // The dialog may open before the graph finishes matching. Never replace
  // typed text or copy the previous note when a candidate arrives later.
  if (!entry && !suggestedName && match) {
    name.addEventListener("input", () => { idea.hidden = true; }, {once:true});
    match.then(result => {
      const label = result?.suggestion?.label;
      if (!label || !idea.isConnected || idea.hidden || name.value) return;
      idea.append(h("button", {type:"button",class:"btn secondary small",onclick:()=>{
        name.value = label;
        idea.hidden = true;
        name.focus();
      }}, L("reuse",{label})));
    });
  }
  const note = h("textarea", { maxlength:500, rows:3, "aria-label":L("note") }, entry?.data.intervalNote ?? "");
  const error = h("div", {role:"alert"});
  const caption = h("strong", { class:"ti-caption", role:"status" });
  const adjust = (key, direction) => h("button", {type:"button", class:"btn secondary small",
    "aria-label":L(key)+" · "+L(direction === 1 ? "later":"earlier"), onclick:() => {
      if (key === "start") start += direction * M;
      else end += direction * M;
      render();
    }}, direction === 1 ? "+" : "−");
  const earlier = adjust("start",-1), later = adjust("start",1), shorter = adjust("end",-1), longer = adjust("end",1);
  function render() {
    caption.textContent = intervalCaption(start, end, zone);
    later.disabled = shorter.disabled = end - start <= M;
    earlier.disabled = start - M < Date.UTC(2000,0,1) || end - start + M > 48 * 60 * M;
    longer.disabled = end + M > Date.now() || end - start + M > 48 * 60 * M;
  }
  render();
  async function submit(event) {
    event.preventDefault();
    if (form.inert) return;
    if (!name.value.trim()) {
      error.replaceChildren(notice(L("required"),"error"));
      name.focus();
      return;
    }
    const body = { kind:"note", startUtc:start, endUtc:end, text:name.value.trim(), intervalNote:note.value.trim() };
    form.setAttribute("aria-busy","true");
    form.inert = true;
    let result;
    try {
      result = entry
        ? await send("PUT", "/api/v1/journal/" + entry.id, { ...body, version:entry.updatedAt ?? entry.createdAt })
        : await send("POST", "/api/v1/journal", body);
    } catch (err) {
      const message = err.status === 409 ? t("logbook.manage.changed") : err.status === 400 ? L("invalid") : t("logbook.manage.failed");
      error.replaceChildren(notice(message, "error"));
      return;
    } finally {
      form.inert = false;
      form.removeAttribute("aria-busy");
    }
    onSaved(result);
  }
  const form = h("form", { class:"editor ti-editor", onsubmit:submit },
    entry ? h("h3", {}, L("edit")) : null,
    caption,
    entry ? h("details", { class:"moment-extra" }, h("summary", {}, L("adjust")),
      h("div", { class:"ti-edges" },
        h("div", { class:"ti-bound" }, earlier, L("start"), later),
        h("div", { class:"ti-bound" }, shorter, L("end"), longer))) : null,
    field(L("label"), name), idea, field(L("note"), note),
    h("p", { class:"small muted" }, L("explain")), error,
    h("div", { class:"actions" },
      h("button", { type:"submit", class:"btn" }, t("common.save")),
      h("button", { type:"button", class:"btn secondary", onclick:onCancel }, t("common.cancel"))));
  return form;
}
