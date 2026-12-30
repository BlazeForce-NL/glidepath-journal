// Text, a photo or both -> an estimated meal, inside Snel loggen. Built for one hand on a phone:
// one photo button, one text field, one button to estimate, one compact list to check.
// The full meal assistant stays available for recipes, batches and detailed editing.
//
// Privacy: the photo is scaled and re-encoded on a canvas (no file name, EXIF or location).
// It only leaves the device when the person taps "Schat" with an AI provider configured, and
// that is said right under the button. Keeping it with the meal is a separate, visible choice.
// Nothing here advises insulin: it only adds up carbohydrates from the NEVO table.
import { h, get, send, field, select, n, numCalc, notice, t } from "../lib.js";
import { fold, setCatalogue } from "../combobox.js";
import { loadCatalogue } from "../food-catalogue.js";
import { canvasJpeg } from "../jpeg-clean.js";
import { missingField } from "../meal-review.js";
import { fromAi, fromText } from "../meal-snap-rows.js";
import { invalidateRef } from "../ref.js";
import { loadProfile } from "./portion-profile.js";

const S = (key, params) => t("today.quick.snap." + key, params);
const PROVIDERS = { openai: "OpenAI", anthropic: "Claude" };
const MAX_SIDE = 960;

/** Which provider to use, or null for text-only estimates on this device. */
async function chooseProvider() {
  try {
    const [settings, ai] = await Promise.all([get("/api/v1/settings"), get("/api/v1/meal-ai")]);
    const prefs = settings.mealAssistant ?? {};
    const ids = (ai.providers ?? []).map((p) => p.id).filter((id) => PROVIDERS[id]);
    if (!ids.length || (prefs.provider && !ids.includes(prefs.provider))) return { provider: null, prefs };
    return { provider: ids.includes(prefs.provider) ? prefs.provider : ids[0], prefs };
  } catch {
    return { provider: null, prefs: {} };
  }
}

