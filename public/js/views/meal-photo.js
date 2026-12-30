import { h, field, t } from "../lib.js";
import { plateRegions } from "../food-plate.js";
import { canvasJpeg } from "../jpeg-clean.js";

const U = (key, params) => t("library.mealUi." + key, params);

// The canvas is the only preview. Never create an upload URL or persist source bytes.
export function mealPhoto(dialog, changed, storageOnly = false) {
  const file = h("input", { type: "file", accept: "image/jpeg,image/png,image/webp", "aria-label": U("choosePhoto") });
  const camera = h("input", { type: "file", accept: "image/*", capture: "environment", hidden: true });
  const capture = h("button", { class: "btn secondary small camera-button", type: "button", onclick: () => camera.click() }, U("takePhoto"));
  const canvas = h("canvas", { hidden: true, "aria-label": U("photoPreview") });
  const diameter = h("input", { type: "number", min: 15, max: 40, step: "any", value: 26, inputmode: "decimal" });
  const sizing = h("div", { class: "plate-size", hidden: true }, field(t("library.plate.diameter"), diameter),
    h("span", { class: "small muted" }, t("library.plate.scale")));
  diameter.addEventListener("input", () => { changed(); cancel?.(); });
  const state = h("p", { class: "small muted", role: "status" });
  const clear = h("button", { class: "btn secondary small", type: "button", hidden: true, onclick: () => reset() }, U("removePhoto"));
  const box = h("div", { class: "meal-photo" }, canvas, h("div", {},
    h("strong", {}, U("addPhoto")), file, camera, capture, clear,
    h("div", { class: "small muted" }, t("library.ai.localPhoto")),
    storageOnly ? null : h("div", { class: "small local-plate-guide" }, t("library.plate.guide")), storageOnly ? null : sizing, state));
  let revision = 0;
  let decoding = false;
  let cancel;
  // Only keep detections for the current canvas. Text and diameter affect the
  // proposal, never the pixels, so editing either can skip all 21 model runs.
  let detected = null;
  function reset() {
    revision++;
    detected = null;
    decoding = false;
    cancel?.();
    camera.value = file.value = "";
    canvas.width = canvas.height = 0;
    canvas.hidden = clear.hidden = sizing.hidden = true;
    state.textContent = "";
    changed();
  }
  async function load(image) {
    if (!image || !box.getClientRects().length) return;
    reset();
    const id = revision;
    if (!["image/jpeg", "image/png", "image/webp"].includes(image.type) || image.size > 15 * 1024 * 1024) {
      state.textContent = U("photoType");
      return;
    }
    decoding = true;
    state.textContent = U("openingPhoto");
    let bitmap;
    try {
      bitmap = await createImageBitmap(image);
      if (id !== revision || !dialog.open) return;
      if (bitmap.width * bitmap.height > 50000000 || Math.min(bitmap.width, bitmap.height) < 64) throw new Error();
      const scale = Math.min(1, 960 / Math.max(bitmap.width, bitmap.height));
      canvas.width = Math.round(bitmap.width * scale);
      canvas.height = Math.round(bitmap.height * scale);
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = "#fff";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      canvas.hidden = clear.hidden = sizing.hidden = false;
      state.textContent = storageOnly ? "" : box.classList.contains("simple-photo") ? "" : U("modelSize");
      changed();
    } catch {
      if (id === revision) state.textContent = U("photoOpenFailed");
    } finally {
      bitmap?.close();
      if (id === revision) decoding = false;
    }
  }
  camera.addEventListener("change", () => load(camera.files[0]));
  file.addEventListener("change", () => load(file.files[0]));
  dialog.addEventListener("dragover", (e) => e.preventDefault());
  dialog.addEventListener("drop", (e) => { e.preventDefault(); load(e.dataTransfer.files[0]); });
  dialog.addEventListener("paste", (e) => {
    const image = e.clipboardData?.files?.[0];
    if (image) { e.preventDefault(); load(image); }
  });
  dialog.addEventListener("close", reset, { once: true });
  function frames() {
    const work = h("canvas", { width: 224, height: 224 });
    const ctx = work.getContext("2d", { willReadFrequently: true });
    const { width, height } = canvas;
    const regions = plateRegions(width, height);
    return regions.map(([x, y, w, h]) => {
      const k = 224 / Math.max(w, h);
      ctx.fillStyle = "#fff";
      ctx.fillRect(0, 0, 224, 224);
      ctx.drawImage(canvas, x, y, w, h, (224 - w * k) / 2, (224 - h * k) / 2, w * k, h * k);
      return ctx.getImageData(0, 0, 224, 224).data;
    });
  }
  async function analyze() {
    if (detected) return detected;
    state.textContent = U("checkingModel");
    return new Promise((resolve, reject) => {
      const worker = new Worker("/js/food-worker.js", { type: "module" });
      const stop = () => finish(null);
      function finish(result) {
        if (cancel !== stop) return;
        clearTimeout(timeout);
        worker.terminate();
        cancel = null;
        detected = result;
        state.textContent = result ? t("library.plate.checked") : "";
        if (result) resolve(result);
        else reject(new Error(U("photoOffline")));
      }
      cancel = stop;
      const timeout = setTimeout(cancel, 120000);
      worker.onerror = cancel;
      worker.onmessage = ({ data }) => {
        if (data.downloading) state.textContent = U("downloadingModel");
        else if (data.progress) state.textContent = U("analyzingImage", { progress: data.progress, total: data.total });
        else finish(data.failed ? null : data);
      };
      try {
        const parts = frames();
        worker.postMessage(parts, parts.map((part) => part.buffer));
      } catch { cancel(); }
    });
  }
  function preview(cell = null) {
    const copy = document.createElement("canvas");
    if (cell != null) {
      const region = plateRegions(canvas.width, canvas.height)[cell + 1];
      copy.width = copy.height = 112;
      copy.setAttribute("aria-hidden", "true");
      copy.getContext("2d").drawImage(canvas, ...region, 0, 0, 112, 112);
      return copy;
    }
    copy.width = canvas.width;
    copy.height = canvas.height;
    copy.setAttribute("aria-label", U("yourMeal"));
    copy.getContext("2d").drawImage(canvas, 0, 0);
    return copy;
  }
  // Only after separate photo consent. Re-encode the scaled pixels rather
  // than forwarding the original file, its name, EXIF or location metadata.
  function jpeg() {
    if (canvas.hidden || decoding) return null;
    return canvasJpeg(canvas, 0.8);
  }
  return { box, preview, diameter, jpeg, loading: () => decoding, ready: () => !canvas.hidden, analyze, stop: () => cancel?.() };
}
