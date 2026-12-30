import { crc32, inflateRawSync } from "node:zlib";

/** Reads one file out of a ZIP in memory. Names are only compared, never used as a path, and nothing is written. */
export class ZipError extends Error {}
const MAX_ENTRIES = 50, MAX_NAME = 255;

export function unzipOne(zip: Buffer, wanted: (name: string) => boolean, maxBytes: number): Buffer | null {
  // The directory at the end is leading. Its marker sits in the last 64 kB.
  let end = -1;
  for (let i = zip.length - 22; i >= Math.max(0, zip.length - 65_557); i--) if (zip.readUInt32LE(i) === 0x06054b50) { end = i; break; }
  if (end < 0) throw new ZipError("not a zip");
  const count = zip.readUInt16LE(end + 10);
  let at = zip.readUInt32LE(end + 16);
  if (count > MAX_ENTRIES || at >= end) throw new ZipError("unexpected directory");
  for (let n = 0; n < count; n++) {
    if (at + 46 > end || zip.readUInt32LE(at) !== 0x02014b50) throw new ZipError("damaged directory");
    const flags = zip.readUInt16LE(at + 8), method = zip.readUInt16LE(at + 10), crc = zip.readUInt32LE(at + 16);
    const packed = zip.readUInt32LE(at + 20), size = zip.readUInt32LE(at + 24), nameLen = zip.readUInt16LE(at + 28);
    const local = zip.readUInt32LE(at + 42), name = zip.toString("utf8", at + 46, at + 46 + Math.min(nameLen, MAX_NAME));
    at += 46 + nameLen + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
    if (!wanted(name)) continue;
    if (flags & 1 || (method !== 0 && method !== 8) || size > maxBytes || packed > zip.length) throw new ZipError("unsupported entry");
    if (local + 30 > zip.length || zip.readUInt32LE(local) !== 0x04034b50) throw new ZipError("damaged entry");
    const from = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
    if (from + packed > zip.length) throw new ZipError("cut off");
    const body = zip.subarray(from, from + packed);
    let out: Buffer;
    try {
      // The stated size can lie, so the limit also holds while unpacking.
      out = method === 0 ? Buffer.from(body) : inflateRawSync(body, { maxOutputLength: maxBytes });
    } catch {
      throw new ZipError("damaged contents");
    }
    if (out.length !== size || crc32(out) !== crc) throw new ZipError("damaged contents");
    return out;
  }
  return null;
}