/** Draw the chosen image on a canvas, at most 960 px on its longest side. */
async function toCanvas(file) {
  if (!file || !/^image\//.test(file.type || "image/") || file.size > 25 * 1024 * 1024) throw new Error(S("photoType"));
  const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" }).catch(() => createImageBitmap(file));
  try {
    if (Math.min(bitmap.width, bitmap.height) < 64) throw new Error(S("photoType"));
    const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
    const canvas = h("canvas", { class: "snap-photo", "aria-label": S("photoAlt") });
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    return canvas;
  } finally { bitmap.close?.(); }
}

function jpeg(canvas) {
  if (!canvas) return null;
  for (const q of [0.8, 0.65, 0.5]) {
    const data = canvasJpeg(canvas, q);
    if (!data) return null;
    if (data.length <= 1000000) return data;
  }
  return null;
}

/**
 * @param onChange called when the snap result appears or disappears (the quick log hides the
 *   meal chips while a result is shown)
 * @param meals current meal list, to keep new names unique
 * @param words text to start with (from Vertel het)
 */
export function mealSnap(onChange = () => {}, meals = [], words = "") {
  const setup = chooseProvider();
  const profile = loadProfile();
  let canvas = null;
  let data = null;
  let result = null; // { name, rows, optional }
  let generation = 0;

  const picker = h("input", { type: "file", accept: "image/*", hidden: true, "aria-hidden": "true", tabindex: "-1" });
  const photoBtn = h("button", { type: "button", class: "btn secondary snap-photo-btn" }, S("addPhoto"));
  const thumb = h("div", { class: "snap-thumb", hidden: true });
  const text = h("input", { type: "text", maxlength: 240, autocomplete: "off", enterkeyhint: "go", value: words,
    placeholder: S("textPlaceholder"), "aria-label": S("textLabel") });
  const go = h("button", { type: "button", class: "btn snap-go", disabled: true }, S("estimate"));
  const disclosure = h("p", { class: "small muted snap-note" });
  const state = h("div", { role: "status", class: "snap-state" });
  const input = h("div", { class: "snap-input" },
    h("div", { class: "snap-row" }, photoBtn, thumb), picker,
    field(S("textLabel"), text), go, disclosure, state);
  const review = h("div", { class: "snap-review", hidden: true });
  const heading = h("h3", { class: "snap-title", tabindex: "-1" }, S("title"));
  const box = h("section", { class: "snap", "aria-label": S("title") }, heading, input, review);

  const disclose = () => setup.then(({ provider }) => {
    go.disabled=false;
    disclosure.textContent = provider ? S(canvas ? "sendsTo" : "sendsText", { provider: PROVIDERS[provider] }) : S("localOnly");
  });
  disclose();

  photoBtn.addEventListener("click", () => picker.click());
  picker.addEventListener("change", async () => {
    const file = picker.files?.[0];
    picker.value = "";
    if (!file) return;
    state.replaceChildren(S("openingPhoto"));
    try {
      canvas = await toCanvas(file);
      const remove = h("button", { type: "button", class: "btn ghost small", "aria-label": S("removePhoto") }, "×");
      remove.addEventListener("click", () => { canvas = null; thumb.hidden = true; thumb.replaceChildren(); photoBtn.textContent = S("addPhoto"); disclose(); });
      thumb.replaceChildren(canvas, remove);
      thumb.hidden = false;
      photoBtn.textContent = S("otherPhoto");
      disclose();
      state.replaceChildren();
      text.focus();
    } catch (e) {
      state.replaceChildren(notice(e.message || S("photoType"), "error"));
    }
  });
  text.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.isComposing) { e.preventDefault(); go.click(); }
  });

  go.addEventListener("click", async () => {
    const words = text.value.trim();
    if (!words && !canvas) { state.replaceChildren(notice(S("needInput"), "error")); text.focus(); return; }
    const photo = canvas;
    const mine = ++generation;
    go.disabled = photoBtn.disabled = true;
    go.textContent = S("working");
    state.replaceChildren();
    try {
      data ??= await loadCatalogue();
      const { provider } = await setup;
      let rows, optional = [], title = words, fallback = "";
      if (provider) {
        let answer = null, textOnly = !photo;
        try {
          answer = await askAi(provider, words, photo);
        } catch (e) {
          if (mine !== generation) return;
          if (!words) throw e;
          // The photo could not go along: still let the AI estimate from the words alone.
          if (photo && e.code !== "ai_limit" && e.code !== "ai_key" && e.code !== "ai_disabled") {
            try {
              answer = await askAi(provider, words, null);
              textOnly = true;
              fallback = S("photoSkipped");
            } catch { /* fall through to the local estimate */ }
          }
          if (!answer) fallback = S("aiFailed", { reason: e.message });
        }
        if (mine !== generation) return;
        if (answer) {
          const draft = fromAi(answer, data, textOnly ? words : "");
          ({ rows, optional } = draft);
          const reason = draft.inferred ? S("recipeEstimate") : draft.weighed ? S("weighed") : "";
          fallback = [fallback, reason].filter(Boolean).join(" ");
          title = words || answer.title;
        }
      } else if (!words) throw new Error(S("needTextLocal"));
      rows ??= fromText(words, data);
      if (!rows.length) throw new Error(fallback || S("nothingFound"));
      showReview(title, rows, optional, fallback);
    } catch (e) {
      if (mine === generation) state.replaceChildren(notice(e.message || S("failed"), "error"));
    } finally {
      if (mine === generation) { go.disabled = photoBtn.disabled = false; go.textContent = S("estimate"); }
    }
  });

  async function askAi(provider, words, image) {
    const photoData = image ? jpeg(image) : null;
    if (image && !photoData) throw new Error(S("photoTooBig"));
    let diameter = 26;
    if (photoData) {
      const p = await profile;
      const plate = p.vessels?.find((v) => v.preferred && v.kind === "plate");
      if (plate?.diameter >= 15 && plate.diameter <= 40) diameter = plate.diameter;
    }
    const body = { provider, confirmed: true, dish: words.slice(0, 240), description: "", servings: 1,
      includePhoto: Boolean(photoData), ...(photoData ? { image: photoData, diameter } : {}) };
    state.replaceChildren(S(image ? "asking" : "askingText", { provider: PROVIDERS[provider] }));
    let res, json;
    try {
      res = await fetch("/api/v1/meal-ai", {
        method: "POST", credentials: "same-origin", cache: "no-store", redirect: "error",
        headers: { "Content-Type": "application/json", "X-Glidepath-Action": "1" }, body: JSON.stringify(body),
      });
      json = await res.json();
    } catch { throw new Error(t("library.ai.ai_failed")); }
    finally { state.replaceChildren(); }
    if (!res.ok || !Array.isArray(json.ingredients)) {
      const key = "library.ai." + (json?.error ?? "ai_failed");
      const msg = t(key);
      throw Object.assign(new Error(msg === key ? t("library.ai.ai_failed") : msg), { code: json?.error });
    }
    if (!json.ingredients.length) throw new Error(S("nothingFound"));
    return json;
  }

  function uniqueName(name) {
    const base = (name || S("defaultName")).replace(/^./, (c) => c.toUpperCase()).slice(0, 110);
    let next = base;
    for (let i = 2; meals.some((m) => fold(m.name) === fold(next)); i++) next = `${base} (${i})`;
    return next;
  }

  function showReview(title, rows, optional, warning) {
    const list = [];
    const name = h("input", { maxlength: 120, value: uniqueName(title), "aria-label": S("name") });
    const items = h("div", { class: "snap-items" });
    const total = h("p", { class: "snap-total", "aria-live": "polite" });
    const extras = h("div", { class: "chips snap-extras" });
    const keep = h("input", { type: "checkbox", checked: true });
    const keepLabel = h("label", { class: "assistant-confirm", hidden: !canvas }, keep, S("keepPhoto"));
    const again = h("button", { type: "button", class: "btn ghost small" }, S("again"));

    function recalc() {
      let sum = 0;
      const missing = [];
      for (const r of list) {
        if (missingField(r) || r.food.per100.carbs == null) { missing.push(r.name); continue; }
        sum += Math.round(r.food.per100.carbs * r.grams) / 100;
      }
      const counted = list.length > missing.length;
      total.replaceChildren(
        h("span", { class: "muted" }, counted ? S(missing.length ? "subtotal" : "total") : S("needItem")), " ",
        counted ? h("b", {}, (missing.length ? "≥ " : "") + n(sum, 0) + " g " + S("carbsShort")) : "",
        missing.length ? h("span", { class: "small snap-missing" }, S("incomplete", { names: missing.join(", ") })) : "");
      onChange();
    }
    function addRow(item) {
      const row = { food: item.food, grams: item.grams ?? null, name: item.source || item.food?.title || "" };
      list.push(row);
      const grams = h("input", { inputmode: "decimal", value: row.grams == null ? "" : String(row.grams).replace(".", ","),
        "aria-label": S("gramsFor", { name: item.food?.title ?? item.source }) });
      const carbs = h("span", { class: "snap-carbs" });
      const label = h("span", { class: "snap-name" }, item.food?.title ?? item.source,
        item.approximate ? h("span", { class: "small muted snap-approx" }, " " + S("approx", { name: item.source })) : null);
      const remove = h("button", { type: "button", class: "btn ghost small", "aria-label": S("remove", { name: item.food?.title ?? item.source }) }, "×");
      const fix = h("div", { class: "snap-fix", hidden: Boolean(row.food) });
      const el = h("div", { class: "snap-item" + (row.food ? "" : " needs-input") },
        label, h("span", { class: "snap-grams" }, grams, " g"), carbs, remove, fix);
      function update() {
        row.grams = numCalc(grams);
        carbs.textContent = !missingField(row) && row.food.per100.carbs != null
          ? n(Math.round(row.food.per100.carbs * row.grams) / 100, 0) + " g " + S("carbsShort") : S("notCounted");
        el.classList.toggle("needs-input", Boolean(missingField(row)));
        hint.hidden = !row.food || !missingField(row);
        recalc();
      }
      const hint = h("p", { class: "small muted snap-fix", hidden: true }, S("addWeight"));
      el.append(hint);
      if (!row.food) {
        // Not in the food table under this name: pick the right product or remove the line.
        const product = select([["", S("pickProduct")]], "", { "aria-label": S("pickFor", { name: item.source }) });
        setCatalogue(product, data.choices);
        product.addEventListener("change", () => {
          row.food = data.byCode.get(Number(product.value));
          if (row.food) { label.textContent = row.food.title; fix.hidden = true; }
          update();
        });
        fix.append(h("span", { class: "small muted" }, S("notFound")), product);
      }
      grams.addEventListener("input", update);
      remove.addEventListener("click", () => { list.splice(list.indexOf(row), 1); el.remove(); recalc(); });
      items.append(el);
      update();
    }
    for (const row of rows) addRow(row);
    for (const item of optional) {
      if (!item.food) continue;
      const chip = h("button", { type: "button", class: "chip" }, "+ " + item.food.title + (item.grams ? ` ${n(item.grams, 0)} g` : ""));
      chip.addEventListener("click", () => { addRow(item); chip.remove(); });
      extras.append(chip);
    }
    again.addEventListener("click", reset);
    review.replaceChildren(...[
      total,
      warning ? notice(warning) : null,
      h("div", { class: "snap-head" }, canvas ? h("div", { class: "snap-thumb" }, copy(canvas)) : null, field(S("name"), name)),
      items,
      extras.childElementCount ? h("div", {}, h("p", { class: "small muted" }, S("maybe")), extras) : null,
      h("p", { class: "small muted" }, S("checkHint")),
      keepLabel,
      again].filter(Boolean));
    input.hidden = true;
    review.hidden = false;
    heading.textContent = S("reviewTitle");
    result = { name, list, keep };
    recalc();
    // Let people read the result first, without opening the phone keyboard.
    heading.focus({ preventScroll: true });
    box.scrollIntoView({ block: "start", behavior: "smooth" });
  }

  function reset() {
    generation++;
    result = null;
    review.replaceChildren();
    review.hidden = true;
    input.hidden = false;
    heading.textContent = S("title");
    onChange();
  }

  return {
    box,
    reset,
    active: () => Boolean(result),
    /** Why saving cannot go ahead yet, or "". */
    problem() {
      if (!result) return "";
      // Lines without a product or weight are left out (and named in the log note), never a blocker.
      if (!result.list.some((r) => !missingField(r))) return S("needItem");
      if (!result.name.value.trim()) return S("needName");
      return "";
    },
    /** Names of lines that are not counted, for the logbook note. */
    skipped() {
      return result ? result.list.filter((r) => missingField(r)).map((r) => r.name) : [];
    },
    carbs() {
      if (!result) return null;
      return result.list.reduce((s, r) => s + (missingField(r) || r.food.per100.carbs == null ? 0 : r.food.per100.carbs * r.grams / 100), 0);
    },
    /** Saves the meal (with the photo when kept) and returns its id for the logbook entry. */
    async save(quickSave) {
      if (result.saved) return result.saved;
      const photo = result.keep.checked && canvas ? jpeg(canvas) : null;
      const body = {
        name: result.name.value.trim(), version: data.version,
        ...(quickSave ? { quickSave: true, confirmed: false } : { confirmed: true }),
        items: result.list.filter((r) => !missingField(r))
          .map((r) => ({ code: r.food.code, grams: Math.round(r.grams * 100) / 100 })),
        recipe: { servings: 1, ...(photo ? { photo } : {}) },
      };
      let meal;
      try {
        ({ meal } = await send("POST", "/api/v1/meals/assisted", body));
      } catch (e) {
        if (e.status !== 409) throw e;
        // Same name as an existing meal: keep both, number the new one.
        meals = [...meals, { name: body.name }];
        body.name = uniqueName(body.name);
        result.name.value = body.name;
        ({ meal } = await send("POST", "/api/v1/meals/assisted", body));
      }
      invalidateRef();
      meals.push(meal);
      result.saved = meal;
      return meal;
    },
  };
}

function copy(source) {
  const c = document.createElement("canvas");
  c.width = source.width;
  c.height = source.height;
  c.className = "snap-photo";
  c.setAttribute("aria-hidden", "true");
  c.getContext("2d").drawImage(source, 0, 0);
  return c;
}
