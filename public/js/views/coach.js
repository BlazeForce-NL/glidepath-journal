import { h, t, get, send, n, fmtDate, field, select, pageHead, addDays } from "../lib.js";
import { panel } from "../panel.js";
import { athleteView, editAthlete, athleteShare } from "./athlete.js";
import { locale } from "../i18n.js";

const C = (key, values) => t("coach." + key, values);
const btn = (label, fn, cls = "secondary") => h("button", { type: "button", class: "btn " + cls, onclick: fn }, label);
const hint = (...items) => h("p", { class: "muted small" }, ...items);
const pretty = (x) => (x == null ? "—" : n(x, Number.isInteger(x) ? 0 : 1));
const url = (d) => "#/coach?date=" + d;
const dateLink = (d, ...items) => h("a", { href: url(d) }, ...items);
const scores = ["energy", "motivation", "fatigue", "stress", "soreness"];
const fresh = (entry) => (entry ? { id: entry.id, revision: entry.revision } : {});
const endpoint = "/api/v1/coach";
function editor(title, entry, kind, onSaved, fields) {
  let busy = false;
  const sheet = panel(title, "coach-sheet", () => busy);
  const fieldsBox = h("div", { class: "coach-fields" });
  const collect = fields(fieldsBox);
  const error = h("div", { role: "alert" });
  const submit = h("button", { type: "submit", class: "btn" }, C("save"));
  const remove = entry
    ? btn(
        C("remove"),
        () => {
          if (confirm(C(kind === "goal" ? "confirmGoal" : "confirm")))
            save({
              action: kind === "goal" ? "removeGoal" : kind === "record" ? "removeRecord" : "removeNote",
              ...fresh(entry),
            });
        },
        "danger",
      )
    : null;
  async function save(payload) {
    if (busy) return;
    busy = true;
    submit.disabled = true;
    if (remove) remove.disabled = true;
    try {
      await send("POST", endpoint, payload);
    } catch (e) {
      const key = {
        date: kind === "record" ? "dateMismatch" : "errorDate",
        plan: "planMismatch",
        datesUsed: "datesUsed",
        target: "errorTarget",
        changed: "changed",
        empty: "empty",
        invalid: "invalid",
      }[e.message];
      error.textContent = C(key || "failed");
      return;
    } finally {
      busy = false;
      submit.disabled = false;
      if (remove) remove.disabled = false;
    }
    sheet.close();
    onSaved(payload);
  }
  sheet.content.append(
    h(
      "form",
      {
        onsubmit: (e) => {
          e.preventDefault();
          save({ action: kind, ...fresh(entry), ...collect() });
        },
      },
      fieldsBox,
      h("div", { class: "coach-footer" }, error, h("div", { class: "coach-row" }, remove, submit)),
    ),
  );
  const focus = fieldsBox.querySelector("[data-coach-focus]");
  sheet.open(focus);
  focus?.scrollIntoView({ block: "center" });
}
function textBox(key, v, max = 360, required = false) {
  const flags = { name: key, required, maxlength: max, value: v ?? "", autocomplete: "off" };
  return key === "title" ? h("input", { type: "text", ...flags }) : h("textarea", { rows: 2, ...flags });
}
function goalForm(goal, d, saved) {
  const g = goal ?? {};
  editor(goal ? C("edit") : C("new"), goal, "goal", saved, (box) => {
    const title = textBox("title", g.title, 90, true),
      agreement = textBox("agreement", g.agreement, 360, true);
    const metric = select(
      ["habit", "sessions", "minutes", "distance", "steps", "sleep"].map((k) => [k, C(k)]),
      g.metric ?? "habit",
    );
    const sport = select(
      [
        ["", C("all")],
        ...[...new Set([...d.sports, g.sport].filter(Boolean))].map((s) => [s, d.sportLabels?.[s] ?? s]),
      ],
      g.sport ?? "",
    );
    const sportBox = field(C("sport"), sport);
    const target = h("input", {
      type: "number",
      required: true,
      name: "target",
      inputmode: "decimal",
      value: g.target ?? "",
    });
    const info = hint();
    const example = hint();
    function sync() {
      sportBox.hidden = !["sessions", "minutes", "distance"].includes(metric.value);
      target.max = { habit: 7, sessions: 50, minutes: 10080, distance: 5000, steps: 200000, sleep: 24 }[metric.value];
      target.step = target.min = ["distance", "sleep"].includes(metric.value) ? "0.1" : "1";
      info.textContent = C(metric.value === "habit" ? "manual" : "measured");
      example.textContent = C("goalExamples." + metric.value);
    }
    metric.addEventListener("change", () => {
      target.value = "";
      sync();
    });
    sync();
    const priority = select(
      [1, 2, 3].map((v) => [v, C("priority" + v)]),
      g.priority ?? 2,
    );
    const date = (name, fallback) => h("input", { type: "date", name, value: g[name] ?? fallback, required: true });
    const start = date("start", d.date),
      until = date("until", addDays(d.date, 27)),
      review = date("review", addDays(d.date, 6));
    const why = textBox("why", g.why),
      fallback = textBox("fallback", g.fallback),
      constraints = textBox("constraints", g.constraints);
    const archive = h("input", { type: "checkbox", checked: !!g.archived });
    box.append(
      hint(C("required")),
      field(C("title"), title),
      field(C("metric"), metric),
      example,
      h("div", { class: "coach-pair" }, field(C("target"), target), sportBox),
      info,
      field(C("agreement"), agreement),
      h(
        "div",
        { class: "coach-pair" },
        field(C("start"), start),
        field(C("until"), until),
        field(C("review"), review),
        field(C("priority"), priority),
      ),
      h(
        "details",
        { open: !!(g.why || g.constraints || g.fallback) },
        h("summary", {}, C("guide")),
        hint(C("contextExample")),
        field(C("why"), why),
        field(C("fallback"), fallback),
        field(C("constraints"), constraints),
      ),
      goal ? h("label", {}, archive, " ", C("archived")) : h("span"),
    );
    return () => ({
      title: title.value,
      metric: metric.value,
      target: target.valueAsNumber,
      agreement: agreement.value,
      start: start.value,
      until: until.value,
      review: review.value,
      sport: sportBox.hidden ? null : sport.value,
      priority: Number(priority.value),
      why: why.value,
      fallback: fallback.value,
      constraints: constraints.value,
      archived: archive.checked,
    });
  });
}
function noteForm(kind, entry, day, saved, context = {}) {
  const e = entry ?? {};
  editor(C(kind === "review" ? "weekly" : kind === "agreement" ? "report" : kind), entry, "note", saved, (box) => {
    const values = { date: day, kind },
      inputs = {};
    const free = (k, label = k, max = 360) => {
      inputs[k] = textBox(k, e[k], max);
      box.append(field(C(label), inputs[k]));
    };
    function rating(k, options) {
      values[k] = e[k] ?? null;
      const row = h("div", {
        class: "coach-scores" + (k === "status" ? " agreement" : ""),
        role: "group",
        "aria-label": C(k),
      });
      const refresh = () => buttons.forEach((b, i) => b.setAttribute("aria-pressed", String(values[k] === options[i])));
      const buttons = options.map((value) =>
        btn(typeof value === "number" ? value : C(value), () => {
          values[k] = values[k] === value ? null : value;
          refresh();
        }),
      );
      row.append(...buttons);
      refresh();
      box.append(h("div", {}, h("b", { class: "small" }, C(k)), row));
    }
    box.append(h("b", {}, fmtDate(day)));
    if (kind === "day") {
      box.append(hint(C("dayHelp")));
      for (const key of scores) rating(key, [1, 2, 3, 4, 5]);
    } else if (kind === "workout") {
      values.activityId = context.id;
      box.append(
        h("div", {}, context.sport, " · ", pretty(context.durationMin), " min"),
        hint(C("rpeHelp"), context.feeling ? " " + C("watchFeeling", { v: context.feeling }) : ""),
      );
      rating("rpe", [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
      free("intention", "intention", 200);
    } else if (kind === "agreement") {
      values.goalId = context.id;
      box.append(h("div", {}, context.agreement));
      rating("status", ["done", "partial", "skipped"]);
    } else {
      box.append(hint(C("weekHelp")));
      if (context?.goals?.length) {
        const agenda = context.goals.filter((x) => !x.goal.archived);
        if (agenda.length)
          box.append(
            h(
              "details",
              { open: true },
              h("summary", {}, C("agenda")),
              agenda.map(({ goal, current, prompt }) =>
                h(
                  "div",
                  {},
                  h("b", {}, goal.title),
                  " · ",
                  pretty(current.observed),
                  " / ",
                  pretty(goal.target),
                  " · ",
                  C(goal.metric),
                  hint(C("ask" + prompt)),
                ),
              ),
            ),
          );
      }
    }
    free("reflection", kind === "workout" ? "workoutReflection" : "reflection", 600);
    if (kind === "review") {
      free("question");
      free("nextStep");
    }
    return () => ({ ...values, ...Object.fromEntries(Object.entries(inputs).map(([k, input]) => [k, input.value])) });
  });
}

export async function coachView(root, params) {
  let data;
  const linkedReview = params.get("review") === "1";
  const load = async (saved = false) => {
    const query = new URLSearchParams();
    for (const k of ["date", "workout"]) if (params.has(k)) query.set(k, params.get(k));
    data = await get(endpoint + "?" + query);
    if (!root.isConnected) return;
    data.workouts = data.workouts.map((w) => ({ ...w, sport: data.sportLabels?.[w.sport] ?? w.sport }));
    render(saved);
    if (!saved && linkedReview) {
      const review = root.querySelector(".cp-review summary");
      review?.focus({ preventScroll: true });
      review?.scrollIntoView({ block: "start" });
    }
    const chosen = data.workouts.find((w) => w.id === Number(params.get("workout")));
    if (!saved && params.get("profile") === "1" && data.date <= data.today) {
      params.delete("profile");
      history.replaceState(null, "", url(data.date));
      const old = data.athlete.records.find((r) => r.kind === "profile");
      const p = data.athlete.brief.profileProgress;
      const first = p.topics.find((topic) => topic.key === p.next)?.fields[0];
      editAthlete(data, "profile", old, refresh, editor, null, null, first);
    } else if (!saved && params.get("check") === "1") {
      params.delete("check");
      history.replaceState(null, "", url(data.date));
      editAthlete(
        data,
        "readiness",
        data.athlete.records.find((r) => r.kind === "readiness" && r.date === data.date),
        refresh,
        editor,
      );
    } else if (!saved && chosen) {
      params.delete("workout");
      params.set("date", data.date);
      history.replaceState(null, "", url(data.date));
      openWorkout(chosen);
    }
  };
  const error = h("div", { role: "status", class: "small" });
  const refresh = (payload) => {
    if (payload?.action === "record" && payload.kind !== "profile" && payload.date !== data.date) {
      location.hash = url(payload.date);
      return;
    }
    if (payload?.start && (payload.start > data.date || payload.until < data.date)) {
      location.hash = url(payload.start);
      return;
    }
    load(true).catch(() => {
      error.textContent = C("failed");
    });
  };
  const matching = (kind, condition = () => true) =>
    data.entries.find((e) => e.kind === kind && e.date === data.date && condition(e));
  const openWorkout = (w) =>
    editAthlete(
      data,
      "feedback",
      data.athlete.records.find((e) => e.kind === "feedback" && e.activityId === w.id),
      refresh,
      editor,
      w,
    );
  const oldWorkout = (w) =>
    noteForm(
      "workout",
      data.entries.find((e) => e.activityId === w.id),
      w.date,
      refresh,
      w,
    );
  function card({ goal: g, current: c, previous: p, due, prompt }) {
    const confirm = matching("agreement", (e) => e.goalId === g.id);
    const canLog = data.date >= g.start && data.date <= g.until && data.date <= data.today;
    const percent = c.observed == null ? null : Math.min(100, (100 * c.observed) / g.target);
    return h(
      "article",
      { class: "card coach-goal" },
      h(
        "div",
        { class: "coach-row" },
        h("span", { class: "kicker" }, C("priority" + g.priority)),
        btn(C("edit"), () => goalForm(g, data, refresh), "ghost small"),
      ),
      h("h3", {}, g.title),
      h("p", {}, g.agreement),
      h(
        "div",
        { class: "coach-row" },
        h("strong", {}, pretty(c.observed), " / ", pretty(g.target)),
        h("span", { class: "small" }, C(g.metric), g.sport ? " · " + (data.sportLabels?.[g.sport] ?? g.sport) : ""),
      ),
      percent == null ? null : h("progress", { max: 100, value: percent, "aria-label": g.title }),
      hint(
        C(c.status),
        " · ",
        C("days", { count: c.daysWithRecords }),
        p.observed != null ? " · " + C("previous") + " " + pretty(p.observed) : "",
      ),
      h(
        "details",
        {},
        h("summary", {}, C(due ? "due" : "review"), " · ", fmtDate(g.review)),
        hint(fmtDate(g.start), " – ", fmtDate(g.until)),
        ...["why", "fallback", "constraints"].filter((k) => g[k]).map((k) => h("p", {}, h("b", {}, C(k)), " ", g[k])),
        hint(C(g.metric === "habit" ? "manual" : "measured")),
        h("p", {}, h("b", {}, C("discuss")), " ", C("ask" + prompt)),
        hint(C("reported", { done: c.agreement.done, part: c.agreement.partial, skip: c.agreement.skipped })),
      ),
      canLog
        ? btn(
            confirm ? C(confirm.status) + " · " + C("edit") : C("report"),
            () => noteForm("agreement", confirm, data.date, refresh, g),
            confirm ? "secondary" : "",
          )
        : null,
    );
  }
  function render(saved) {
    const d = data,
      day = matching("day"),
      review = matching("review"),
      c = d.current,
      p = d.previous;
    const rated = d.athlete.sessions.filter((s) => s.rpe != null);
    const item = (k, value, sub) =>
      h("div", {}, h("span", {}, C(k)), h("strong", {}, value), h("small", {}, C("previous") + " " + sub));
    const date = h("input", {
      type: "date",
      value: d.date,
      "aria-label": C("date"),
      onchange: () => {
        if (date.value) location.hash = url(date.value);
      },
    });
    const shift = (key, offset, label) =>
      h("a", { class: "btn secondary", href: url(addDays(d.date, offset)), "aria-label": C(key) }, label);
    const goals = d.goals.filter((s) => !s.goal.archived);
    const active = d.goals.filter((s) => s.goal.archived);
    const other = d.plans.filter((g) => !d.goals.some((r) => r.goal.id === g.id));
    const work = d.workouts.filter((w) => w.date === d.date);
    const explain = h(
      "details",
      { class: "card coach-method" },
      h("summary", {}, C("details")),
      h("p", {}, C("sessionsHelp")),
      h("h3", {}, C("watch")),
      hint(C("watchDays", { steps: c.stepDays, sleep: c.sleepNights })),
      hint(C("watchRecords", { hr: d.coverage.watchHr, movement: d.coverage.movement, recovery: d.coverage.recovery })),
      d.coverage.workouts
        ? h(
            "div",
            {},
            h("b", {}, C("watchDetails")),
            d.coverage.streams.map((s) =>
              h(
                "div",
                { class: "coach-row" },
                C(s.metric === "distance" ? "km" : s.metric),
                h("b", {}, s.workouts + " / " + d.coverage.workouts),
              ),
            ),
          )
        : null,
      hint(C("watchNote")),
    );
    const share = btn(C(d.shared ? "shareOff" : "shareOn"), async () => {
      if (!d.shared && !confirm(C("confirmShare"))) return;
      share.disabled = true;
      try {
        await send("POST", endpoint, { action: "share", enabled: !d.shared });
        await load(true);
      } catch {
        share.disabled = false;
        error.textContent = C("failed");
      }
    });
    const write = d.chatAccess?.enabled;
    const chatSwitch = btn(C(write ? "writeOff" : "writeOn"), async () => {
      if (!write && !confirm(C("confirmWrite"))) return;
      chatSwitch.disabled = true;
      try {
        await send("POST", endpoint, {
          action: "shareCoachWrite",
          enabled: !write,
          connection: d.chatAccess.connection,
        });
        await load(true);
      } catch {
        chatSwitch.disabled = false;
        error.textContent = C("changed");
      }
    });
    const profileWrite = !!d.chatAccess?.profileWriteEnabled;
    const profileSwitch = btn(C(profileWrite ? "profileWriteOff" : "profileWriteOn"), async () => {
      if (!profileWrite && !confirm(C("confirmProfileWrite"))) return;
      profileSwitch.disabled = true;
      try {
        await send("POST", endpoint, {
          action: "shareProfileWrite", enabled: !profileWrite, connection: d.chatAccess.connection,
        });
        await load(true);
      } catch {
        profileSwitch.disabled = false;
        error.textContent = C("changed");
      }
    });
    const promptChoice = select(
      ["coachPrompt", "monthlyPrompt", "planPrompt", "reviewPrompt"].map((k) => [k, C("promptChoices." + k)]),
      d.athlete.brief.profileReview?.prompt ? "monthlyPrompt" : "coachPrompt",
    );
    const prompt = () => C(profileWrite && ["coachPrompt", "monthlyPrompt"].includes(promptChoice.value)
      ? promptChoice.value + "WithProfile" : promptChoice.value);
    const promptText = h("p", {}, prompt());
    const copy = btn(C("copyCoachPrompt"), async () => {
      const current = promptText.textContent;
      try {
        await navigator.clipboard.writeText(current);
        if (promptText.textContent === current) copy.textContent = C("copiedPrompt");
      } catch {
        copy.textContent = C("copyManually");
      }
    });
    promptChoice.addEventListener("change", () => {
      promptText.textContent = prompt();
      copy.textContent = C("copyCoachPrompt");
    });
    const chat = h(
      "details",
      { class: "card coach-chat" },
      h("summary", {}, C("chatHeading"), " · ", C(write ? "writeEnabled" : "writeDisabled")),
      write ? h("div", { class: "coach-entry" }, field(C("promptTopic"), promptChoice), promptText, copy, hint(C("chatHow"))) : null,
      write ? h("div", { class: "coach-entry" },
        h("strong", {}, C(profileWrite ? "profileWriteEnabled" : "profileWriteDisabled")),
        hint(C("profileWriteInfo")),
        profileWrite || d.chatAccess?.connection ? profileSwitch : hint(C("chatMultiple")),
      ) : null,
      hint(C("chatLimits")),
      write || d.chatAccess?.connection ? chatSwitch : hint(C(d.chatAccess?.multiple ? "chatMultiple" : "chatLink")),
    );
    const newGoal = () => goalForm(null, d, refresh);
    error.textContent = saved ? C("saved") : "";
    const workouts = work.map((w) => {
      const note = d.entries.find((e) => e.activityId === w.id);
      const a = d.athlete.sessions.find((e) => e.ref.split(":")[1] === String(w.id));
      const time = new Date(w.at).toLocaleTimeString(locale(), {
        timeZone: d.timeZone,
        hour: "2-digit",
        minute: "2-digit",
      });
      return h(
        "div",
        { class: "coach-row coach-workout" },
        h(
          "a",
          { href: "#/trainingen?id=" + w.id },
          time,
          " · ",
          w.sport || C("workout"),
          h("span", { class: "coach-duration" }, pretty(w.durationMin), " min"),
        ),
        a?.needsReview ? h("b", {}, locale().startsWith("nl") ? "Controleer sport" : "Review sport") : null,
        note ? btn(note.rpe ? C("rpeShort", { v: note.rpe }) : C("edit"), () => oldWorkout(w)) : null,
        btn(
          (d.athlete.records.some((e) => e.activityId === w.id && e.kind === "feedback") ? "✓ " : "") + C("workout"),
          () => openWorkout(w),
        ),
      );
    });
    const answered = scores.filter((k) => c.selfReports[k].reports > 0);
    const checkins = answered.length
      ? h(
          "details",
          { class: "coach-checkins" },
          h("summary", {}, C("weeklyScores")),
          hint(C("evidence")),
          answered.map((k) =>
            h(
              "div",
              { class: "coach-row" },
              C(k),
              h("b", {}, C("scored", { mean: pretty(c.selfReports[k].mean), n: c.selfReports[k].reports })),
            ),
          ),
        )
      : null;
    const list = d.entries.map((e) => {
      const description = [
        ...scores.map((k) => (e[k] ? C(k) + " " + e[k] + "/5" : null)),
        e.rpe ? C("rpeShort", { v: e.rpe }) : null,
        e.status ? C(e.status) : null,
        e.intention,
        e.reflection,
        e.question,
        e.nextStep,
      ]
        .filter(Boolean)
        .join(" · ");
      const context = e.goalId
        ? d.goals.find((x) => x.goal.id === e.goalId)?.goal
        : e.activityId
          ? d.workouts.find((w) => w.id === e.activityId)
          : null;
      return h(
        "div",
        { class: "coach-entry" },
        h(
          "div",
          { class: "coach-row" },
          h(
            "b",
            {},
            fmtDate(e.date),
            " · ",
            context?.title ||
              context?.sport ||
              C(e.kind === "review" ? "weekly" : e.kind === "agreement" ? "report" : e.kind),
          ),
          (e.kind !== "workout" && e.kind !== "agreement") || context
            ? btn(
                C("edit"),
                () => noteForm(e.kind, e, e.date, refresh, e.kind === "review" ? d : context),
                "ghost small",
              )
            : btn(
                C("remove"),
                async () => {
                  if (confirm(C("confirm"))) {
                    try {
                      await send("POST", endpoint, { action: "removeNote", ...fresh(e) });
                      await load(true);
                    } catch {
                      error.textContent = C("failed");
                    }
                  }
                },
                "ghost small",
              ),
        ),
        hint(description),
      );
    });
    const athlete = athleteView(d, refresh, editor, {
      open: !saved ? linkedReview : !!root.querySelector(".cp-review[open]"),
      editGoal: (g) => goalForm(g, d, refresh),
      save: async (decision) => {
        const result = await send("POST", endpoint, {
          action: "profileReview", version: d.athlete.profileReviewVersion, decision,
        });
        if (!root.isConnected) return;
        await load(true);
        const section = root.querySelector(".cp-review");
        if (section) {
          section.open = false;
          section.querySelector("summary").focus({ preventScroll: true });
          section.querySelector("summary").scrollIntoView({ block: "nearest" });
        }
        error.textContent = C("profile.review." + (decision === "later" ? "snoozed" : "confirmed"), {
          date: fmtDate(result.snoozedUntil || result.dueOn, false),
        });
      },
    });
    root.replaceChildren(
      pageHead(C("kicker"), C("heading"), null, btn("+ " + C("new"), newGoal, "")),
      error,
      h(
        "div",
        { class: "coach-screen" },
        h(
          "div",
          { class: "coach-date" },
          shift("previous", -7, "‹"),
          date,
          shift("next", 7, "›"),
          h("a", { class: "btn ghost", href: url(d.today) }, C("today")),
        ),
        athlete.profile,
        athlete.day,
        chat,
        h(
          "section",
          { class: "card coach-week" },
          h(
            "div",
            { class: "coach-row" },
            h("h2", {}, fmtDate(d.monday), " – ", fmtDate(addDays(d.next, -1))),
            h(
              "span",
              { class: "small" },
              C(d.monday > d.today ? "plannedWeek" : c.partial ? "weekRecord" : "weekClosed"),
            ),
          ),
          h(
            "div",
            { class: "coach-stats" },
            ...["sessions", "minutes", "steps", "sleep"].map((key) => item(key, pretty(c[key]), pretty(p[key]))),
          ),
          rated.length
            ? h(
                "small",
                { class: "coach-effort" },
                C("effortSummary", {
                  mean: pretty(rated.reduce((sum, w) => sum + w.rpe, 0) / rated.length),
                  n: rated.length,
                  all: c.trainingRecords,
                }),
              )
            : null,
        ),
        h(
          "section",
          { class: "card coach-daily" },
          h(
            "div",
            { class: "coach-row" },
            h("h2", {}, fmtDate(d.date)),
            d.date <= d.today
              ? h(
                  "div",
                  { class: "coach-actions" },
                  day
                    ? btn(
                        (day ? "✓ " : "") + C("day"),
                        () => noteForm("day", day, d.date, refresh),
                        day ? "secondary" : "",
                      )
                    : null,
                  btn((review ? "✓ " : "") + C("weekly"), () => noteForm("review", review, d.date, refresh, d)),
                )
              : hint(C("future")),
          ),
          day
            ? hint(
                scores
                  .filter((k) => day[k])
                  .map((k) => C(k) + " " + day[k] + "/5")
                  .join(" · "),
                day.reflection ? " " + day.reflection : "",
              )
            : null,
          ...workouts,
          checkins,
        ),
        goals.length
          ? h("section", { class: "coach-cards" }, goals.map(card))
          : h(
              "section",
              { class: "card coach-empty" },
              h("h2", {}, C("startHere")),
              h("p", {}, C("first")),
              hint(C("example")),
              btn(C("new"), newGoal, ""),
            ),
        active.length + other.length
          ? h(
              "details",
              { class: "card" },
              h("summary", {}, C("other")),
              active.map(({ goal: g }) =>
                h(
                  "div",
                  { class: "coach-row" },
                  g.title,
                  " · ",
                  C("archive"),
                  btn(C("edit"), () => goalForm(g, d, refresh)),
                ),
              ),
              other.map((g) =>
                h("p", {}, dateLink(g.start, g.title, " · ", fmtDate(g.start), g.archived ? " · " + C("archive") : "")),
              ),
            )
          : null,
        list.length
          ? h("details", { class: "card" }, h("summary", {}, C("result"), " (", list.length, ")"), list)
          : null,
        athlete.more,
        explain,
        h(
          "details",
          { class: "card" },
          h("summary", {}, C("sharing"), " · ", C(d.shared ? "shared" : "private")),
          hint(C("sharingInfo")),
          share,
          athleteShare(d, refresh),
        ),
      ),
    );
  }
  await load();
}
