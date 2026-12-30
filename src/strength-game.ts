import { addDays } from "./analytics/time.ts";

/**
 * Play elements for strength training (docs/strength.md): a weekly streak, badges, a monthly challenge and the
 * lifted kilos as something familiar. Everything follows from the log on every read, so a corrected or removed
 * training corrects this too. Only the owner's choices are stored. Never rewarded: glucose, training on a
 * painful exercise, or training every day.
 */
export const DEFAULT_GOAL = 2;
/** More training days than this never count for more. */
export const MAX_GOAL = 5;
export const CHALLENGES = { core4: ["core", 4], core6: ["core", 6], home4: ["home", 4], home8: ["home", 8], days6: ["days", 6], days10: ["days", 10], new3: ["new", 3], new5: ["new", 5] } as const;
export type ChallengeKey = keyof typeof CHALLENGES;

export interface GameChoices { off: boolean; goals: [week: string, goal: number][]; pauses: string[]; challenges: Record<string, ChallengeKey> }
export const NO_CHOICES: GameChoices = { off: false, goals: [], pauses: [], challenges: {} };
/** One finished training, oldest first, without the sets of exercises that were marked as painful. */
export interface GameSession { id: number; date: string; kg: number; exercises: string[]; core: boolean; home: boolean; pullUp: boolean }

/** Rounded, well-known weights. The app always says "about". */
const THINGS: [key: string, kg: number][] = [["cat", 5], ["bike", 15], ["washer", 70], ["motor", 200], ["horse", 500], ["car", 1000], ["hippo", 1500], ["rhino", 2300], ["elephant", 5000], ["trex", 8000], ["bus", 12000], ["plane", 41000], ["whale", 130000]];
/** The heaviest thing that fits a small whole number of times. */
export function compare(kg: number): { key: string; count: number } | null {
  const fits = THINGS.map(([key, w]) => { const count = Math.max(1, Math.round(kg / w)); return { key, count, off: Math.abs(kg / (count * w) - 1) }; });
  const small = fits.filter((x) => x.count <= 9), good = small.filter((x) => x.off <= 0.1).at(-1) ?? small.sort((a, b) => a.off - b.off)[0] ?? fits.at(-1)!;
  return good.off > 0.25 ? null : { key: good.key, count: good.count };
}

const monday = (date: string) => addDays(date, -((new Date(date + "T12:00:00Z").getUTCDay() + 6) % 7));
export const weekOf = monday;

export interface Badge { key: string; level: number; date: string; session: number }
const LEVELS: Record<string, number[]> = { sessions: [1, 10, 25, 50, 100, 250], kilos: [10_000, 50_000, 100_000, 250_000, 500_000, 1_000_000], streak: [4, 12, 26, 52], home: [10, 25, 50], core: [10, 25, 50], variety: [10, 25, 50], pullup: [1], rest: [1], challenge: [1, 3, 6, 12] };

export function game(list: GameSession[], choices: GameChoices, illWeeks: Set<string>, today: string) {
  const thisWeek = monday(today), pauses = new Set(choices.pauses), first = list.length ? monday(list[0]!.date) : thisWeek;
  const goalOf = (week: string) => choices.goals.filter(([from]) => from <= week).at(-1)?.[1] ?? DEFAULT_GOAL;
  const badges: Badge[] = [], reached = new Map<string, number>();
  const count = (key: string, value: number, s: GameSession) => {
    const before = reached.get(key) ?? 0;
    if (value <= before) return;
    for (const level of LEVELS[key]!) if (level > before && level <= value) badges.push({ key, level, date: s.date, session: s.id });
    reached.set(key, value);
  };

  // Week by week. A week off or an illness neither breaks the streak nor adds to it.
  const weeks: { from: string; days: number; goal: number; state: "met" | "off" | "missed" | "open" }[] = [];
  let streak = 0, best = 0, wasOff = false;
  const seen = new Set<string>(), months = new Map<string, { core: number; home: number; days: Set<string>; new: number }>();
  let kilos = 0, core = 0, home = 0, trainings = 0, won = 0, i = 0;
  for (let from = first; from <= thisWeek; from = addDays(from, 7)) {
    const goal = goalOf(from), days = new Set<string>(), off = pauses.has(from) || illWeeks.has(from), next = addDays(from, 7);
    let met = false;
    for (; i < list.length && list[i]!.date < next; i++) {
      const s = list[i]!, key = s.date.slice(0, 7), month = months.get(key) ?? { core: 0, home: 0, days: new Set<string>(), new: 0 };
      months.set(key, month);
      const target = CHALLENGES[choices.challenges[key]!], progress = () => (target ? (target[0] === "days" ? month.days.size : month[target[0]]) : 0), had = progress();
      trainings++; kilos += s.kg; days.add(s.date); month.days.add(s.date);
      if (s.core) { core++; month.core++; }
      if (s.home) { home++; month.home++; }
      for (const e of s.exercises) if (!seen.has(e)) { seen.add(e); month.new++; }
      count("sessions", trainings, s); count("kilos", kilos, s); count("home", home, s); count("core", core, s); count("variety", seen.size, s);
      if (s.pullUp) count("pullup", 1, s);
      if (target && had < target[1] && progress() >= target[1]) count("challenge", ++won, s);
      if (!met && days.size >= goal) { met = true; streak++; best = Math.max(best, streak); count("streak", streak, s); if (wasOff) count("rest", 1, s); }
    }
    weeks.push({ from, days: days.size, goal, state: met ? "met" : off ? "off" : from === thisWeek ? "open" : "missed" });
    if (!met && !off && from !== thisWeek) streak = 0;
    wasOff = !met && off;
  }

  const month = today.slice(0, 7), chosen = choices.challenges[month], now = months.get(month), target = chosen ? CHALLENGES[chosen] : null;
  const done = target ? (target[0] === "days" ? now?.days.size ?? 0 : now?.[target[0]] ?? 0) : 0;
  return {
    goal: goalOf(thisWeek), week: weeks.at(-1)!, weeks: weeks.slice(-8), streak, best, totalKg: Math.round(kilos), badges,
    // The next badge of each kind, the nearest first.
    next: Object.entries(LEVELS).flatMap(([key, levels]) => { const value = Math.round(reached.get(key) ?? 0), level = levels.find((x) => x > value); return level === undefined ? [] : [{ key, level, value }]; }).sort((a, b) => b.value / b.level - a.value / a.level),
    challenge: chosen && target ? { key: chosen, done: Math.min(done, target[1]), target: target[1] } : null, challenges: Object.keys(CHALLENGES),
  };
}
