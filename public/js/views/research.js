import { h, t, get, send, field, select, addDays } from "../lib.js";
import { has, locale } from "../i18n.js";

const R = (k, params) => t("research." + k, params);
const label = (k) => (has("research." + k) ? R(k) : k.replace(/([a-z])([A-Z])/g, "$1 $2"));
const base = "/api/v1/research/";
const read = (op, params = {}) => get(base + op + "?" + new URLSearchParams(params));
const post = (op, body) => send("POST", base + op, body);
const day = (s) =>
  new Date(s + "T12:00Z").toLocaleDateString(locale(), {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });
const time = (s) => new Date(s).toLocaleString(locale(), { dateStyle: "medium", timeStyle: "short" });
const line = (...children) => h("div", { class: "toolbar" }, children);
const group = (...children) => h("div", { class: "stack" }, children);
const text = (...children) => h("p", { class: "small muted" }, children);
const card = (...children) => h("section", { class: "card stack" }, children);
const columns = (...children) => h("div", { class: "rs-grid" }, children);
const fold = (title, ...body) => h("details", {}, h("summary", {}, title), group(body));
const note = (s) => h("div", { class: "notice warn" }, s);
const tag = (s) => h("span", { class: "rs-tag" }, s);
const input = (value = "", max = 100, extra = {}) => h("input", { value, maxlength: max, ...extra });
const box = (value = "", max = 300, placeholder = "") =>
  h("textarea", { maxlength: max, placeholder, rows: 2 }, value ?? "");
const options = (values, current = "", all = false) =>
  select([...(all ? [["", R("all")]] : []), ...values.map((v) => [v, R(v)])], current);
const projectStates = ["draft", "active", "collecting", "analyzing", "review", "closed", "archived"];
const findingStates = ["observed", "review", "accepted", "inconclusive", "rejected", "retracted"];
const domains = [
  "glucose",
  "sleep",
  "sport",
  "recovery",
  "nutrition",
  "medication",
  "illness",
  "wellbeing",
  "quality",
  "strength",
];
const types = ["observation", "association", "validated_result", "hypothesis", "inconclusive", "quality_issue"];
const bases = ["calculation", "user_report", "clinician", "ai_analysis"];
const certainty = ["unknown", "limited", "moderate", "strong"];
const split = (s) =>
  s
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean);
const filled = (obj) => Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== "" && v !== undefined));
const scalar = (v) => (v == null ? R("missingValue") : typeof v === "boolean" ? R(v ? "yes" : "no") : String(v));
const percent = (v) =>
  v == null ? R("missingValue") : v.toLocaleString(locale(), { style: "percent", maximumFractionDigits: 1 });
function highlights(subject, d) {
  const show = (v, unit = "") =>
    v == null ? R("missingValue") : v.toLocaleString(locale(), { maximumFractionDigits: 2 }) + unit;
  const glucose = (v) => show(v, " mmol/L");
  const pair = (k, v) => R(k) + " · " + v;
  const stat = (k, obj, unit) => pair(k, show(obj.median, unit) + " (n = " + obj.n + ")");
  switch (subject) {
    case "morning":
      return [
        pair("rises", d.rises + " / " + d.summary.n),
        pair("median", glucose(d.summary.median)),
        pair("excluded", d.excluded),
      ];
    case "baseline":
      return ["dayGlucose", "nightGlucose", "wakeGlucose"].map((k) => stat(k, d.statistics[k], " mmol/L"));
    case "week":
      return [
        pair("before", glucose(d.previous.glucose.mean) + " · " + percent(d.previous.glucose.inRange)),
        pair("after", glucose(d.recent.glucose.mean) + " · " + percent(d.recent.glucose.inRange)),
      ];
    case "load":
      return [
        pair("load7", show(d.last.atl7)),
        pair("load42", show(d.last.ctl42)),
        pair("noCoverage", d.withoutCoverage),
      ];
    case "patterns":
      return [
        pair("eligiblePairs", d.associations.filter((x) => x.value != null).length + " / " + d.associations.length),
      ];
    case "sport":
      return d.groups.length
        ? d.groups.map((g) => g.sport + " · " + glucose(g.deltaMmolL.median) + " (n = " + g.deltaMmolL.n + ")")
        : [R("noEvidence")];
    case "validation":
      return [pair("evaluated", d.scores.filter((x) => x.n > 0).length + " / " + d.scores.length)];
    case "recovery":
      return [
        stat("nightHR", d.summary.hr, " bpm"),
        stat("hrvMs", d.summary.hrvMs, ""),
        stat("sleepMin", d.summary.sleepMin, ""),
      ];
    default:
      return [pair("gaps", d.snapshot.gaps), pair("workouts", d.snapshot.workouts)];
  }
}
function describe(obj) {
  if (obj == null || typeof obj !== "object") return scalar(obj);
  if (Array.isArray(obj))
    return obj.length
      ? obj.every((v) => v == null || typeof v !== "object")
        ? obj.map(scalar).join(" · ")
        : group(obj.map(describe))
      : "—";
  return h(
    "dl",
    { class: "rs-kv" },
    Object.entries(obj).map(([k, v]) => [
      h("dt", {}, k === "title" ? R("projectTitle") : label(k)),
      h(
        "dd",
        {},
        k === "domains" && Array.isArray(v)
          ? v.map(label).join(" · ")
          : ["priority", "state", "type", "confidence", "author", "by", "kind", "source", "subject", "origin", "direction"].includes(k) &&
              typeof v === "string"
            ? label(v)
            : describe(v),
      ),
    ]),
  );
}
function download(data) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }));
  const a = h("a", { href: url, download: "glidepath-research.json" });
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

