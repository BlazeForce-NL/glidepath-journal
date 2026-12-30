// Isolated worker. Only fixed same-origin assets are fetched. No image or feature leaves the browser.
import * as ort from "/vision/ort.wasm.min.mjs?v=1.23.2";
import { labels } from "./food-vectors.js";
import { loadModel } from "./food-model.js";
import { cellArea, detectPlate } from "./food-plate.js";

ort.env.logLevel = "error";
ort.env.wasm.numThreads = 1;
ort.env.wasm.proxy = false;
ort.env.wasm.wasmPaths = {
  mjs: new URL("/vision/ort-wasm-simd-threaded.mjs?v=1.23.2", location.origin).href,
  wasm: new URL("/vision/ort-wasm-simd-threaded.wasm?v=1.23.2", location.origin).href,
};

const mean = [0.48145466, 0.4578275, 0.40821073];
const std = [0.26862954, 0.26130258, 0.27577711];
function pixels(rgba) {
  const size = 224 * 224;
  const data = new Float32Array(size * 3);
  for (let c = 0; c < 3; c++) {
    for (let i = 0; i < size; i++) data[c * size + i] = (rgba[i * 4 + c] / 255 - mean[c]) / std[c];
  }
  return new ort.Tensor("float32", data, [1, 3, 224, 224]);
}

export function rank(image) {
  const norm = Math.hypot(...image);
  return labels.map(([code, , vector]) => {
    const score = vector.reduce((s, v, i) => s + v * image[i], 0) / (norm * Math.hypot(...vector));
    return { code, score };
  }).sort((a, b) => b.score - a.score);
}

self.onmessage = async ({ data: frames }) => {
  try {
    const { bytes, source } = await loadModel(() => self.postMessage({ downloading: true }));
    const session = await ort.InferenceSession.create(bytes, { executionProviders: ["wasm"] });
    const rankings = [], areas = [];
    for (const [index, frame] of frames.entries()) {
      self.postMessage({ progress: index + 1, total: frames.length });
      const { image_embeds } = await session.run({ pixel_values: pixels(frame) });
      rankings.push(rank(image_embeds.data));
      if (index >= 1 && index <= 16) areas.push(cellArea(frame, index - 1));
    }
    await session.release();
    self.postMessage({ source, ...detectPlate(rankings, areas) });
  } catch {
    self.postMessage({ failed: true });
  }
};
