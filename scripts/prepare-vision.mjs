// Build-time only. Browsers load all resources from the same authenticated origin.
import { createHash } from "node:crypto";
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
const root = join(import.meta.dirname, "..");
const target = join(root, "public/vision");
const name = "clip-583fd111.onnx";
const sha = "583fd1110a514667812fee7d684952aaf82a99b959760c8d7dca7e0ab9839299";
const url = "https://huggingface.co/Xenova/clip-vit-base-patch32/resolve/6b7c523703ae26e39be4b03774966f8571c7f523/onnx/vision_model_quantized.onnx";
await mkdir(target, { recursive: true });
let model = await readFile(process.argv[2] ?? join(target, name)).catch(() => null);
if (!model && process.argv[2]) throw new Error("Missing local model");
if (!model) {
  const res = await fetch(url, { signal: AbortSignal.timeout(180000) });
  if (!res.ok) throw new Error("CLIP download failed " + res.status);
  model = new Uint8Array(await res.arrayBuffer());
}
if (createHash("sha256").update(model).digest("hex") !== sha) throw new Error("Unexpected CLIP checksum");
await writeFile(join(target, name), model);
for (const part of ["ort.wasm.min.mjs", "ort-wasm-simd-threaded.mjs", "ort-wasm-simd-threaded.wasm"]) {
  await copyFile(join(root, "node_modules/onnxruntime-web/dist", part), join(target, part));
}
console.log("Prepared CLIP and ONNX Runtime Web.");
