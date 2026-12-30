import { h, t, fmtDate, field, select, n, send, get, addDays } from "../lib.js";
import { getLang } from "../i18n.js";
import { profileOverview, profileFields } from "./profile-guide.js";
const L = (nl, en) => (getLang() === "nl" ? nl : en);
const labels = {
  readiness: "Ochtendcheck|Morning check-in",
  energy: "Energie|Energy",
  rested: "Uitgerust|Rested",
  stress: "Stress",
  motivation: "Zin om te sporten|Motivation",
  availableMin: "Tijd voor sport (min)|Time available (min)",
  muscle: "Spiergroep|Muscle group",
  musclePain: "Spierpijn|Muscle soreness",
  joint: "Gewricht|Joint",
  jointPain: "Gewrichtspijn|Joint pain",
  symptoms: "Ziekteverschijnselen|Symptoms",
  dayType: "Soort dag|Day type",
  rest: "Bevestigde rustdag|Confirmed rest day",
  training: "Trainingsdag|Training day",
  open: "Nog open|Undecided",
  injury: "Blessure of beperking|Injury or limitation",
  location: "Lichaamsdeel en zijde|Body part and side",
  pain: "Pijn|Pain",
  trigger: "Uitlokkende beweging|Triggering movement",
  restriction: "Beperking|Limitation",
  physio: "Afspraak met fysiotherapeut|Physiotherapy guidance",
  painFreeSince: "Klachtenvrij sinds|Pain-free since",
  resolved: "Afgesloten op|Resolved on",
  profile: "Mijn sportprofiel|My athlete profile",
  sports: "Favoriete sporten|Preferred sports",
  equipment: "Beschikbare apparatuur|Available equipment",
  availableDays: "Dagen en tijden|Days and times",
  limitations: "Randvoorwaarden|Constraints",
  aerobicGoal: "Conditiedoel of VO₂max|Fitness or VO₂max goal",
  muscleGoal: "Spiermassa en kracht|Muscle and strength goals",
  recoveryGoal: "Belastbaarheid en rust|Recovery goals",
  agreedGlucoseGoal: "Glucosedoel met behandelteam|Glucose goal agreed with care team",
  otherGoal: "Overige doelen|Other goals",
  maxHr: "Maximale hartslag (bpm)|Maximum HR (bpm)",
  thresholdHr: "Lactaatdrempel (bpm)|Threshold HR (bpm)",
  plan: "Training plannen|Plan workout",
  time: "Starttijd|Start time",
  sport: "Sport",
  intensity: "Intensiteit|Intensity",
  minutes: "Duur (min)|Duration (min)",
  goal: "Bij welk doel?|Related goal",
  proposal: "Voorgestelde training|Proposed session",
  expectedReaction: "Verwachting vooraf|Expectation",
  plannedFood: "Geplande voeding|Planned food",
  study:
    "Meedoen aan de stille proef (experiment aan en starttijd nodig)|Join hidden trial (experiment and start time required)",
  verify_sport: "Controleer de sport|Verify sport",
  manually_excluded: "Zelf uitgesloten|Manually excluded",
  insufficient_during: "Te weinig metingen tijdens de training|Sparse in-session measurements",
  missing_endpoint: "Begin- of eindwaarde ontbreekt|Missing endpoint",
  nearby_session: "Ook een training binnen 4 uur|Another session within 4h",
  ongoing: "Nog bezig|Ongoing",
  part: "Dagdeel|Time of day",
  night: "Nacht|Night",
  morning: "Ochtend|Morning",
  afternoon: "Middag|Afternoon",
  evening: "Avond|Evening",
  trend: "Trend bij start|Starting trend",
  rising: "Stijgend|Rising",
  falling: "Dalend|Falling",
  stable: "Stabiel|Stable",
  illness: "Ziekte geregistreerd|Recorded illness",
  startGlucose: "Startglucose (mmol/L)|Starting glucose (mmol/L)",
  mealAgoMin: "Sinds eten (min)|Time since food (min)",
  sleepMin: "Slaap (min)|Sleep (min)",
  insulinAgoMin: "Sinds gelogde insuline (min)|Since logged insulin (min)",
  carbsBeforeG: "Koolhydraten vooraf (g)|Carbs before (g)",
  carbsDuringG: "Koolhydraten tijdens (g)|Carbs during (g)",
  balance: "Dagelijkse bronnen gisteren (%)|Daily resources yesterday (%)",
  priorSessions: "Trainingen vorige 24 uur|Workouts in prior 24h",
  expectedDelta: "Verwachte verandering (mmol/L)|Expected change (mmol/L)",
  running: "Hardlopen|Running",
  walking: "Wandelen|Walking",
  cycling: "Fietsen|Cycling",
  mtb: "Mountainbiken|MTB",
  swimming: "Zwemmen|Swimming",
  strength: "Krachttraining|Strength training",
  crossfit: "CrossFit",
  other: "Anders|Other",
  easy: "Licht|Easy",
  moderate: "Matig|Moderate",
  hard: "Zwaar|Hard",
  low: "Licht|Low",
  high: "Zwaar|High",
  review: "Controleer sport|Review sport",
  exclude: "Buiten vergelijkingen laten|Exclude from comparisons",
  feedback: "Training evalueren|Review training",
  status: "Uitvoering|Execution",
  done: "Volgens plan|As planned",
  changed: "Aangepast|Changed",
  skipped: "Overgeslagen|Skipped",
  independent: "Zonder plan|Unplanned",
  reason: "Waarom anders?|Reason for change",
  classification: "Sport voor vergelijkingen|Sport for comparisons",
  snack: "Sportsnack vooraf?|Pre-workout snack?",
  yes: "Ja|Yes",
  no: "Nee|No",
  rpe: "Ervaren zwaarte (RPE)|Perceived exertion (RPE)",
  painDuring: "Pijn tijdens|Pain during",
  painAfter: "Pijn erna|Pain after",
  feeling: "Hoe voelde je je achteraf?|Feeling afterwards",
  reaction: "Glucose vergeleken met verwachting|Glucose vs expectation",
  as_expected: "Zoals verwacht|As expected",
  lower: "Lager|Lower",
  higher: "Hoger|Higher",
  unclear: "Niet duidelijk|Unclear",
  nextPain: "Pijn volgende ochtend|Pain next morning",
  nextRecovery: "Herstel volgende ochtend|Recovery next morning",
  afterthought: "Wat onthouden voor later?|What to remember",
  exercise: "Oefening|Exercise",
  sets: "Sets",
  reps: "Herhalingen per set|Reps per set",
  kg: "Gewicht per herhaling (kg)|Weight per rep (kg)",
  body: "Lichaam en lab|Body and lab",
  weightKg: "Gewicht (kg)|Weight (kg)",
  waistCm: "Middelomtrek (cm)|Waist (cm)",
  fatPct: "Vetpercentage|Body fat (%)",
  muscleKg: "Geschatte spiermassa (kg)|Estimated muscle mass (kg)",
  systolic: "Bovendruk (mmHg)|Systolic (mmHg)",
  diastolic: "Onderdruk (mmHg)|Diastolic (mmHg)",
  hba1cMmolMol: "HbA1c (mmol/mol)",
  waterMl: "Gedronken (ml)|Fluids (ml)",
  origin: "Bron of laboratorium|Source or laboratory",
};
const txt = (k) => {
  const [nl, en] = (labels[k] ?? k).split("|");
  return L(nl, en ?? nl);
};
const small = (...s) => h("p", { class: "small muted" }, ...s);
const button = (name, onclick, cls = "secondary") =>
  h("button", { type: "button", class: "btn " + cls, onclick }, name);
