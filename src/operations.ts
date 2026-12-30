import { closeSync, constants, fchmodSync, fstatSync, openSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import {openDb, type Db} from "./db.ts";

// Harden existing files before SQLite takes locks. On POSIX, closing even an
// unrelated descriptor of the same inode releases this process's record locks.
// The umask also covers new sidecars created long after startup.
export function openServerDb(path:string,privateVolume:boolean) {
  if(privateVolume){process.umask(0o077);privateDatabase(path);}
  return openDb(path);
}

// The container has a dedicated volume, owned by its non-root runtime user.
// Do not recurse into archives, key stores, user-selected folders or symlinks.
export function privateDatabase(path:string) {
  for (const [file,dir] of [[dirname(path),true],[path,false],[path+"-wal",false],[path+"-shm",false]] as const) {
    let fd;
    try {
      fd=openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    } catch(err) {
      if((err as NodeJS.ErrnoException).code==="ENOENT")continue;
      throw err;
    }
    try {
      const st=fstatSync(fd);
      if(st.uid!==process.getuid?.() || (dir ? !st.isDirectory() : !st.isFile()||st.nlink!==1))
        throw Error("Storage ownership or type mismatch");
      const mode=dir?0o700:0o600;
      if((st.mode & 0o7777)!==mode)fchmodSync(fd,mode);
    } finally { closeSync(fd); }
  }
}

// No dynamic path component or user input in web logs. MCP retains its own
// authenticated, per-tool audit, without raw request or result payloads.
export function logRoute(url:string) {
  const path=url.split("?",1)[0]!;
  if (path==="/healthz"||path==="/"||path==="/api/config") return path;
  for(const name of ["api/v1","api","oauth","mcp",".well-known","js","i18n","vision"])
    if(path==="/"+name||path.startsWith("/"+name+"/"))return "/"+name+"/:route";
  return "/:resource";
}
export function releaseInfo(db:Db) {
  const sha=process.env.SOURCE_COMMIT??"";
  const {version,devDependencies}=JSON.parse(readFileSync(new URL("../package.json",import.meta.url),"utf8"));
  return {version,commit:/^[a-f0-9]{40}$/.test(sha)?sha:null,
    migration:db.prepare("SELECT MAX(version) n FROM schema_migration").get()?.n??null,
    node:process.versions.node,onnx:devDependencies["onnxruntime-web"]};
}
