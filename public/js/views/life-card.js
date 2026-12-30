// Noodkaart: a card to show to someone else, in their language, and the agreements the owner made with the
// care team. The first aid lines are general advice for bystanders (sources in docs/life.md).
import { h, t, get, notice, field } from "../lib.js";
import { getLang } from "../i18n.js";
import { L, act, post } from "./life.js";

const C = (key, params) => L("card." + key, params);
/** Shown to other people, so these follow the chosen card language instead of the app language. */
const CARD = {
  nl: { name: "Nederlands", title: "Ik heb diabetes", insulin: "Ik gebruik insuline.", why: "Doe ik verward, bibberig of dronken? Dan kan mijn bloedsuiker te laag zijn.",
    awake: "Ben ik wakker en kan ik slikken: geef me iets met suiker, zoals gewone frisdrank, vruchtensap of druivensuiker. Geen light.", call: "Word ik niet snel beter, of reageer ik niet: bel 112 (in de EU) of het lokale alarmnummer.",
    never: "Reageer ik niet goed: geef me niets te eten of te drinken.", contact: "Bel ook", treatment: "Behandeling", allergies: "Allergieën" },
  en: { name: "English", title: "I have diabetes", insulin: "I use insulin.", why: "Do I seem confused, shaky or drunk? My blood sugar may be too low.",
    awake: "If I am awake and can swallow: give me something sugary, such as a regular soft drink, fruit juice or glucose tablets. Not a diet drink.", call: "If I do not get better quickly, or do not respond: call 112 (in the EU) or the local emergency number.",
    never: "If I do not respond well: do not give me anything to eat or drink.", contact: "Please also call", treatment: "Treatment", allergies: "Allergies" },
  de: { name: "Deutsch", title: "Ich habe Diabetes", insulin: "Ich verwende Insulin.", why: "Wirke ich verwirrt, zittrig oder betrunken? Dann kann mein Blutzucker zu niedrig sein.",
    awake: "Wenn ich wach bin und schlucken kann: Geben Sie mir etwas Zuckerhaltiges, zum Beispiel normale Limonade, Fruchtsaft oder Traubenzucker. Nichts mit Süßstoff.", call: "Wenn es mir nicht schnell besser geht oder ich nicht reagiere: Rufen Sie 112 (in der EU) oder den örtlichen Notruf an.",
    never: "Wenn ich nicht richtig reagiere: Geben Sie mir nichts zu essen oder zu trinken.", contact: "Bitte rufen Sie auch an", treatment: "Behandlung", allergies: "Allergien" },
  fr: { name: "Français", title: "J’ai du diabète", insulin: "J’utilise de l’insuline.", why: "Je semble confus, tremblant ou ivre ? Ma glycémie est peut-être trop basse.",
    awake: "Si je suis réveillé et que je peux avaler : donnez-moi quelque chose de sucré, comme un soda normal, un jus de fruits ou du glucose. Pas de boisson light.", call: "Si je ne vais pas vite mieux, ou si je ne réagis pas : appelez le 112 (dans l’UE) ou le numéro d’urgence local.",
    never: "Si je ne réagis pas bien : ne me donnez rien à manger ni à boire.", contact: "Appelez aussi", treatment: "Traitement", allergies: "Allergies" },
  es: { name: "Español", title: "Tengo diabetes", insulin: "Uso insulina.", why: "¿Parezco confundido, tembloroso o borracho? Puede que mi azúcar en sangre esté demasiado baja.",
    awake: "Si estoy despierto y puedo tragar: deme algo con azúcar, como un refresco normal, zumo de fruta o glucosa. Nada light.", call: "Si no mejoro rápido o no respondo: llame al 112 (en la UE) o al número de emergencias local.",
    never: "Si no respondo bien: no me dé nada de comer ni de beber.", contact: "Llame también a", treatment: "Tratamiento", allergies: "Alergias" },
  it: { name: "Italiano", title: "Ho il diabete", insulin: "Uso insulina.", why: "Sembro confuso, tremante o ubriaco? La mia glicemia potrebbe essere troppo bassa.",
    awake: "Se sono sveglio e riesco a deglutire: datemi qualcosa di zuccherato, come una bibita normale, un succo di frutta o glucosio. Niente bevande light.", call: "Se non miglioro in fretta o non rispondo: chiamate il 112 (nell’UE) o il numero di emergenza locale.",
    never: "Se non rispondo bene: non datemi nulla da mangiare o da bere.", contact: "Chiamate anche", treatment: "Terapia", allergies: "Allergie" },
};
const FIELDS = [["name", 80], ["treatment", 200], ["allergies", 200], ["contactName", 80], ["contactPhone", 30]];
const AGREEMENTS = ["low", "sick", "active", "party", "trip"];