const row = (...s) => h("div", { class: "coach-row" }, ...s);
const value = (x) => (x == null ? "—" : n(x, Number.isInteger(x) ? 0 : 1));
const box = (title, ...s) => h("details", { class: "card" }, h("summary", {}, title), ...s);
const required = {
  injury: ["location"],
  plan: ["sport", "minutes"],
  strength: ["exercise", "muscle", "sets", "reps", "kg"],
};
const record = (d, kind) => d.athlete.records.filter((r) => r.kind === kind);
const fmt = (w) => fmtDate(w.date) + " · " + w.sport + " · " + value(w.durationMin) + " min";

function linkedBody(brief, showProfile = false, inEditor = false) {
  const profile = brief.bodyProfile;
  if (!profile) return null;
  const rows = brief.recentMeasurements ?? [];
  const metrics = [
    ["weightKg", L("Gewicht", "Weight"), "kg"],
    ["fatPct", L("Vet", "Body fat"), "%"],
    ["muscleKg", L("Spiermassa", "Muscle mass"), "kg"],
  ].map(([key, label, unit]) => ({
    key,
    label,
    unit,
    measurement: rows.find((r) => r.ref === profile.latestRefs?.[key]),
  }));
  const sources = [...new Set(metrics.map((m) => m.measurement).filter(Boolean))];
  const info = [
    profile.heightCm != null ? L("Lengte ", "Height ") + value(profile.heightCm) + " cm" : null,
    profile.targetWeightKg != null
      ? L("Streefgewicht ", "Target weight ") + value(profile.targetWeightKg) + " kg"
      : null,
  ].filter(Boolean);
  if (!sources.length && !(showProfile && info.length)) return null;
  return h(
    "div",
    { class: "coach-entry coach-body" },
    row(
      h("b", {}, L("Lichaam", "Body")),
      inEditor
        ? small(L("Automatisch gekoppeld", "Linked automatically"))
        : h("a", { href: "#/lichaam" }, L("Bekijk metingen", "View measurements")),
    ),
    showProfile && info.length ? small(info.join(" · ")) : null,
    sources.length
      ? h(
          "div",
          { class: "athlete-stats" },
          metrics.map(({ key, label, unit, measurement: m }) =>
            h(
              "div",
              {},
              h("span", { class: "small muted" }, label),
              h("strong", {}, m ? value(m[key]) : "—", m ? h("span", { class: "small" }, " " + unit) : null),
              m?.derived?.includes(key) ? h("span", { class: "small muted" }, L("Berekend", "Calculated")) : null,
            ),
          ),
        )
      : null,
    sources.map((m) => {
      const labels = metrics.filter((x) => x.measurement === m).map((x) => x.label);
      const stamp = fmtDate(m.date, false) + " " + m.date.slice(0, 4) + (m.time ? " · " + m.time : "");
      const source =
        m.origin || (m.source === "journal" ? L("Logboek", "Logbook") : L("Lichaam en lab", "Body and lab"));
      return small(
        sources.length > 1
          ? labels[0] + (labels.length > 1 ? L(" en ", " and ") + labels[1].toLowerCase() : "") + " · "
          : "",
        stamp,
        " · ",
        source,
      );
    }),
    sources.length > 1
      ? small(
          L(
            "Vergelijk vet en spiermassa alleen bij metingen op dezelfde weegschaal.",
            "Compare fat and muscle only on the same scale.",
          ),
        )
      : null,
  );
}
const facts = (kind, values) =>
  Object.entries(values)
    .map(([k, v]) => txt(k) + " " + (typeof v === "number" ? value(v) : Array.isArray(kind?.[k]) ? txt(v) : v))
    .join(" · ");
