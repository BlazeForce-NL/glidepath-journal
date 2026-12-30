import type { Fields } from "./contracts.ts";
import { check, connectionsForOwner, setResearchAccess, ResearchError } from "./access.ts";
import { executeRun, type Context, today } from "./runs.ts";
import { decide, inbox, list, prepare, purge, runById, status } from "./notebook.ts";
import { compareRuns, overview } from "./knowledge.ts";
import { inTransaction } from "../db.ts";

export function researchApi(c: Context, method: string, op: string, input: Fields) {
  const {
    db,
    cfg,
    now,
    viewer: { owner, source },
  } = c;
  check(
    source === "owner" &&
      owner &&
      (!cfg.access || (cfg.access.allowedEmails.length === 1 && cfg.access.allowedEmails[0] === owner)),
    "access",
    403,
  );
  if (method === "GET") {
    for (const key of ["limit", "cursor"])
      if (input[key] != null) {
        check(/^\d+$/.test(String(input[key])));
        input[key] = Number(input[key]);
      }
    switch (op) {
      case "home":
        check(!Object.keys(input).length);
        return {
          today: today(c),
          zone: cfg.timeZone,
          inbox: inbox(c),
          connections: connectionsForOwner(db, cfg, owner, now),
        };
      case "overview":
        check(!Object.keys(input).length);
        return overview(c);
      case "compare":
        return compareRuns(c, input);
      case "timeline":
      case "project":
      case "finding":
      case "due":
      case "history":
      case "run":
        return list(c, op, input);
      case "result":
        return runById(c, input);
      case "proposal":
        return status(c, input);
    }
  } else if (method === "POST") {
    switch (op) {
      case "prepare":
        return prepare(c, input);
      case "decide":
        return decide(c, input);
      case "access":
        return inTransaction(db, () => setResearchAccess(db, cfg, owner, now, input));
      case "run":
        return inTransaction(db, () => executeRun(c, input));
      case "purge":
        return purge(c, input);
    }
  }
  throw new ResearchError("unknown", 404);
}