/** The card as a picture, for the photo library or lock screen: it then works without internet. */
async function cardImage(lines) {
  await document.fonts.ready;
  const W = 1080, pad = 72, canvas = document.createElement("canvas"), g = canvas.getContext("2d");
  const flow = draw => {
    let y = pad;
    for (const [text, size, weight, color, gap] of lines) {
      g.font = `${weight} ${size}px Inter, sans-serif`;
      y += gap;
      let line = "";
      const put = () => { y += size * 1.35; if (draw) { g.fillStyle = color; g.fillText(line, pad, y - size * .35); } line = ""; };
      for (const word of text.split(/\s+/)) {
        if (line && g.measureText(line + " " + word).width > W - 2 * pad) put();
        line = line ? line + " " + word : word;
      }
      put();
    }
    return y + pad;
  };
  canvas.width = W;
  canvas.height = Math.ceil(flow(false));
  g.fillStyle = "#fff"; g.fillRect(0, 0, W, canvas.height);
  g.strokeStyle = "#a3141b"; g.lineWidth = 16; g.strokeRect(8, 8, W - 16, canvas.height - 16);
  flow(true);
  return new Promise((ok, fail) => canvas.toBlob(b => b ? ok(b) : fail(new Error(C("imageFailed"))), "image/png"));
}
async function saveImage(card, lang) {
  const c = CARD[lang], f = card.fields, ink = "#102033", soft = "#405168";
  const lines = [[c.title, 84, 700, "#a3141b", 0], f.name && [f.name, 56, 700, ink, 12], card.insulin && [c.insulin, 46, 600, ink, 12], [c.why, 44, 400, ink, 16],
    ...[c.awake, c.call, c.never].map((x, i) => [`${i + 1}. ${x}`, 46, 600, ink, 22]),
    ...[[c.treatment, f.treatment], [c.allergies, f.allergies], [c.contact, [f.contactName, f.contactPhone].filter(Boolean).join(" ")]].flatMap(([k, v]) => v ? [[k, 34, 400, soft, 26], [v, 46, 600, ink, 0]] : [])].filter(Boolean);
  const file = new File([await cardImage(lines)], `noodkaart-${lang}.png`, { type: "image/png" });
  // On a phone the share sheet has "save image"; closing it is not an error.
  if (matchMedia("(pointer: coarse)").matches && navigator.canShare?.({ files: [file] })) return void await navigator.share({ files: [file] }).catch(e => { if (e.name !== "AbortError") throw e; });
  const url = URL.createObjectURL(file);
  h("a", { href: url, download: file.name }).click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export async function emergencyView(root) {
  const { card } = await get("/api/v1/life"), f = card.fields;
  let shown = getLang();
  const host = h("section", { class: "life-card" }), langs = h("div", { class: "chips no-print", role: "group", "aria-label": C("language") });
  function draw() {
    const c = CARD[shown];
    langs.replaceChildren(...Object.entries(CARD).map(([k, x]) => h("button", { type: "button", class: "chip", lang: k, "aria-pressed": String(k === shown), onclick: () => { shown = k; draw(); } }, x.name)));
    host.lang = shown;
    host.replaceChildren(h("h2", {}, c.title), f.name ? h("p", { class: "life-card-name" }, f.name) : "", card.insulin ? h("p", {}, h("strong", {}, c.insulin)) : "", h("p", {}, c.why),
      h("ol", {}, h("li", {}, c.awake), h("li", {}, c.call), h("li", {}, c.never)),
      h("dl", {}, f.treatment ? [h("dt", {}, c.treatment), h("dd", {}, f.treatment)] : null, f.allergies ? [h("dt", {}, c.allergies), h("dd", {}, f.allergies)] : null,
        f.contactName || f.contactPhone ? [h("dt", {}, c.contact), h("dd", {}, f.contactName, " ", f.contactPhone ? h("a", { href: "tel:" + f.contactPhone.replace(/[^\d+]/g, "") }, f.contactPhone) : null)] : null));
  }
  draw();
  const inputs = Object.fromEntries(FIELDS.map(([k, max]) => [k, h("input", { maxlength: max, value: f[k] ?? "", ...(k === "contactPhone" ? { type: "tel" } : {}) })]));
  const insulin = h("input", { type: "checkbox", checked: card.insulin });
  const rules = Object.fromEntries(AGREEMENTS.map(k => [k, h("textarea", { maxlength: 600, rows: 3, value: card.agreements[k] ?? "", placeholder: C("agreementHint") })]));
  const read = xs => Object.fromEntries(Object.entries(xs).map(([k, el]) => [k, el.value]));
  // Both forms belong to one record, so each saves everything that is on the screen.
  const form = (title, intro, children) => {
    const status = h("div", { role: "status" }), save = h("button", { type: "submit", class: "btn" }, t("common.save"));
    return h("form", { class: "card life-form no-print", onsubmit: async e => {
      e.preventDefault();
      save.disabled = true;
      try { await post({ action: "card", fields: read(inputs), insulin: insulin.checked, agreements: read(rules) }); await emergencyView(root); root.querySelector(".life-saved")?.append(notice(C("saved"), "ok")); }
      catch (err) { save.disabled = false; status.replaceChildren(notice(err.message || L("failed"), "error")); }
    } }, h("h2", {}, title), h("p", { class: "muted" }, intro), children, status, h("div", { class: "actions" }, save));
  };
  root.replaceChildren(h("div", { class: "page-head no-print" }, h("div", {}, h("h1", {}, t("nav.route.noodkaart")), h("p", {}, C("intro"))), h("div", { class: "toolbar" }, act(C("image"), () => saveImage(card, shown), "btn"), h("button", { type: "button", class: "btn secondary", onclick: () => print() }, C("print")))),
    h("div", { class: "life-saved no-print" }), langs, host, h("p", { class: "small muted no-print" }, C("offline")),
    h("div", { class: "life-grid" }, form(C("yours"), C("yoursIntro"), [FIELDS.map(([k]) => field(C("field." + k), inputs[k])), h("label", { class: "check" }, insulin, C("insulin"))]),
      form(C("agreements"), C("agreementsIntro"), AGREEMENTS.map(k => field(C("agreement." + k), rules[k])))));
}