function rating(label, key, rule, current) {
  const input = h("input", { type: "hidden", name: key, value: current ?? "" });
  const options = h("div", { class: "coach-rating", role: "group", "aria-label": label });
  function sync() {
    for (const b of options.children) b.setAttribute("aria-pressed", String(input.value === b.textContent));
  }
  for (let i = rule[0]; i <= rule[1]; i++)
    options.append(
      h(
        "button",
        {
          type: "button",
          onclick: () => {
            input.value = input.value === String(i) ? "" : String(i);
            sync();
          },
        },
        String(i),
      ),
    );
  sync();
  return { input, el: h("div", {}, h("b", {}, label), options, input) };
}
export function editAthlete(d, kind, old, refresh, editor, workout = null, planned = null, focus = null) {
  const a = d.athlete,
    schema = a.forms[kind],
    values = old?.values ?? {};
  const date = old?.date ?? workout?.date ?? (planned && planned.date <= d.today ? planned.date : d.date);
  editor(txt(kind), old, "record", refresh, (wrap) => {
    const start = h("input", {
      type: "date",
      name: "date",
      value: date,
      max: kind === "plan" ? null : d.today,
      required: true,
    });
    const activity = select(
      [["", "–"], ...d.workouts.map((w) => [w.id, fmt(w)])],
      old?.activityId ?? workout?.id ?? "",
      { name: "activityId" },
    );
    const plan = select(
      [
        ["", "–"],
        ...a.plans.map((p) => [
          p.id,
          fmtDate(p.date) + " · " + txt(p.values.sport) + " · " + p.values.minutes + " min",
        ]),
      ],
      old?.planId ?? planned?.id ?? "",
      { name: "planId" },
    );
    activity.addEventListener("change", () => {
      const w = d.workouts.find((w) => w.id === Number(activity.value));
      if (w) start.value = w.date;
    });
    const dateField = field(kind === "injury" ? L("Begindatum", "Onset date") : L("Datum", "Date"), start);
    if (kind !== "profile") wrap.append(dateField);
    if (kind === "feedback" || kind === "strength")
      wrap.append(field(L("Geregistreerde training", "Recorded training"), activity));
    if (kind === "feedback")
      wrap.append(
        field(L("Planning", "Plan"), plan),
        small(
          L(
            "Koppel een training of kies een overgeslagen plan. Je horlogegegevens blijven ongewijzigd.",
            "Link a workout or mark a plan skipped. Your watch data stays intact.",
          ),
        ),
      );
    if (kind === "readiness")
      wrap.append(
        small(
          L(
            "1 is heel weinig, 10 is heel veel. Tik nogmaals om te wissen.",
            "1 is very little, 10 is a lot. Tap again to clear.",
          ),
        ),
      );
    if (kind === "body")
      wrap.append(
        small(
          L(
            "Wegingen uit Lichaam zijn al gekoppeld. Vul hier alleen nieuwe metingen in en voer bloeddruk als paar in.",
            "Weighings from Body are linked automatically. Only add new measurements here. Enter blood pressure as a pair.",
          ),
        ),
      );
    if (kind === "strength")
      wrap.append(
        small(
          L(
            "Voeg per oefening een regel toe. Bij ander gewicht of andere herhalingen voeg je een nieuwe regel toe. Gebruik 0 kg voor lichaamsgewicht.",
            "Add a row for each set group. Use 0 kg for bodyweight.",
          ),
        ),
      );
    if (kind === "plan")
      wrap.append(
        small(
          L(
            "De stille proef vergelijkt achteraf met je gemeten waarden. Geef een starttijd op en koppel je training na afloop. Er verschijnt geen glucoseadvies.",
            "The hidden trial compares outcomes after your workout. Provide a start time and link the workout afterwards. No glucose advice.",
          ),
        ),
      );
    const inputs = {};
    let area = wrap;
    for (const [key, rule] of Object.entries(schema)) {
      const title = txt(key);
      const v = values[key] ?? "";
      const must = required[kind]?.includes(key);
      if (
        (key === "muscle" && kind === "readiness") ||
        key === "nextPain" ||
        (key === "location" && kind === "feedback")
      ) {
        const next = key === "nextPain";
        area = h(
          "details",
          { open: !!old },
          h(
            "summary",
            {},
            next
              ? L("Volgende ochtend", "Next morning")
              : L("Pijn en klachten", "Pain and symptoms"),
          ),
        );
        wrap.append(area);
        if (next && date >= d.today) area.append(small(L("Vanaf morgen in te vullen", "Available tomorrow")));
      }
      if (["dayType", "feeling", "afterthought"].includes(key)) area = wrap;
      if (Array.isArray(rule) && typeof rule[0] === "number" && rule[1] === 10) {
        const { input, el } = rating(title, key, rule, v);
        if (key === "nextPain" || key === "nextRecovery") {
          function update() {
            for (const b of el.querySelectorAll("button")) b.disabled = start.value >= d.today;
          }
          update();
          start.addEventListener("change", update);
          activity.addEventListener("change", update);
        }
        area.append(el);
        inputs[key] = input;
      } else {
        const input = Array.isArray(rule)
          ? typeof rule[0] === "number"
            ? h("input", {
                type: "number",
                inputmode: rule[2] < 1 ? "decimal" : "numeric",
                min: rule[0],
                max: rule[1],
                step: rule[2],
                name: key,
                value: v,
                required: must,
              })
            : select([["", "–"], ...rule.map((k) => [k, txt(k)])], v, { name: key, required: must })
          : h("input", {
              type: rule,
              name: key,
              value: v,
              maxlength: 300,
              required: must,
              max: rule === "date" ? d.today : null,
            });
        inputs[key] = input;
        if (kind !== "profile") area.append(field(title + (must ? " *" : ""), input));
      }
    }
    if (kind === "profile")
      profileFields(wrap, inputs, a.brief.profileProgress, txt, dateField, linkedBody(a.brief, true, true), focus);
    return () => ({
      kind,
      date: start.value,
      activityId: Number(activity.value) || null,
      planId: Number(plan.value) || null,
      values: Object.fromEntries(
        Object.entries(inputs)
          .filter(([, el]) => el.value !== "")
          .map(([k, el]) => [k, typeof schema[k][0] === "number" ? Number(el.value) : el.value]),
      ),
    });
  });
}

