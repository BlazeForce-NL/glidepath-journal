import { h, t, n, fmtDate, field } from "../lib.js";
import { icon } from "../panel.js";

const copy = (key, params) => t("coach.profile." + key, params);
const note = (...children) => h("p", { class: "small muted" }, ...children);
const title = (key) => copy(key + ".label");

function ring(p) {
  const circle = { cx: 32, cy: 32, r: 28, fill: "none", "stroke-width": 5 };
  return h(
    "button",
    { type: "button", class: "cp-ring", "aria-label": copy("explained", { percent: p.percent }),
      "aria-controls": "profile-answers", "aria-expanded": "false" },
    h(
      "svg:svg",
      { viewBox: "0 0 64 64" },
      h("svg:circle", { ...circle, stroke: "var(--line)" }),
      h("svg:circle", {
        ...circle, stroke: "var(--accent)", pathLength: 100,
        "stroke-dasharray": p.percent + " 100", transform: "rotate(-90 32 32)",
      }),
    ),
    h("b", {}, p.percent + "%"),
  );
}

function monthlyReview(d, editAt, actions) {
  const { profileReview: review, profileProgress: p, athlete } = d.athlete.brief;
  if (!review?.dueOn || d.date !== d.today || !d.athlete.profileReviewVersion) return null;
  const text = (key, params) => copy("review." + key, params);
  const date = (day) => fmtDate(day, false) + " " + day.slice(0, 4);
  const checkedToday = review.lastConfirmedOn === d.today;
  const titleKey = checkedToday ? "confirmed" : review.status;
  const summary = h("summary", {}, text(titleKey, { date: date(review.snoozedUntil || review.dueOn) }));
  const fields = ["focus", "availableDays", "limitations"].map((key) => {
    const topic = p.topics.find((item) => item.key === key);
    const value = topic.fields.map((name) => athlete?.[name]).filter(Boolean).join(" · ");
    return h("button", {
      type: "button", class: "cp-review-field", onclick: editAt(topic),
    }, h("span", { class: "small muted" }, title(key), icon("edit", 16)),
    h("span", {}, value || copy("unknown")));
  });
  const goals = d.goals.map(({ goal }) => goal)
    .filter((g) => !g.archived && g.start <= d.today && g.until >= d.today);
  const goalLabel = (g) => [
    text("target." + g.metric, { count: g.target, value: n(g.target, Number.isInteger(g.target) ? 0 : 1) }),
    g.sport && (d.sportLabels?.[g.sport] ?? g.sport), g.agreement,
  ].filter(Boolean).join(" · ");
  const controls = h("div", { class: "coach-actions" });
  const error = h("div", { role: "alert", class: "small" });
  async function submit(decision) {
    const buttons = section.querySelectorAll("button");
    buttons.forEach((b) => { b.disabled = true; });
    error.textContent = "";
    try {
      await actions.save(decision);
    } catch (e) {
      error.textContent = t(e.message === "changed" ? "coach.changed" : "coach.failed");
      buttons.forEach((b) => { b.disabled = false; });
    }
  }
  if (!checkedToday) {
    controls.append(h("button", { type: "button", class: "btn", onclick: () => submit("confirm") }, text("confirm")));
    if (review.prompt)
      controls.append(h("button", { type: "button", class: "btn secondary", onclick: () => submit("later") }, text("later")));
  }
  const section = h("details", {
    class: "cp-review" + (review.prompt ? " is-due" : ""),
    open: actions.open || review.prompt,
  },
    summary,
    h("p", {}, text("question")),
    h("div", { class: "cp-review-fields" }, fields),
    h("div", { class: "cp-review-goals" }, h("b", { class: "small" }, text("active")),
      goals.length ? goals.map((g) => h("button", {
        type: "button", class: "cp-review-field", onclick: () => actions.editGoal(g),
      }, h("span", {}, g.title, icon("edit", 16)),
      h("span", { class: "small muted" }, goalLabel(g))))
        : note(text("none"))),
    review.lastConfirmedOn ? note(text("last", { date: date(review.lastConfirmedOn) })) : null,
    !checkedToday ? note(text("help")) : null,
    controls, error,
  );
  return section;
}