export async function researchView(root, params) {
  const alert = h("div", { role: "alert" }),
    main = group(),
    panel = h("div", { tabindex: "-1", class: "rs-panel" });
  const wrap = h("div", { class: "research stack" }, main, panel, alert);
  let home,
    generation = 0,
    selected = null;
  const act = (title, fn, primary = false) =>
    h(
      "button",
      {
        type: "button",
        class: "btn" + (primary ? "" : " secondary"),
        async onclick(event) {
          const button = event.currentTarget;
          if (button.disabled) return;
          button.disabled = true;
          alert.replaceChildren();
          try {
            await fn();
          } catch (e) {
            const code = String(e.message).replace(/^research_/, "");
            const key = code === "missing" || code === "invalid" ? "missingFields" : code === "origin" ? "originError" : code;
            alert.replaceChildren(
              note(R(["unsafe", "changed", "reference", "period", "missingFields", "originError", "repeat", "busy"].includes(key) ? key : "error")),
            );
            alert.scrollIntoView({ block: "center" });
          } finally {
            button.disabled = false;
          }
        },
      },
      title,
    );
  function open(...content) {
    panel.replaceChildren(...content);
    main.hidden = true;
    panel.hidden = false;
    panel.focus({ preventScroll: true });
    panel.scrollIntoView({ block: "start" });
  }
  async function refresh(message) {
    selected = null;
    ++generation;
    const [start0, now] = await Promise.all([read("home"), read("overview")]);
    home = start0;
    const q = input("", 80, { placeholder: R("searchHint"), type: "search" }),
      domain = options(domains, "", true);
    const state = options([...new Set([...projectStates, ...findingStates])], "", true),
      origin = options(["chatgpt", "claude", "owner"], "", true);
    const confidence = options(certainty, "", true),
      start = input("", 10, { type: "date" }),
      end = input("", 10, { type: "date" });
    const kind = options(["project", "finding", "timeline"], "project"),
      type = options(types, "", true),
      results = group(),
      due = group();
    const search = () =>
      paged(
        results,
        kind.value,
        filled({
          search: q.value.trim(),
          domain: domain.value,
          state: state.value,
          source: origin.value,
          confidence: kind.value === "finding" ? confidence.value : "",
          type: kind.value === "finding" ? type.value : "",
          start: start.value,
          end: end.value ? addDays(end.value, 1) : "",
        }),
        entry,
      );
    const go = act(R("filter"), search);
    q.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter") go.click();
    });
    main.replaceChildren(
      h(
        "header",
        { class: "card-head" },
        group(h("h1", {}, R("title")), text(R("intro"))),
        act(R("new"), () => editQuestion(), true),
      ),
      ...(message ? [h("div", { class: "notice ok", role: "status" }, message)] : []),
      ...(home.inbox.length
        ? [
            card(
              h("h2", {}, R("pending") + " · " + home.inbox.length),
              home.inbox.map((p) =>
                h(
                  "div",
                  { class: "rs-row" },
                  group(
                    h("strong", {}, R(p.source) + " · " + p.count),
                    text(R("expires") + " " + time(p.expires)),
                    p.changed ? note(R("changed")) : null,
                  ),
                  act(R("proposal"), async () => preview(await read("proposal", { id: p.id })), true),
                ),
              ),
            ),
          ]
        : []),
      standing(now),
      due,
      card(
        h("h2", {}, R("questions")),
        columns(field(R("search"), q), field(R("type"), kind), field(R("domains"), domain)),
        fold(
          R("filters"),
          columns(
            field(R("state"), state),
            field(R("source"), origin),
            field(R("confidence"), confidence),
            field(R("finding"), type),
            field(R("start"), start),
            field(R("through"), end),
          ),
        ),
        line(go),
        results,
      ),
      card(fold(R("access"), text(R("grant")), home.connections.map(permission), text(R("prompt")))),
      text(R("noAdvice")),
    );
    panel.replaceChildren();
    panel.hidden = true;
    main.hidden = false;
    await Promise.all([search(), paged(due, "due", { limit: 4 }, entry, true)]);
    if (due.childElementCount) due.prepend(h("h2", {}, R("reviewDue")), text(R("reviewHint")));
    if (wrap.isConnected) wrap.scrollIntoView({ block: "start" });
  }
  /** What is known, uncertain or contradictory, before any list. The same summary an assistant starts with. */
  function standing(now) {
    const q = now.sourceQuality;
    const source = h("p", { class: "small muted" },
      q.last ? R("sourceIssues", { errors: q.open.error, warnings: q.open.warning }) : R("sourceNever"), " ", h("a", { href: "#/broncontrole" }, R("toSources")));
    const claim = (f) =>
      h("div", { class: "rs-row" },
        group(h("span", {}, f.claim), text(day(f.start) + " – " + day(addDays(f.end, -1)), " · ", label(f.confidence), f.sampleSize == null ? "" : " · n = " + f.sampleSize)),
        act(R("view"), () => detail(f.id)));
    const part = (key, name, render = claim) =>
      now.total[key] ? fold(R(name) + " · " + now.total[key], now[key].map(render), now.total[key] > now[key].length ? text("+ " + (now.total[key] - now[key].length)) : null) : null;
    const parts = [
      now.total.contradictions
        ? group(h("h3", {}, R("contradictions") + " · " + now.total.contradictions),
            now.contradictions.map((c) => group(text(R("conflict_" + c.reason)), columns([c.a, c.b].map((f) =>
              h("article", { class: "rs-entry stack" }, line(f.direction ? tag(label(f.direction)) : null, tag(label(f.state))), claim(f), f.limitations ? text(R("limitations") + " · " + f.limitations) : null))))))
        : null,
      part("known", "known"), part("unreviewed", "unreviewed"), part("hypotheses", "hypotheses"), part("inconclusive", "inconclusiveList"), part("outdated", "outdated"),
    ].filter(Boolean);
    return card(h("h2", {}, R("overviewTitle")), parts, source);
  }
  function permission(conn) {
    const mode = options(["off", "read", "propose", "calculate", "manage"], conn.mode);
    if (!conn.connection) mode.disabled = true;
    return h(
      "div",
      { class: "rs-row" },
      field(R(conn.provider), mode),
      conn.connection
        ? act(R("changeAccess"), async () => {
            if (conn.mode === mode.value || !confirm(R(conn.provider) + " · " + R(mode.value) + "\n" + R("grant")))
              return;
            await post("access", { provider: conn.provider, connection: conn.connection, mode: mode.value });
            await refresh();
          })
        : text(R("missing")),
    );
  }
  async function paged(target, op, params, render, silent = false) {
    target.replaceChildren();
    const stamp = String(++generation);
    target.dataset.request = stamp;
    async function more(cursor) {
      const result = await read(op, filled({ ...params, cursor }));
      if (target.dataset.request !== stamp) return;
      target.querySelector(".rs-more")?.remove();
      target.append(...result.items.map(render));
      if (result.nextCursor) {
        target.append(
          h(
            "div",
            { class: "rs-more" },
            act(R("more"), () => more(result.nextCursor)),
          ),
        );
      } else if (!silent && !target.childElementCount)
        target.append(
          text(R(op === "project" && !params.search ? "empty" : op === "run" ? "startHint" : "noResults")),
        );
    }
    await more();
  }
  function entry(row) {
    const d = row.data;
    const heading = d.title || d.claim;
    return h(
      "article",
      { class: "rs-entry stack" },
      line(
        tag(label(row.state)),
        text(R(row.source), " · ", time(row.changed), " · ", R("revision") + " " + row.revision),
      ),
      h("h3", {}, heading),
      d.question ? text(d.question) : null,
      d.type ? text(R(d.type), d.direction ? " · " + label(d.direction) : "", d.origin ? " · " + R(d.origin) : "") : null,
      d.confidence ? text(R("confidence") + " · " + label(d.confidence), " · ", d.rationale) : null,
      d.reviewDate ? text(R("reviewDate") + " " + day(d.reviewDate)) : null,
      d.nextStep ? text(R("nextStep") + " · " + d.nextStep) : null,
      row.stale ? note(R("stale")) : null,
      line(act(R("view"), () => detail(row.id))),
    );
  }
  const back = () => act(R("back"), () => refresh());
  function links(data) {
    const items = data.provenance?.sources ?? [];
    return items.map(({ ref, at }) => {
      const [k, v] = ref.split(":");
      const dest = {
        suunto: "#/trainingen?id=" + v,
        garmin: "#/trainingen?id=" + v,
        day: "#/logboek?date=" + v,
        goal: "#/coach",
        trial: "#/proeven",
        meal: "#/maaltijden",
        strength: "#/kracht",
      }[k];
      const title = ref + (at ? " · " + (at.length === 10 ? day(at) : time(at)) : "");
      if (k === "run")
        return act(R("result") + " · " + time(at), async () =>
          open(line(act(R("cancel"), () => detail(selected))), runCard(await read("result", { id: v }))),
        );
      if (["project", "finding"].includes(k)) return act(title, () => detail(v));
      return dest ? h("a", { href: dest }, title) : text(title);
    });
  }
  async function detail(id) {
    const row = (await read("history", { id, limit: 1 })).items[0];
    if (!row) return refresh();
    selected = id;
    const p = row.kind === "project",
      d = row.data,
      history = group(),
      findings = columns(),
      runs = group();
    const content = card(
      line(tag(label(row.state)), text(R(row.source) + " · " + time(row.changed))),
      h("h1", {}, d.title || d.claim),
      d.question ? h("h2", {}, d.question) : null,
      d.purpose ? text(d.purpose) : null,
      row.stale ? note(R("stale")) : null,
      d.limitations ? text(R("limitations") + " · " + d.limitations) : null,
      d.nextStep ? text(R("nextStep") + " · " + d.nextStep) : null,
      d.reviewDate ? text(R("reviewDate") + " " + day(d.reviewDate)) : null,
      line(
        links(d),
        d.replacement ? act(R("correction"), () => detail(d.replacement)) : null,
        d.supersedes ? act(R("basis"), () => detail(d.supersedes)) : null,
        (d.contradicts ?? []).map((x) => act(R("contradicts"), () => detail(x))),
      ),
      fold(R("details"), describe(row)),
      line(
        p ? act(R("edit"), () => editQuestion(row)) : null,
        row.state === "superseded" ? null : act(R("decide"), () => review(row)),
        p ? null : act(R("project"), () => detail(row.project)),
      ),
    );
    open(
      line(back()),
      content,
      ...(p
        ? [card(h("h2", {}, R("runs")), runControls(row), runs), card(h("h2", {}, R("findings")), findings)]
        : []),
      fold(R("history"), history),
      ...(p
        ? [
            fold(
              R("privacy"),
              line(
                act(R("export"), () => exportProject(row)),
                act(R("delete"), async () => {
                  if (!confirm(row.data.title + "\n" + R("confirm"))) return;
                  await post("purge", { project: id, confirmation: id, expectedRevision: row.revision });
                  await refresh();
                }),
              ),
            ),
          ]
        : []),
    );
    await paged(history, "history", { id }, (r) =>
      fold(R("revision") + " " + r.revision + " · " + label(r.state) + " · " + time(r.changed), describe(r)),
    );
    if (p)
      await Promise.all([
        paged(findings, "finding", { project: id }, entry),
        paged(runs, "run", { project: id, limit: 4 }, runCard),
      ]);
  }
  async function exportProject(row) {
    async function all(op, args) {
      let cursor;
      const items = [];
      do {
        const page = await read(op, filled({ ...args, cursor }));
        items.push(...page.items);
        cursor = page.nextCursor;
      } while (cursor);
      return items;
    }
    const findings = await all("finding", { project: row.id });
    const history = await all("history", { id: row.id });
    for (const f of findings) history.push(...(await all("history", { id: f.id })));
    download({ project: row.id, history, runs: await all("run", { project: row.id }) });
  }
  async function preview(p) {
    const reason = box(),
      current = new Map();
    for (const c of p.changes)
      if (c.revision > 1) {
        const prior = await read("history", { id: c.id, limit: 1 });
        if (prior.items[0]) current.set(c.id, prior.items[0]);
      }
    const decide = async (accept) => {
      await post("decide", filled({ id: p.id, digest: p.digest, accept, reason: reason.value.trim() }));
      await refresh(R(accept ? "approved" : "declined"));
    };
    open(
      line(back()),
      card(
        h("h1", {}, R("preview")),
        line(tag(R(p.source)), text(R("expires") + " " + time(p.expires))),
        text(R("warning")),
        p.changed || p.state !== "pending" ? note(R("changed")) : null,
        p.related?.length
          ? h("div", { class: "notice" }, h("strong", {}, R("related")), text(R("relatedHint")),
              p.related.map((x) => h("div", { class: "rs-row" }, group(h("strong", {}, x.title), text(x.question)), act(R("view"), () => detail(x.id)))))
          : null,
        p.changes.map((c) =>
          group(
            h("h2", {}, c.data.title || c.data.claim),
            text(R("revision") + " " + c.revision + " · " + label(c.state)),
            current.has(c.id) ? fold(R("basis"), describe(current.get(c.id))) : null,
            current.has(c.id) ? h("h3", {}, R("proposed")) : null,
            describe(Object.fromEntries(Object.entries(c.data).filter(([k]) => k !== "provenance"))),
            fold(
              R("provenance"),
              describe(c.data.provenance),
              describe({ id: c.id, project: c.project, digest: p.digest }),
            ),
          ),
        ),
        field(R("reviewNote"), reason),
        line(
          !p.changed && p.state === "pending" ? act(R("approve"), () => decide(true), true) : null,
          p.state === "pending" ? act(R("decline"), () => decide(false)) : null,
        ),
      ),
    );
  }
  const stage = async (change) =>
    preview(await post("prepare", { key: crypto.randomUUID(), changes: [filled(change)] }));
  function editQuestion(row, preset = {}) {
    const d = row?.data ?? preset,
      title = input(d.title),
      question = box(d.question, 400, R("example")),
      purpose = box(d.purpose, 300, R("purposeHint")),
      priority = options(["normal", "high", "low"], d.priority),
      reviewDate = input(d.reviewDate, 10, { type: "date" }),
      next = box(d.nextStep, 260),
      tags = input(d.tags?.join(", "), 180),
      refs = input(d.links?.join(", "), 500),
      reason = box();
    const checks = domains.map((k) =>
      h("input", { type: "checkbox", value: k, checked: (d.domains ?? ["glucose"]).includes(k) }),
    );
    open(
      line(back()),
      card(
        h("h1", {}, R(row ? "edit" : "new")),
        field(R("projectTitle"), title),
        field(R("question"), question),
        field(R("purpose"), purpose),
        h(
          "fieldset",
          {},
          h("legend", {}, R("domains")),
          line(checks.map((ch) => h("label", { class: "check" }, ch, R(ch.value)))),
        ),
        columns(field(R("priority"), priority), field(R("reviewDate"), reviewDate)),
        fold(
          R("details"),
          field(R("nextStep"), next),
          field(R("tags"), tags),
          field(R("links"), refs),
          text(R("linksHint")),
        ),
        row ? field(R("reason"), reason) : null,
        line(
          act(
            R("next"),
            () =>
              stage({
                action: "project",
                id: row?.id,
                expectedRevision: row?.revision,
                reason: reason.value.trim(),
                title: title.value.trim(),
                question: question.value.trim(),
                purpose: purpose.value.trim(),
                domains: checks.filter((ch) => ch.checked).map((ch) => ch.value),
                priority: priority.value,
                reviewDate: reviewDate.value,
                tags: split(tags.value),
                links: split(refs.value),
                nextStep: next.value.trim(),
              }),
            true,
          ),
        ),
      ),
    );
  }
  function review(row) {
    const state = options(row.kind === "project" ? projectStates : findingStates, row.state),
      reason = box(),
      next = box(row.data.nextStep, 260),
      reviewDate = input(row.data.reviewDate, 10, { type: "date" });
    open(
      line(act(R("cancel"), () => detail(row.id))),
      card(
        h("h1", {}, row.data.title || row.data.claim),
        columns(field(R("state"), state), field(R("reviewDate"), reviewDate)),
        field(R("reason"), reason),
        field(R("nextStep"), next),
        line(
          act(
            R("next"),
            () =>
              stage({
                action: "review",
                id: row.id,
                expectedRevision: row.revision,
                state: state.value,
                reason: reason.value.trim(),
                reviewDate: reviewDate.value,
                nextStep: next.value.trim(),
              }),
            true,
          ),
        ),
      ),
    );
  }
  async function run(args) {
    const result = await post("run", args);
    const previous = result.previousId ? await read("result", { id: result.previousId }) : null;
    open(
      line(act(R("cancel"), () => detail(args.project))),
      result.reused ? text(R("reused")) : text(time(result.computedAt)),
      runCard(result),
      ...(previous ? [text(R("comparisonHint")), fold(R("previousRun"), runCard(previous))] : []),
    );
  }
  function runControls(row) {
    const subject = options(
      ["quality", "baseline", "morning", "sport", "load", "recovery", "patterns", "week", "validation"],
      "quality",
    );
    const start = input(addDays(home.today, -7), 10, { type: "date" }),
      end = input(addDays(home.today, -1), 10, { type: "date", max: addDays(home.today, -1) });
    return group(
      text(R("runHint") + " · " + home.zone),
      columns(field(R("subject"), subject), field(R("start"), start), field(R("through"), end)),
      line(
        act(
          R("run"),
          () => run({ project: row.id, subject: subject.value, start: start.value, end: addDays(end.value, 1) }),
          true,
        ),
      ),
    );
  }
  function runCard(r) {
    const { inputs: i, result: d, subject, project } = r;
    const snapshot = d.snapshot,
      coverage = snapshot?.coverage;
    const head = line(h("h3", {}, label(subject)), text(day(i.from) + " – " + day(addDays(i.end, -1))));
    const actions = line(
      act(R("rerun"), () => run({ project, subject, start: i.start, end: i.end })),
      !r.stale && r.state === "complete" ? act(R("addFinding"), () => newFinding(r)) : null,
    );
    if (!snapshot) return card(head, note(R("failed")), actions);
    const against = group();
    actions.append(act(R("compareRuns"), () => pickRun(r, against)));
    const overview = highlights(subject, d);
    return h(
      "article",
      { class: "rs-entry stack" },
      head,
      text(time(r.computedAt)),
      r.stale ? note(R("stale")) : null,
      line(
        tag(R("coverage") + " " + percent(coverage.share) + " · " + coverage.measured + "/" + coverage.elapsed),
        overview.map(tag),
      ),
      fold(R("result"), describe(d)),
      fold(R("inputs"), describe(i)),
      actions,
      against,
    );
  }
  async function pickRun(r, target) {
    const others = (await read("run", { project: r.project, limit: 20 })).items.filter((x) => x.subject === r.subject && x.id !== r.id && x.state === "complete");
    if (!others.length) return target.replaceChildren(text(R("nothingToCompare")));
    const which = select(others.map((x) => [x.id, day(x.inputs.start) + " – " + day(addDays(x.inputs.end, -1)) + " · " + time(x.computedAt)]), others[0].id);
    const out = group();
    const show = async () => {
      const c = await read("compare", { id: r.id, with: which.value });
      const value = (x, m) => x == null ? R("missingValue") : m.unit === "share" ? percent(x) : x.toLocaleString(locale(), { maximumFractionDigits: 2 }) + (m.unit ? " " + m.unit : "");
      const count = (x) => (x == null ? "" : " (n = " + x + ")");
      const name = (key) => (key.startsWith("sport:") ? key.slice(6) : label(key));
      const row = (head, a, b, d) => h("tr", {}, h("td", {}, head), [a, b, d].map((x) => h("td", { class: "n" }, x)));
      out.replaceChildren(
        ...(c.samePeriod ? [] : [text(R("otherPeriod"))]), ...(c.sameMethod ? [] : [note(R("otherMethod"))]), text(R("comparisonHint")),
        h("div", { class: "table-wrap" }, h("table", { class: "data" },
          h("thead", {}, h("tr", {}, [R("metricName"), R("was"), R("isNow"), R("difference")].map((x, k) => h("th", { class: k ? "n" : "" }, x)))),
          h("tbody", {}, c.metrics.map((m) => row(name(m.key), value(m.before, m) + count(m.nBefore), value(m.now, m) + count(m.nNow), m.unit === "share" && m.difference != null ? value(m.difference * 100, { unit: R("points") }) : value(m.difference, m)))))));
    };
    which.addEventListener("change", () => show().catch(() => out.replaceChildren(note(R("error")))));
    target.replaceChildren(field(R("compareWith"), which), out);
    await show();
  }
  function newFinding(r) {
    const comparison = box("", 250);
    const type = options(types, "observation"),
      direction = options(["higher", "lower", "similar", "mixed"], "", true),
      origin = options(bases.slice(0, 3), "calculation"),
      extra = input("", 500),
      start = input(r.inputs.from, 10, { type: "date" }),
      end = input(addDays(r.inputs.end, -1), 10, { type: "date" }),
      claim = box("", 550),
      metric = input("", 90),
      confidence = options(certainty.slice(0, 2), "limited"),
      rationale = box("", 350),
      limits = box("", 450),
      confounders = input("", 500),
      sample = input("", 10, { type: "number", min: 0 }),
      value = input("", 12, { type: "number", step: "any" }),
      unit = input("", 36);
    open(
      line(act(R("cancel"), () => detail(r.project))),
      card(
        h("h1", {}, R("addFinding")),
        text(R("noAdvice")),
        fold(R("evidence") + " · " + R(r.subject), describe(r.result)),
        field(R("claim"), claim),
        columns(field(R("type"), type), field(R("metric"), metric), field(R("confidence"), confidence)),
        columns(field(R("origin"), origin), field(R("direction"), direction)),
        field(R("rationale"), rationale),
        field(R("limitations"), limits),
        field(R("confounders"), confounders),
        field(R("comparisonNeed"), comparison),
        columns(field(R("sampleSize"), sample), field(R("value"), value), field(R("unit"), unit)),
        fold(R("evidence"), field(R("links"), extra), text(R("evidenceHint")), columns(field(R("start"), start), field(R("through"), end))),
        line(
          act(
            R("next"),
            () =>
              stage({
                action: "finding",
                project: r.project,
                type: type.value,
                claim: claim.value.trim(),
                metric: metric.value.trim(),
                comparison: comparison.value.trim(),
                confidence: confidence.value,
                rationale: rationale.value.trim(),
                limitations: limits.value.trim(),
                confounders: split(confounders.value),
                sampleSize: sample.value ? Number(sample.value) : undefined,
                value: value.value ? Number(value.value) : undefined,
                unit: unit.value.trim(),
                start: start.value,
                end: end.value ? addDays(end.value, 1) : "",
                direction: direction.value,
                origin: origin.value,
                coverage: r.result.snapshot.coverage?.share ?? undefined,
                evidence: ["run:" + r.id, ...split(extra.value)],
                method: r.inputs.definition,
                algorithm: r.inputs.algorithm,
              }),
            true,
          ),
        ),
      ),
    );
  }
  await refresh();
  root.replaceChildren(wrap);
  // From Broncontrole: a new question with the finding already attached.
  const issue = params?.get("issue");
  if (/^\d{1,9}$/.test(issue ?? "")) editQuestion(null, { domains: ["quality"], links: ["issue:" + issue] });
}