export function athleteView(d, refresh, editor, reviewActions) {
  const a = d.athlete,
    b = a.brief,
    night = b.recovery,
    load = b.priorDayLoad;
  const edit = (k, r, w, p) => editAthlete(d, k, r, refresh, editor, w, p);
  const check = record(d, "readiness").find((r) => r.date === d.date),
    profile = record(d, "profile").at(-1);
  const before = d.date <= d.today;
  const score = (label, x, ref) =>
    h(
      "div",
      {},
      h("small", {}, label),
      h("strong", {}, value(x)),
      h(
        "small",
        {},
        ref.median == null ? L("Nog geen basis", "No baseline") : L("Mediaan ", "Median ") + value(ref.median),
        " · n=",
        String(ref.n),
      ),
    );
  const details = (k) =>
    record(d, k).map((r) => {
      const strength = a.strength.find((e) => e.ref === "strength:" + r.id);
      return h(
        "div",
        { class: "coach-entry" },
        row(
          h("b", {}, fmtDate(r.date)),
          button(L("Aanpassen", "Edit"), () => edit(k, r)),
        ),
        small(facts(a.forms[k], r.values)),
        strength
          ? small(
              value(strength.volumeKg),
              " kg · ",
              value(strength.muscleSetsLast7d),
              " ",
              L("sets deze spiergroep", "sets for muscle group"),
              " · ",
              L("Zwaarste gewicht deze week ", "Max weight this week "),
              value(strength.maxKgWithinSelection),
              " kg",
            )
          : null,
        k === "plan" && r.date <= d.today && !record(d, "feedback").some((f) => f.planId === r.id)
          ? button(L("Uitvoering vastleggen", "Record result"), () => edit("feedback", null, null, r))
          : null,
      );
    });
  const available = (k) => before || k === "plan";
  const action = (k) => (available(k) ? button("+ " + txt(k), () => edit(k)) : null);
  const review = [...b.priorWeek, ...b.todaySessions].filter((w) => w.needsReview);
  const day = h(
    "section",
    { class: "card coach-daily athlete-day" },
    row(
      h("h2", {}, L("Dagstart", "Daily briefing")),
      before ? button((check ? "✓ " : "") + txt("readiness"), () => edit("readiness", check), "") : action("plan"),
    ),
    check
      ? small(facts(a.forms.readiness, check.values))
      : before
        ? small(
            L("Hoe voel je je en hoeveel tijd heb je vandaag?", "How do you feel and how much time do you have today?"),
          )
        : null,
    before
      ? h(
          "div",
          { class: "athlete-stats" },
          score(L("Slaap · min", "Sleep · min"), night?.sleepMin, b.personal28d.sleepMin),
          score("HRV · ms", night?.nightHrvMs, b.personal28d.nightHrvMs),
          score(L("Nachtpols · bpm", "Night HR · bpm"), night?.nightHr, b.personal28d.nightHr),
        )
      : null,
    before
      ? h(
          "details", {},
          h("summary", {}, L("Hoe lees ik mijn dagstart?", "How do I read my briefing?")),
          small(L(
            "Je horloge schat de slaapduur in minuten en je hartslag tijdens de nacht in slagen per minuut (bpm). HRV geeft de variatie in de tijd tussen hartslagen weer, in milliseconden.",
            "Your watch estimates sleep in minutes and heart rate at night in beats per minute (bpm). HRV describes variation in the time between beats, in milliseconds.",
          )),
          small(L(
            "De mediaan is de middelste waarde als je alle metingen op volgorde zet. Bij n=12 zijn er 12 dagen met gegevens in de voorgaande 28 dagen. Vanaf 7 dagen zie je een vergelijking.",
            "The median is the middle value when sorted. For example, n=12 means data on 12 of the previous 28 days. Comparisons start at seven days.",
          )),
          small(L(
            "Je ochtendcheck is voor vandaag. Vul bijvoorbeeld 20 minuten in als je minder tijd hebt dan normaal. Je vaste beschikbaarheid in het sportprofiel blijft gelijk.",
            "The morning check-in is for today. Enter 20 minutes if you have less time than usual. Your regular availability in the profile stays the same.",
          )),
        )
      : null,
    before ? linkedBody(b) : null,
    b.activeInjuries.length
      ? h(
          "p",
          {},
          h("b", {}, L("Aandachtspunten", "Active limitations")),
          " · ",
          b.activeInjuries.map((i) => [i.location, i.restriction].filter(Boolean).join(" – ")).join(", "),
        )
      : null,
    b.planned.map((p) =>
      row(
        h("b", {}, p.time ?? "", " ", txt(p.sport), " · ", value(p.minutes), " min"),
        p.fitsTime === false ? small(L("Langer dan je beschikbare tijd", "Exceeds available time")) : null,
      ),
    ),
    review.map((w) =>
      row(
        small(
          fmtDate(w.date),
          " · ",
          w.sourceSport,
          " · ",
          L("Lage snelheid en vooral zone 1", "Low speed and mostly zone 1"),
        ),
        h("a", { href: "#/coach?workout=" + w.ref.split(":")[1] }, txt("review")),
      ),
    ),
  );
  const personal = box(
    L("Profiel, blessures en metingen", "Profile, injuries and measurements"),
    profile ? small(facts(a.forms.profile, profile.values)) : null,
    linkedBody(b, true),
    row(before ? button(txt("profile"), () => edit("profile", profile)) : null, action("injury"), action("body")),
    details("injury"),
    details("body"),
  );
  const calendar = box(
    L("Planning en evaluaties", "Plans and reviews"),
    row(action("plan"), action("feedback")),
    details("plan"),
    details("feedback"),
  );
  const strength = box(
    L("Kracht en spiergroepen", "Strength and muscles"),
    small(
      L(
        "Sets en herhalingen per oefening. Alleen het opgegeven extra gewicht telt mee in het volume.",
        "Sets and reps by exercise. Only reported external weight counts towards volume.",
      ),
    ),
    h("p", {}, h("a", { class: "btn secondary small", href: "#/kracht" }, L("Programma en training starten", "Programme and start training"))),
    action("strength"),
    details("strength"),
  );
  const history = box(
    L("Belasting en herstel", "Training load and recovery"),
    small(
      L(
        "Tot gisteren, in gewogen zoneminuten per dag. Dit is een schatting op basis van geregistreerde trainingen.",
        "Through yesterday, in weighted zone minutes per day. Estimated from recorded workouts.",
      ),
    ),
    row(h("b", {}, L("Recente belasting · 7 dagen (ATL)", "Recent load · 7 days (ATL)")), value(load.atl7)),
    row(h("b", {}, L("Langere belasting · 42 dagen (CTL)", "Longer load · 42 days (CTL)")), value(load.ctl42)),
    row(h("b", {}, L("Trainingsbalans (TSB)", "Training balance (TSB)")), value(load.tsbToday)),
    row(
      txt("minutes") + " · 7 d",
      value(load.minutes7d) + " / " + value(load.previous7d) + " " + L("vorige 7 dagen", "previous 7 days"),
    ),
    row(L("Zware dagen op rij", "Consecutive hard days"), value(load.hardDays)),
    small(
      L(
        "Tien minuten in zone 2 tellen als 20 zoneminuten. De balans is de langere min de recente belasting. Bij 40 en 50 is de balans dus −10. Een streepje betekent dat er te weinig gegevens zijn.",
        "Ten minutes in zone 2 count as 20 zone minutes. Balance is longer load minus recent load. With 40 and 50 that gives −10. A dash means there is not enough data.",
      ),
    ),
    small(L(
      "RPE is hoe zwaar je de training zelf vond. Bij 30 minuten met een zwaarte van 6 op 10 is RPE × minuten gelijk aan 180. Deze aparte maat bepaalt de balans niet.",
      "RPE is how hard the workout felt. For 30 minutes at 6 out of 10, RPE × minutes is 180. This separate measure does not determine the balance.",
    )),
    small(
      L(
        "Horlogedagen zonder geregistreerde training in de laatste 42 dagen",
        "Tracked days without recorded workouts in the past 42 days",
      ),
      " · ",
      value(load.watchOnlyDays42),
    ),
    small(
      L(
        "Dagelijkse bronnen van Suunto (je energie), daggemiddelde op een schaal van 0 tot 100%. De weging en nauwkeurigheid zijn onbekend.",
        "Suunto daily resources (your energy), daily mean on a 0 to 100% scale. Weighting and accuracy unknown.",
      ),
      " · ",
      value(night?.balance),
      " %",
    ),
    a.sessions.map((w) =>
      h(
        "div",
        { class: "coach-entry" },
        row(
          h("b", {}, fmtDate(w.date), " · ", txt(w.sport)),
          value(w.zoneLoad) + " " + L("zoneminuten", "zone minutes"),
        ),
        small(
          L("Laag / midden / hoog", "Low / moderate / high"),
          " · ",
          [w.lowMin, w.middleMin, w.highMin].map(value).join(" / "),
          " min · RPE × min ",
          value(w.sessionRpeLoad),
        ),
      ),
    ),
  );
  const openProfile = (key) => editAthlete(d, "profile", profile, refresh, editor, null, null, key);
  return { day, profile: profileOverview(d, openProfile, reviewActions), more: [calendar, history, exerciseView(d), strength, personal] };
}
export function athleteShare(d, refresh) {
  const on = d.athlete.shared,
    msg = L(
      "Je volledige ChatGPT-koppeling kan ook je sportprofiel, beperkingen, blessures, check-ins, planning, trainingsevaluaties, kracht, lichaams- en labwaarden lezen. Opslaan via de chat staat hier los van.",
      "Full ChatGPT access includes your sports profile, injuries, limitations, check-ins, training plans, reviews, strength, body and lab data. Chat editing is a separate choice.",
    );
  const error = h("div", { role: "alert" });
  const btn = button(
    on
      ? L("Uitgebreid delen uitzetten", "Disable extended sharing")
      : L("Sportprofiel en metingen delen", "Share profile and measurements"),
    async () => {
      if (!on && !confirm(msg)) return;
      btn.disabled = true;
      try {
        await send("POST", "/api/v1/coach", { action: "shareAthlete", enabled: !on });
        refresh();
      } catch {
        btn.disabled = false;
        error.textContent = t("coach.failed");
      }
    },
  );
  return d.shared
    ? h(
        "div",
        { class: "coach-entry" },
        h(
          "b",
          {},
          L("Uitgebreide coachgegevens", "Extended coaching data"),
          " · ",
          on ? L("Gedeeld", "Shared") : L("Privé", "Private"),
        ),
        small(msg),
        btn,
        error,
      )
    : null;
}
function exerciseView(d) {
  const output = h("div", { class: "coach-fields", "aria-live": "polite" });
  const card = box(L("Sport en glucose · 90 dagen", "Exercise and glucose · 90 days"), output);
  let loading = false;
  card.addEventListener("toggle", async () => {
    if (!card.open || loading) return;
    loading = true;
    output.textContent = L("Trainingen vergelijken…", "Comparing workouts…");
    try {
      const result = await get("/api/v1/coach?exercise=1&date=" + d.date);
      const sport = select(
        [
          ["", L("Kies sport", "Choose sport")],
          ...[...new Set(result.sessions.map((x) => x.sport))].map((k) => [k, txt(k)]),
        ],
        "",
      );
      const duration = h("input", { type: "number", min: 1, max: 1440, placeholder: "30" });
      const results = h("div", { class: "coach-fields" });
      const more = h(
        "details",
        {},
        h("summary", {}, L("Meer filters", "More filters")),
        small(
          L(
            "Ontbrekende gegevens tellen niet mee bij een actief filter. Tijd sinds eten gaat tot 6 uur terug, insuline tot 24 uur.",
            "Active filters require known values. Food covers the past 6h and insulin the past 24h.",
          ),
        ),
      );
      const match = [];
      for (const [k, options] of Object.entries({
        intensity: ["low", "moderate", "high"],
        part: ["morning", "afternoon", "evening", "night"],
        trend: ["rising", "stable", "falling"],
        snack: ["yes", "no"],
        illness: ["yes", "no"],
      })) {
        const control = select([["", "–"], ...options.map((x) => [x, txt(x)])], "");
        more.append(field(txt(k), control));
        match.push((s) => !control.value || s[k] === control.value);
      }
      for (const [k, tol] of Object.entries(result.matchTolerance)) {
        const input = h("input", { type: "number", min: 0, step: "any", inputmode: "decimal" });
        more.append(field(txt(k) + (tol ? " ±" + value(tol) : ""), input));
        match.push((s) => !input.value || (s[k] != null && Math.abs(Number(input.value) - s[k]) <= tol));
      }
      more.addEventListener("input", render);
      more.addEventListener("change", render);
      function render() {
        const list = result.sessions.filter(
          (e) =>
            e.sport === sport.value &&
            match.every((check) => check(e.session)) &&
            (!duration.value ||
              Math.abs(e.session.durationMin - Number(duration.value)) <= Math.max(5, Number(duration.value) * 0.25)),
        );
        const usable = list.filter((r) => r.session.eligible).map((r) => r.session);
        const med = (rows) => {
          const a = rows.map((s) => s.change).sort((a, b) => a - b),
            i = Math.floor(a.length / 2);
          return a.length ? value((a[i] + a[a.length - 1 - i]) / 2) : "—";
        };
        const snack = usable.filter((s) => s.snack === "yes"),
          none = usable.filter((s) => s.snack === "no");
        if (!sport.value) {
          results.replaceChildren();
          return;
        }
        const scores = result.validation.filter((v) => v.context === sport.value);
        const trial = scores[0]?.personalSessionModel;
        results.replaceChildren(
          h("b", {}, L("Vergelijkbaar", "Comparable"), " · ", String(usable.length), " / ", String(list.length)),
          small(L("Mediane verandering", "Median change"), " · ", med(usable), " mmol/L"),
          usable.length > 1
            ? small(
                L("Spreiding", "Range"),
                " · ",
                value(Math.min(...usable.map((s) => s.change))),
                " – ",
                value(Math.max(...usable.map((s) => s.change))),
                " mmol/L",
              )
            : "",
          usable.length < 3
            ? small(
                L("Te weinig vergelijkbare sessies voor een patroon.", "Too few comparable sessions for a pattern."),
              )
            : "",
          small(
            L("Met sportsnack", "With snack"),
            " (",
            String(snack.length),
            ") ",
            med(snack),
            " · ",
            L("Zonder", "Without"),
            " (",
            String(none.length),
            ") ",
            med(none),
            " mmol/L",
          ),
          small(
            L(
              "Onbekende voeding telt in geen van beide groepen mee. Andere omstandigheden kunnen verschillen.",
              "Unreported snacks are excluded from both groups. Other factors may vary.",
            ),
          ),
          small(
            L("Proef voor deze sport · alle 90 dagen", "Sport trial · full 90 days"),
            " · n=",
            String(trial?.heldOut ?? 0),
            " · ",
            L(
              "Geen toekomstwaarde. Een aparte liveproef blijft nodig.",
              "No future estimate. A prospective trial is required.",
            ),
          ),
          scores[0]?.prospectiveStudy
            ? small(
                L("Stille proef", "Hidden trial"),
                " · ",
                String(scores[0].prospectiveStudy.scored),
                " / ",
                String(scores[0].prospectiveStudy.attempts),
                " · ",
                L("gemiddelde fout ", "mean error "),
                value(scores[0].prospectiveStudy.mae),
                " mmol/L",
              )
            : "",
          ...scores.map((v) =>
            small(
              v.horizonMin +
                " min · n=" +
                v.n +
                " · " +
                L("gemiddelde fout ", "mean error ") +
                value(v.mae) +
                " mmol/L",
            ),
          ),
          ...list.map(({ session: s }) =>
            h(
              "div",
              { class: "coach-entry" },
              row(
                h(
                  "a",
                  { href: "#/trainingen?id=" + s.ref.split(":")[1] },
                  fmtDate(s.date),
                  " · ",
                  value(s.durationMin),
                  " min",
                ),
                s.eligible ? value(s.change) + " mmol/L" : L("Buiten vergelijking", "Excluded"),
              ),
              s.exclusions?.length ? small(s.exclusions.map(txt).join(" · ")) : null,
              small(
                L("Tijdens", "During"),
                " · ",
                value(s.detailN),
                " ",
                L("detailmetingen", "detail readings"),
                " · ",
                value(s.quarterN),
                " ",
                L("kwartiermetingen", "quarter readings"),
                " (",
                value(100 * s.quarterCoverage),
                "%)",
              ),
              small(
                L("Gebruikt", "Used"),
                " · ",
                s.sourceResolution === "detail" ? L("Detail", "Detail") : L("Kwartier", "Quarter"),
                " · ",
                value(100 * s.duringCoverage),
                "% · ",
                L("laagste binnen 24 uur erna", "lowest in following 24h"),
                " ",
                value(s.low24h),
                " mmol/L",
              ),
            ),
          ),
        );
      }
      sport.addEventListener("change", render);
      duration.addEventListener("input", render);
      output.replaceChildren(
        small(
          L(
            "Alleen voldoende gemeten trainingen zonder andere sessie binnen vier uur tellen mee. Historische verschillen zijn geen voorspelling.",
            "Only sufficiently observed workouts without other sessions within four hours count. Historical differences are not forecasts.",
          ),
        ),
        field("Sport", sport),
        field(txt("minutes"), duration),
        more,
        results,
      );
      if (!result.sessions.length)
        output.replaceChildren(small(L("Geen trainingen in deze periode.", "No workouts in this period.")));
    } catch {
      loading = false;
      output.textContent = t("coach.failed");
    }
  });
  return card;
}