export function profileOverview(d, edit, reviewActions) {
  const { athlete, profileProgress: p } = d.athlete.brief;
  const next = p.topics.find((topic) => topic.key === p.next);
  const canEdit = d.date <= d.today;
  const progress = ring(p);
  const example = (key) => copy("example", { text: copy(key + ".example") });
  const editAt = (topic) => () => edit(topic?.fields.find((field) => athlete?.[field]) ?? topic?.fields[0]);
  const card = h(
    "section",
    { class: "card coach-profile", "aria-label": copy("heading") },
    h(
      "div",
      { class: "cp-main" },
      progress,
      h(
        "div",
        { class: "cp-description" },
        h("h2", {}, copy("heading"), h("span", { class: "cp-count" }, copy("count", p))),
        note(next ? copy(next.key + ".question") : copy("complete")),
      ),
      canEdit
        ? h("button", { type: "button", class: "btn secondary", onclick: editAt(next) },
            next ? copy(next.key + ".action") : copy("edit"), icon("next", 16))
        : h("a", { href: "#/coach?profile=1" }, copy("editToday")),
    ),
    h(
      "details",
      { class: "cp-checklist", id: "profile-answers" },
      h("summary", {}, copy("explained", { percent: p.percent })),
      note(copy("method")),
      h("ul", {}, p.topics.map((topic) => {
        const { key, fields, answered } = topic;
        const summary = fields.map((k) => athlete?.[k]).filter(Boolean).join(" · ");
        return h(
          "li",
          { class: answered ? "cp-done" : "cp-open" },
          h("span", { class: "cp-mark", "aria-hidden": "true" }, answered ? "✓" : "○"),
          h("div", {},
            h("b", {}, title(key)),
            h("p", {}, summary || copy("unknown")),
            note(copy(key + ".why"), " ", example(key)),
          ),
          canEdit ? h("button", {
            type: "button", class: "btn ghost", onclick: editAt(topic),
            "aria-label": copy("editTopic", { topic: title(key) }),
          }, icon("edit", 19)) : null,
        );
      })),
      p.profileDate ? note(copy("asOf", { date: fmtDate(p.profileDate) + " " + p.profileDate.slice(0, 4) })) : null,
    ),
    monthlyReview(d, editAt, reviewActions),
  );
  const answers = card.querySelector("details");
  progress.addEventListener("click", () => { answers.open = !answers.open; });
  answers.addEventListener("toggle", () => progress.setAttribute("aria-expanded", String(answers.open)));
  return card;
}

// Use the exact same topic membership the server returned. Examples are not
// values. A shortcut only fills an empty field and never saves the form.
export function profileFields(wrap, inputs, p, label, dateField, body, focus) {
  const meter = h("progress", { max: p.total, "aria-label": copy("heading") });
  const count = h("span", { role: "status", class: "small" });
  const preview = h("div", { class: "cp-preview" }, meter, count);
  function update() {
    const completed = p.topics.filter((topic) => topic.fields.some((k) => inputs[k].value.trim())).length;
    meter.value = completed;
    count.textContent = copy("preview", { completed, total: p.total, percent: Math.round(100 * completed / p.total) });
  }
  wrap.append(preview, note(copy("intro")));
  const inputRow = (key, example) => {
    const input = inputs[key];
    const exampleId = "coach-example-" + key;
    input.setAttribute("aria-describedby", [input.getAttribute("aria-describedby"), exampleId].filter(Boolean).join(" "));
    return h("div", { class: "cp-answer" }, field(label(key), input),
      h("p", { class: "small muted", id: exampleId }, copy("example", { text: example })));
  };
  for (const { key, fields } of p.topics) {
    const helpId = "coach-help-" + key;
    const group = h("div", { class: "cp-question" });
    const info = h("p", { id: helpId, class: "small muted" }, copy(key + ".why"));
    if (key === "focus") group.append(h("b", {}, title(key)), info);
    for (const k of fields) {
      const input = inputs[k];
      input.setAttribute("aria-describedby", helpId);
      if (k === focus) input.dataset.coachFocus = "1";
      group.append(inputRow(k, copy((key === "focus" ? k : key) + ".example")));
    }
    if (key !== "focus") group.append(info);
    if (key === "equipment" || key === "limitations") {
      const input = inputs[key];
      const fill = h("button", {
        type: "button", class: "btn secondary small",
        onclick: () => {
          if (input.value.trim()) return;
          input.value = copy(key + ".none");
          input.dispatchEvent(new Event("input", { bubbles: true }));
          input.focus();
        },
      }, copy(key + ".none"));
      const toggle = () => { fill.hidden = !!input.value.trim(); };
      input.addEventListener("input", toggle);
      toggle();
      group.append(fill);
    }
    wrap.append(group);
  }
  const zones = ["zone1", "zone2", "zone3", "zone4", "zone5"];
  const hr = h("details", {},
    h("summary", {}, copy("hrTitle")),
    note(copy("hrHelp")),
    field(label("maxHr"), inputs.maxHr),
    field(label("thresholdHr"), inputs.thresholdHr),
    h("div", { class: "coach-pair" }, zones.map((k, i) => field(copy("zone", { n: i + 1 }), inputs[k]))),
  );
  const checkZones = () => {
    const used = zones.some((k) => inputs[k].value !== "");
    zones.forEach((k, i) => {
      const input = inputs[k];
      input.required = used;
      const prev = inputs[zones[i - 1]]?.valueAsNumber;
      input.setCustomValidity(input.valueAsNumber <= prev || input.valueAsNumber > inputs.maxHr.valueAsNumber
        ? copy("zoneError") : "");
    });
  };
  hr.addEventListener("input", checkZones);
  hr.addEventListener("invalid", () => { hr.open = true; }, true);
  checkZones();
  wrap.append(
    h("details", {}, h("summary", {}, copy("care")), note(copy("careHelp")),
      inputRow("agreedGlucoseGoal", copy("careExample"))),
    hr,
    ...(body ? [h("details", {}, h("summary", {}, copy("linked")), body)] : []),
    dateField,
  );
  wrap.addEventListener("input", update);
  update();
}
