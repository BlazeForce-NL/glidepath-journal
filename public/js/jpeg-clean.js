// Canvas JPEG -> base64 the server accepts (src/meal-ai.ts jpeg()).
// Safari on iPhone writes extra metadata segments (APP1 Exif, APPn) into canvas JPEGs; the
// server refuses those on purpose (no EXIF or location ever leaves the device). Keep only the
// segments a decoder needs: everything except APP1, APP3..APP15 and comments.
const DROP = (tag) => tag === 0xe1 || (tag >= 0xe3 && tag <= 0xef) || tag === 0xfe;

/** Remove metadata segments before the first scan. Returns null when the bytes are not a JPEG. */
export function cleanJpeg(bytes) {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  const parts = [bytes.subarray(0, 2)];
  let i = 2;
  while (i + 4 <= bytes.length) {
    if (bytes[i] !== 0xff) return null;
    const tag = bytes[i + 1];
    if (tag === 0xff) { i++; continue; } // fill byte
    if (tag === 0xda) { parts.push(bytes.subarray(i)); break; } // start of scan: copy the rest
    const size = (bytes[i + 2] << 8) | bytes[i + 3];
    if (size < 2 || i + 2 + size > bytes.length) return null;
    if (!DROP(tag)) parts.push(bytes.subarray(i, i + 2 + size));
    i += 2 + size;
  }
  if (parts.length < 2) return null;
  const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}

const toBytes = (b64) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
function toBase64(bytes) {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

/** Base64 JPEG of the canvas without metadata, or null. */
export function canvasJpeg(canvas, quality = 0.8) {
  const url = canvas.toDataURL("image/jpeg", quality);
  if (!url.startsWith("data:image/jpeg;base64,")) return null;
  const clean = cleanJpeg(toBytes(url.slice(url.indexOf(",") + 1)));
  return clean ? toBase64(clean) : null;
}
