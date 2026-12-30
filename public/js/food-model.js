// Each analysis runs in a fresh worker. Share only the verified public model across workers.
const CACHE = "glidepath-food-model";
const SHA256 = "583fd1110a514667812fee7d684952aaf82a99b959760c8d7dca7e0ab9839299";

async function verifiedBytes(response, expected) {
  if (!response?.ok) return null;
  const bytes = await response.arrayBuffer();
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  const actual = Array.from(hash, (v) => v.toString(16).padStart(2, "0")).join("");
  return actual === expected ? bytes : null;
}

export async function loadModel(onDownload, scope = globalThis, expected = SHA256) {
  const url = "/vision/clip-" + expected.slice(0, 8) + ".onnx";
  async function load() {
    let cache;
    try {
      cache = await scope.caches.open(CACHE);
      const saved = await cache.match(url);
      if (saved) {
        const bytes = await verifiedBytes(saved, expected);
        if (bytes) return { bytes, source: "cached" };
        await cache.delete(url);
      }
    } catch { /* Storage may be disabled or unreadable. Still allow a verified download. */ }

    onDownload();
    const bytes = await verifiedBytes(await scope.fetch(url, { cache: "no-store" }), expected);
    if (!bytes) throw new Error("Invalid image model");
    if (cache) {
      try {
        // Store no response headers, session information, user data or photos.
        await cache.put(url, new Response(bytes));
      } catch { return { bytes, source: "temporary" }; }
      try {
        for (const key of await cache.keys()) {
          if (new URL(key.url).pathname !== url) await cache.delete(key);
        }
      } catch { /* Old versions can be evicted by the browser. */ }
      return { bytes, source: "saved" };
    }
    return { bytes, source: "temporary" };
  }

  // Recheck storage inside the lock, so concurrent tabs need just one initial download.
  let started = false;
  try {
    if (scope.navigator?.locks) {
      return await scope.navigator.locks.request(CACHE, () => {
        started = true;
        return load();
      });
    }
  } catch (error) {
    if (started) throw error; // Never repeat a failed download when the lock itself worked.
  }
  return load();
}
