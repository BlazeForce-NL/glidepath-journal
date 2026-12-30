import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { execFileSync } from "node:child_process";
import { openSync,closeSync,fsyncSync,existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

/**
 * Encrypted files (AES-256-GCM): 12 bytes nonce, 16 bytes tag, contents. Used for the Garmin key and for
 * original training files, which contain places and device numbers. `context` ties a file to its purpose.
 */
export function seal(key: Buffer, context: string, data: Buffer): Buffer {
  const iv = randomBytes(12), cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(context));
  const body = Buffer.concat([cipher.update(data), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]);
}
export function open(key: Buffer, context: string, sealed: Buffer): Buffer {
  const d = createDecipheriv("aes-256-gcm", key, sealed.subarray(0, 12));
  d.setAAD(Buffer.from(context));
  d.setAuthTag(sealed.subarray(12, 28));
  return Buffer.concat([d.update(sealed.subarray(28)), d.final()]);
}
// Windows ignores the POSIX create mode. Restrict the newly created empty
// file to this account before writing any data, without invoking a shell.
export function createPrivate(file:string,data:Buffer) {
  if(process.platform!=="win32")return writeFileSync(file,data,{flag:"wx",mode:0o600,flush:true});
  const system=join(process.env.SystemRoot!,"System32");
  const opts={windowsHide:true,timeout:10000,encoding:"utf8" as const};
  const sid=execFileSync(join(system,"whoami.exe"),["/user","/fo","csv","/nh"],opts).match(/"(S-1-[\d-]+)"\s*$/)?.[1];
  if(!sid)throw Error("Windows account unavailable");
  const fd=openSync(file,"wx");
  let saved=false;
  try {
    execFileSync(join(system,"icacls.exe"),[file,"/inheritance:r","/grant:r","*"+sid+":(F)"],opts);
    writeFileSync(fd,data);fsyncSync(fd);
    saved=true;
  } finally {
    closeSync(fd);
    if(!saved)rmSync(file,{force:true});
  }
}

/** Never leaves a half-written file behind. */
export function writePrivate(file: string, data: Buffer): void {
  const tmp = `${file}.${randomBytes(12).toString("hex")}`;
  try {
    createPrivate(tmp,data);
    renameSync(tmp, file);
  } finally {
    rmSync(tmp, { force: true });
  }
}

/** Next to raw/, not in it: a backup checks raw/ against the import list. The brand keeps the same files. */
const watchFiles = (rawDir: string) => join(dirname(rawDir), "watch-files");
const context = (sha: string) => "glidepath/watch-file/1/" + sha;
const NAME = /^[a-f0-9]{64}\.fit\.enc$/;

export function storeWatchFile(rawDir: string, key: Buffer, data: Buffer): { fileName: string; sha256: string } {
  const sha256 = createHash("sha256").update(data).digest("hex"), fileName = sha256 + ".fit.enc", dir = watchFiles(rawDir);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (!existsSync(join(dir, fileName))) writePrivate(join(dir, fileName), seal(key, context(sha256), data));
  return { fileName, sha256 };
}
export function readWatchFile(rawDir: string, key: Buffer, fileName: string): Buffer {
  if (!NAME.test(fileName)) throw new Error("unknown file");
  return open(key, context(fileName.slice(0, 64)), readFileSync(join(watchFiles(rawDir), fileName)));
}
export function removeWatchFile(rawDir: string, fileName: string): void {
  if (NAME.test(fileName)) rmSync(join(watchFiles(rawDir), fileName), { force: true });
}
