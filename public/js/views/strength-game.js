// Play elements for strength: week streak, monthly challenge, badges and lifted kilos (docs/strength.md).
// The server derives everything from the log; this file only shows it and stores the owner's choices.
import { h, n, fmtDate, field } from "../lib.js";
import { icon } from "../panel.js";
import { S, act, post, sheetForm } from "./strength-parts.js";

const badgeName = b => S("game.badge." + b.key, { count: b.level, level: n(b.level, 0) });
const choose = async body => post({ action: "game", ...body });

/** "About as heavy as 2 washing machines." Empty when nothing was lifted that compares well. */
export const likeText = c => c ? S("game.like", { thing: S("game.thing." + c.key, { count: c.count }) }) : "";

function settings(g, reload) {
  const goal = h("select", {}, [1, 2, 3, 4, 5].map(x => h("option", { value: x, selected: x === g.goal }, S("game.goalDays", { count: x }))));
  const challenge = h("select", {}, h("option", { value: "" }, S("game.noChallenge")), g.challenges.map(k => h("option", { value: k, selected: g.challenge?.key === k }, S("game.challenge." + k))));
  const sheet = sheetForm(S("game.settings"), [field(S("game.goal"), goal), h("p", { class: "small muted" }, S("game.goalNote")), field(S("game.month"), challenge)], async () => {
    await choose({ goal: Number(goal.value), challenge: challenge.value || null });
    reload();
  }, S("game.save"), [act(S("game.hide"), async () => { await choose({ off: true }); sheet.close(); reload(); }, "btn ghost small")]);
}

export function gameCard(d, reload) {
  const g = d.game;
  if (!g) return null;
  const w = g.week, prev = g.weeks.at(-2), left = Math.max(0, w.goal - w.days);
  const say = w.state === "met" ? S("game.weekMet") : w.state === "off" ? S("game.weekOff") : S("game.weekLeft", { count: left });
  return h("section", { class: "card st-game" }, h("div", { class: "st-rate" }, h("h2", {}, S("game.title")), act(S("game.change"), async () => settings(g, reload), "btn ghost small")),
    h("div", { class: "st-streak" }, h("p", { class: "life-big" }, g.streak, h("small", {}, S("game.streak", { count: g.streak }))), g.best > g.streak ? h("p", { class: "muted small" }, S("game.best", { count: g.best })) : null),
    h("ol", { class: "st-dots" }, g.weeks.map(x => { const label = `${S("game.weekOf", { date: fmtDate(x.from, false) })}: ${S("game.state." + x.state, { days: x.days, goal: x.goal })}`; return h("li", { class: "st-w-" + x.state, title: label }, h("span", { "aria-hidden": "true" }, x.state === "met" ? "✓" : x.state === "off" ? "Ⅱ" : `${x.days}/${x.goal}`), h("span", { class: "visually-hidden" }, label)); })),
    h("p", {}, say),
    g.challenge ? h("div", { class: "st-goalbar" }, h("p", {}, h("strong", {}, S("game.challenge." + g.challenge.key)), h("span", {}, g.challenge.done >= g.challenge.target ? S("game.won") : `${g.challenge.done}/${g.challenge.target}`)), h("progress", { max: g.challenge.target, value: g.challenge.done, "aria-label": S("game.month") })) : null,
    h("div", { class: "st-row" }, g.challenge ? null : act(S("game.pickChallenge"), async () => settings(g, reload), "btn secondary small"),
      w.state !== "met" ? act(S(g.paused ? "game.resume" : "game.pause"), async () => { await choose({ pause: { week: w.from, on: !g.paused } }); reload(); }, "btn ghost small") : null,
      prev?.state === "missed" ? act(S("game.pauseLast"), async () => { await choose({ pause: { week: prev.from, on: true } }); reload(); }, "btn ghost small") : null));
}

/** All badges, newest first, and what is close. */
export function badgesCard(d, reload) {
  const g = d.game;
  if (!g) return h("section", { class: "card" }, h("h2", {}, S("game.title")), h("p", { class: "muted" }, S("game.hidden")), act(S("game.show"), async () => { await choose({ off: false }); reload(); }, "btn secondary small"));
  const next = g.next.filter(b => b.value > 0 || ["home", "core", "pullup"].includes(b.key)).slice(0, 4);
  return h("section", { class: "card" }, h("h2", {}, S("game.badges")),
    g.badges.length ? h("ul", { class: "st-badges" }, [...g.badges].reverse().map(b => h("li", {}, icon("medal", 26), h("strong", {}, badgeName(b)), h("small", { class: "muted" }, fmtDate(b.date))))) : h("p", { class: "muted" }, S("game.noBadges")),
    next.length ? [h("h3", {}, S("game.next")), next.map(b => h("div", { class: "st-goalbar" }, h("p", {}, h("strong", {}, badgeName(b)), h("span", {}, `${n(b.value, 0)}/${n(b.level, 0)}`)), h("progress", { max: b.level, value: b.value, "aria-label": badgeName(b) })))] : null);
}

/** What this training earned, for the screen right after it. */
export function earned(s, game) {
  if (!game) return null;
  const mine = game.badges.filter(b => b.session === s.id), today = game.week.state === "met";
  return h("div", { class: "st-earned" }, mine.length ? h("ul", { class: "st-records" }, mine.map(b => h("li", {}, icon("medal", 22), h("strong", {}, S("game.newBadge", { name: badgeName(b) })), h("span", {})))) : null,
    h("p", {}, today ? S("game.streakNow", { count: game.streak }) : game.week.state === "off" ? S("game.weekOff") : S("game.weekLeft", { count: Math.max(0, game.week.goal - game.week.days) })));
}
/** Short confetti for a record or a badge. Decoration only; CSS leaves it out with reduced motion. */
export const confetti = () => h("div", { class: "st-confetti", "aria-hidden": "true" }, Array.from({ length: 24 }, (_, i) => h("i", { style: `left:${(i * 37) % 100}%;animation-delay:${(i % 8) * 90}ms;animation-duration:${1800 + (i % 5) * 260}ms` })));
