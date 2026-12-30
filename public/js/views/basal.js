// Fixed long-acting insulin on the Today screen (docs/basal-schedule.md). Glidepath logs the set dose after
// the scheduled time; until the user answers it waits in the card "Klopt dit?" (proposal-inbox.js), so a missed
// injection stays visible. One tap: taken, change (opens the logbook editor) or not taken. Before the time: "Taken now".
// It only records what the user set in Settings; it never suggests a dose.
import { h, get, send, notice, n, fmtDate, todayLocal } from "../lib.js";
import { t } from "../i18n.js";
import { eveningClock } from "../evening.js";

const B = (key, params) => t("today.basal." + key, params);

// A mounted Today view crosses both boundaries even when the sensor is idle.
// Never change the schedule, log or pending markers as a side effect of hiding.
export function eveningPrompt(inbox, timeZone) {
  // Only today's outcome or a failed read; what needs an answer goes to the inbox.
  const host = h("div", { class: "basal-slot" });
  const visible = eveningClock(timeZone);
  let minute = null, version = 0;
  const show = ({ items = [], line = null } = {}) => {
    inbox.set("basal", items);
    host.replaceChildren(...(line ? [line] : []));
  };
  async function refresh(force = false) {
    if (!host.isConnected) return;
    const time = Date.now();
    if (!visible(time)) {
      version++;
      minute = null;
      return show();
    }
    const slot = Math.floor(time / 60_000);
    if (!force && (document.hidden || minute === slot)) return;
    minute = slot;
    const request = ++version;
    let next;
    try { next = basalItems(await get("/api/v1/basal"), () => refresh(true)); } catch {
      next = { line: notice(h("div", { class: "toolbar" }, B("unavailable"),
        h("button", { type: "button", class: "btn secondary small", onclick: () => refresh(true) }, B("refresh"))), "warn") };
    }
    if (request !== version || !host.isConnected || !visible(Date.now())) return;
    show(next);
  }
  function tick() {
    if (!host.isConnected) return;
    void refresh();
    setTimeout(tick, 60_000 - (Date.now() % 60_000));
  }
  return { host, start: tick, refresh };
}

function basalItems({ schedule: s, days, insulinName, today = todayLocal() }, reload) {
  if (!s?.enabled || !days?.length) return {};
  const dose = (d) => {
    const u = d.entry?.units ?? s.units;
    return B("dose", { units: n(u, u % 1 ? (Number.isInteger(u * 10) ? 1 : 2) : 0), name: d.entry?.insulinName ?? insulinName ?? "" }).trim();
  };
  const item = (d, facts, more) => ({ key: `basal:${d.date}:${d.status}:${d.entry?.id ?? ""}`, data: [d, s, insulinName], title: dose(d), facts: [B("title"), ...facts],
    urgent: true, help: "today.basal", reload, failed: (err) => B(err.status === 409 ? "stale" : "uncertain"), ...more });
  const answer = (d, body) => send("POST", `/api/v1/basal/${d.date}`, body);
  const items = days.filter((d) => d.status === "auto").map((d) => item(d, [`${d.date === today ? B("today") : fmtDate(d.date)} ${d.entry.time}`, B("auto")], {
    accept: B("confirm"), reject: B("skip"),
    edit: h("a", { class: "small inbox-edit", href: `#/logboek?date=${d.date}&edit=${d.entry.id}` }, B("change")),
    decide: (yes) => answer(d, { action: yes ? "confirm" : "skip", entryId: d.entry.id }),
    saved: (yes) => ({ text: B(yes ? "savedTaken" : "savedSkipped", { dose: dose(d) }) }) }));
  // Not due yet, so nothing waits; giving it early is one tap.
  const planned = days.find((d) => d.status === "planned");
  if (planned) items.push(item(planned, [B("planned", { time: s.time })], { accept: B("takenNow"), canReject: false, waiting: false,
    decide: () => answer(planned, { action: "taken", expectedType: s.insulinTypeId, expectedTime: s.time, expectedUnits: s.units, expectedSince: s.sinceUtc }),
    saved: () => ({ text: B("savedTaken", { dose: dose(planned) }) }) }));
  const done = days.find((d) => d.date === today && d.status !== "auto" && d.status !== "planned");
  return { items, line: done ? h("p", { class: "small muted basal-done" }, B(`status.${done.status}`, { dose: dose(done) })) : null };
}
