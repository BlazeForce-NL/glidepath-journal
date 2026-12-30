// "Hoe voel je je?" at the top of the start screen. Shown when the user has not logged a feeling today;
// one tap on a score saves it as a journal entry (kind wellbeing). After that it shrinks to one line.
// It is a prompt inside the app the user opened themselves: no notification, no pop-up, and "Niet nu" hides
// it for the rest of the day on this device.
import { h, get, send, notice, todayLocal, nowHHMM, addDays, ago } from "../lib.js";
import { t } from "../i18n.js";
import { openQuickLog } from "./quicklog.js";
import { momentActions, journalMoment } from "./moment-actions.js";

const SKIP_KEY = "glidepath.feelingSkip";

/** The latest wellbeing entry of today, or null. Errors count as "unknown": then nothing is shown. */
async function latestToday(date) {
  const res = await get(`/api/v1/journal?from=${date}&to=${addDays(date, 1)}&kind=wellbeing`);
  const list = (res.entries ?? []).filter((e) => !e.deletedAt);
  return list.sort((a, b) => b.occurredUtc - a.occurredUtc)[0] ?? null;
}

/**
 * @param onSaved re-render the screen after a save
 * @param compact when true and a feeling is logged today, show the one-line summary; else nothing
 */
export async function feelingCard(onSaved, { compact = true } = {}) {
  const date = todayLocal();
  let last;
  try { last = await latestToday(date); } catch { return null; }
  if (last) {
    if (!compact) return null;
    const d = last.data ?? {};
    return h("p", { class: "feeling-line small" },
      t("today.feeling.logged", { score: d.score ?? "–", ago: ago(last.occurredUtc) }),
      d.energy ? ` · ${t("today.feeling.energy", { energy: d.energy })}` : "",
      " ", h("button", { type: "button", class: "btn ghost small", onclick: () => openQuickLog(onSaved, "feeling") }, t("today.feeling.again")),
      momentActions(journalMoment(last), onSaved, true));
  }
  if (localStorage.getItem(SKIP_KEY) === date) return null;

  const msg = h("div", { role: "status" });
  const card = h("section", { class: "card feeling", "aria-labelledby": "feeling-title" });
  const pick = async (score) => {
    for (const b of scale.querySelectorAll("button")) b.disabled = true;
    try {
      await send("POST", "/api/v1/journal", { date, time: nowHHMM(), kind: "wellbeing", score });
      onSaved?.();
    } catch (err) {
      msg.replaceChildren(notice(err.message, "error"));
      for (const b of scale.querySelectorAll("button")) b.disabled = false;
    }
  };
  const scale = h("div", { class: "chips scale", role: "group", "aria-label": t("today.feeling.title") },
    [1, 2, 3, 4, 5].map((v) => h("button", { type: "button", class: "chip", onclick: () => pick(v), "aria-label": t("today.feeling.scoreAria", { score: v }) }, String(v))));
  card.append(
    h("h2", { id: "feeling-title" }, t("today.feeling.title")),
    h("p", { class: "small muted" }, t("today.feeling.lead")),
    scale,
    msg,
    h("div", { class: "toolbar" },
      h("button", { type: "button", class: "btn ghost small", onclick: () => openQuickLog(onSaved, "feeling") }, t("today.feeling.more")),
      h("button", { type: "button", class: "btn ghost small", onclick: () => { localStorage.setItem(SKIP_KEY, date); card.remove(); } }, t("today.feeling.skip"))));
  return card;
}
