import { personalInsights } from "../personal.ts";
import { addDays, daysBetween, localStartUtc } from "../time.ts";
import { type Query, iso, interval } from "./model.ts";

function factors(q: Query) {
  return personalInsights(q, addDays(q.to, -1), daysBetween(q.from, q.to) - 1, q.now, "factors").factors!;
}
type Factors = ReturnType<typeof factors>;
type Stage = Factors["rows"][number]["before"];
function stage(s: Stage | null) {
  return s && { start: iso(s.a), end: iso(s.b), samples: s.n, mean: s.mean, coverage: s.coverage, pending: s.pending };
}
export function factorComparisons(q: Query, f = factors(q)) {
  return [...f.groups, ...f.combined].map((g) => {
    const cases = f.days.filter((d) => g.codes.every((c) => d.codes.includes(c)));
    const dates = cases.map((d) => [localStartUtc(d.date, q.tz), localStartUtc(addDays(d.date, 1), q.tz)] as const);
    const confounders = [...new Set(cases.flatMap((d) => d.codes))].filter((c) => !g.codes.includes(c));
    const refs = f.rows
      .filter((r) => g.codes.includes(r.code) && dates.some(([a, b]) => r.start < b && (r.end ?? r.start + 1) > a))
      .map((r) => r.key);
    const glucose = g.scores.find((s) => s.key === "mean")!;
    return {
      analysis: "factor",
      insightId: "factor/" + JSON.stringify(g.codes),
      period: interval(q),
      codes: g.codes,
      labels: g.codes.map((c) => f.labels[c] ?? c),
      observation: "Matched calendar days with and without a recorded factor",
      eligible: g.days,
      usable: g.usable,
      n: g.n,
      episodes: g.runs,
      unmatched: g.days - g.n,
      baseline: glucose.reference,
      value: glucose.with,
      comparisons: g.scores,
      pairs: g.pairs.map(([date, reference]) => ({ date: date!, reference: reference! })),
      exceptions: cases
        .filter((d) => !g.pairs.some((p) => p[0] === d.date))
        .map((d) => ({ date: d.date, reason: d.complete ? "no_control" : "incomplete" })),
      coverage: cases.map((d) => ({ date: d.date, share: d.coverage })),
      references: refs.slice(0, 40),
      referencesTruncated: refs.length > 40 || f.total > f.rows.length,
      confounders,
      confidence: g.confidence,
      justification:
        "Matched pairs / distinct episodes. Few below 3 pairs or 2 episodes, limited below 7 pairs or 4 episodes. Each control used once per comparison.",
      limitations: [
        "No registration is not proof of absence. Co-occurring factors may differ. Wearable estimates are approximate.",
        "Comparator within 28 days, same weekend status and where applicable movement and work location.",
        ...(g.basalChanged
          ? [`${g.basalChanged} of ${g.n} pairs have a different recorded long-acting insulin on the two days. That alone can explain the difference.`]
          : []),
      ],
      causalityEstablished: false,
    };
  });
}
export function factorAnalysis(q: Query) {
  const f = factors(q);
  return [
    ...factorComparisons(q, f),
    ...f.rows.map((r) => ({
      analysis: "factor_event",
      ref: r.key,
      code: r.code,
      label: r.label || null,
      date: r.date,
      at: iso(r.start),
      end: r.ongoing ? null : iso(r.end),
      allDay: r.allDay,
      ongoing: r.ongoing,
      source: r.source,
      before: stage(r.before),
      during: stage(r.during),
      after: stage(r.after),
      nearest: r.point ? { at: iso(r.point.t), mmolL: r.point.v } : null,
      cooccurring: r.other,
      eventsInPeriod: f.total,
      detailLimited: f.total > f.rows.length,
      causalityEstablished: false,
    })),
  ];
}

// Use paired observations, never a generated probability or a treatment conclusion.
export function explanations(q: Query) {
  const f = factors(q),
    days = new Map(f.days.map((d) => [d.date, d]));
  return factorComparisons(q, f).map((c) => {
    const pairs = c.pairs.map((p) => ({ day: days.get(p.date)!, control: days.get(p.reference)! }));
    const other = new Set(pairs.flatMap((p) => p.control.codes));
    const competing = [...new Set([...c.confounders, ...other])]
      .map((code) => ({
        code,
        withFactor: pairs.filter((p) => p.day.codes.includes(code)).length,
        comparison: pairs.filter((p) => p.control.codes.includes(code)).length,
      }))
      .filter((r) => r.withFactor !== r.comparison);
    return {
      ...c,
      analysis: "explanation",
      findings: c.comparisons.map((s) => {
        const usable = c.confidence !== "few" && s.n >= 3;
        const contrary = pairs.filter((p) => {
          const x = p.day[s.key],
            y = p.control[s.key];
          return x != null && y != null && s.difference != null && (x - y) * s.difference < 0;
        });
        return {
          metric: s.key,
          n: s.n,
          baseline: s.reference,
          observed: s.with,
          observedDifference: usable ? s.difference : null,
          assessment: !usable ? "insufficient" : s.difference === 0 ? "no_difference" : "observed_association",
          oppositeDates: contrary.map((x) => x.day.date),
        };
      }),
      possibleExplanations: competing,
      interpretation:
        "Other recorded factors with unequal frequencies across these paired days. Investigate these alongside the selected factor. No causal inference.",
    };
  });
}
