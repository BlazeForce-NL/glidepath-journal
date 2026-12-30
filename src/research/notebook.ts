import { localStartUtc, toLocal } from "../analytics/time.ts";
import { randomUUID } from "node:crypto";
import { inTransaction } from "../db.ts";
import { audit, check, validSession, type Viewer } from "./access.ts";
import { type Context, type RunRow, hash, iso, revision, evidence, runView, today } from "./runs.ts";
import { related } from "./knowledge.ts";
import {
  type Fields,
  validate,
  checkChange,
  states,
  prepareSchema,
  decideSchema,
  purgeSchema,
  searchSchema,
  getSchema,
  receiptSchema,
} from "./contracts.ts";

interface Row {
  seq: number;
  id: string;
  project: string;
  kind: string;
  state: string;
  source: string;
  created: number;
  changed: number;
  revision: number;
  data: string;
}
interface Proposal {
  id: string;
  session: string;
  source: Viewer["source"];
  created: number;
  expires: number;
  preview: string;
  digest: string;
  state: string;
  receipt: string | null;
  fingerprint: string;
  decided: number | null;
}
type Entry = {
  id: string;
  project: string;
  kind: string;
  state: string;
  source: Viewer["source"];
  created: number;
  revision: number;
  data: Fields;
};
const current = (c: Context, id: string) =>
  c.db.prepare("SELECT * FROM research_current WHERE owner=? AND id=?").get(c.viewer.owner, id) as Row | undefined;
const active = (state: string) => !["archived", "closed", "rejected", "superseded", "retracted"].includes(state);
const refs = (d: Fields) => [...new Set([...((d.evidence as string[]) ?? []), ...((d.links as string[]) ?? [])])];
function provenance(c: Context, d: Fields) {
  const sources = refs(d).map((ref) => evidence(c, ref));
  const dataRevision = d.start ? revision(c, String(d.start), String(d.end), "finding") : null;
  return { sources, dataRevision, timeZone: c.cfg.timeZone };
}
function invalid(c: Context, d: Fields) {
  const fresh = provenance(c, d);
  return fresh.sources.some((s) => s.stale) || hash(fresh) !== hash(d.provenance);
}
function rowView(c: Context, r: Row) {
  const data = JSON.parse(r.data);
  const stale = invalid(c, data);
  return {
    id: r.id,
    revision: r.revision,
    kind: r.kind,
    project: r.project,
    state: r.state,
    source: r.source,
    created: iso(r.created),
    changed: iso(r.changed),
    stale,
    due: active(r.state) && (stale || (!!data.reviewDate && data.reviewDate <= today(c))),
    data,
  };
}
function make(c: Context, input: Fields): Entry[] {
  const { viewer, now } = c;
  checkChange(input, viewer.source !== "owner");
  const { action, id: existing, expectedRevision, project: parent, state, ...fields } = input;
  const old = existing ? current(c, String(existing)) : undefined;
  if (existing) check(old && old.revision === expectedRevision, "changed", 409);
  const id = old?.id ?? randomUUID(),
    kind = String(action === "review" ? old!.kind : action);
  const project = kind === "project" ? id : String(parent ?? old?.project);
  check(!old || (old.kind === kind && old.project === project), "changed", 409);
  if (kind === "finding") {
    const p = current(c, project);
    check(p && p.kind === "project" && (action === "review" || active(p.state)), "project", 409);
  }
  const next = String(state ?? (kind === "project" ? (old?.state ?? "active") : "observed"));
  check(states(kind).includes(next) && next !== "superseded", "state");
  const entry: Entry = {
    id,
    project,
    kind,
    state: next,
    source: viewer.source,
    revision: (old?.revision ?? 0) + 1,
    created: old?.created ?? now,
    data: {},
  };
  if (action === "review") {
    const data = JSON.parse(old!.data);
    check(old!.state !== "superseded", "state");
    if (next === "accepted") check(!invalid(c, data), "stale", 409);
    // Keep an author's identity, model and evidence separate from a later review.
    const { model, reason, ...update } = fields;
    entry.data = { ...data, ...update, review: { reason, by: viewer.source, model: model ?? null, at: iso(now) } };
    return [entry];
  }
  const prov = provenance(c, fields);
  check(
    prov.sources.every((s) => s.version && !s.stale && s.ref !== kind + ":" + id),
    "reference",
  );
  check(!fields.supersedes || !old, "changed", 409);
  check(old?.state !== "superseded", "state");
  if (kind === "finding") {
    const runs = (fields.evidence as string[]).filter((ref) => ref.startsWith("run:"));
    // An assistant can never speak for a care professional, and a calculation needs its calculation.
    fields.origin ??= viewer.source === "owner" ? "user_report" : "ai_analysis";
    check((fields.origin !== "clinician" || viewer.source === "owner") && (fields.origin !== "calculation" || runs.length), "origin");
    for (const other of (fields.contradicts as string[]) ?? []) check(other !== id && current(c, other)?.kind === "finding", "reference");
    const repeated = fields.type === "validated_result";
    if (repeated) checkRepeated(c, runs, fields);
    check(
      (fields.evidence as string[]).some((ref) => !/^(?:goal|project|finding|trial):/.test(ref)),
      "reference",
    );
    for (const ref of fields.evidence as string[]) {
      const stamp = prov.sources.find((s) => s.ref === ref)?.at;
      if (
        stamp &&
        /^(?:glucose|day|log|journal|suunto|garmin|sleep|strength|hr|libre|hour|workout-hr|watch-hour|watch-movement|watch-recovery):/.test(
          ref,
        )
      ) {
        const day = stamp.length === 10 ? stamp : toLocal(Date.parse(stamp), c.cfg.timeZone).date;
        check(day >= String(fields.start) && day < String(fields.end), "reference");
      }
      if (ref.startsWith("run:")) {
        const r = c.db
          .prepare("SELECT project,inputs FROM research_run WHERE owner=? AND id=?")
          .get(viewer.owner, ref.slice(4));
        const args = JSON.parse(String(r?.inputs));
        check(
          r?.project === project && (repeated || (args.from <= String(fields.start) && args.end >= String(fields.end))),
          "reference",
        );
      }
    }
  }
  entry.data = { ...fields, author: viewer.source, preparedAt: iso(now), provenance: prov };
  if (!fields.supersedes) return [entry];
  const prev = current(c, String(fields.supersedes));
  check(
    prev && prev.project === project && prev.kind === "finding" && active(prev.state) && fields.reason,
    "changed",
    409,
  );
  return [
    entry,
    {
      ...entry,
      id: prev.id,
      revision: prev.revision + 1,
      created: prev.created,
      state: "superseded",
      data: { ...JSON.parse(prev.data), replacement: id, reason: fields.reason },
    },
  ];
}
/** The same analysis in at least two periods that do not overlap, both inside the period of the claim. */
function checkRepeated(c: Context, refs: string[], fields: Fields) {
  const runs = refs
    .map((ref) => c.db.prepare("SELECT subject,inputs FROM research_run WHERE owner=? AND id=?").get(c.viewer.owner, ref.slice(4)))
    .flatMap((r) => (r ? [{ subject: String(r.subject), ...(JSON.parse(String(r.inputs)) as { from: string; end: string }) }] : []))
    .sort((a, b) => a.from.localeCompare(b.from));
  check(runs.length >= 2 && runs.every((r) => r.subject === runs[0]!.subject && r.from >= String(fields.start) && r.end <= String(fields.end)), "repeat");
  check(runs.some((r, i) => i > 0 && r.from >= runs[0]!.end), "repeat");
}
function viewProposal(c: Context, p: Proposal) {
  check(c.viewer.source === "owner" || p.session === c.viewer.session, "unknown", 404);
  const pending = p.state === "pending";
  const valid =
    !pending || validSession(c.db, { owner: c.viewer.owner, source: p.source, session: p.session }, c.now);
  const state = pending ? (p.expires <= c.now ? "expired" : valid ? "pending" : "revoked") : p.state;
  const preview = JSON.parse(p.preview) as Entry[];
  const changed =
    state === "pending" &&
    preview.some(
      (e) =>
        (current(c, e.id)?.revision ?? 0) + 1 !== e.revision ||
        (((!e.data.review && !e.data.replacement) || e.state === "accepted") && invalid(c, e.data)),
    );
  return {
    id: p.id,
    source: p.source,
    state,
    changed,
    created: iso(p.created),
    expires: iso(p.expires),
    decided: p.decided ? iso(p.decided) : null,
    digest: p.digest,
    // Not part of what is approved: questions that may already cover this one.
    related: pending ? preview.flatMap((e) => (e.kind === "project" && e.revision === 1 ? related(c, e.id, e.data) : [])) : [],
    changes: preview.map((e) => ({ ...e, created: iso(e.created) })),
    receipt: p.receipt ? JSON.parse(p.receipt) : null,
  };
}
function lookup(c: Context, id: string) {
  const p = c.db.prepare("SELECT * FROM research_proposal WHERE owner=? AND id=?").get(c.viewer.owner, id) as
    | Proposal
    | undefined;
  check(p, "unknown", 404);
  return p;
}
export function status(c: Context, args: Fields) {
  validate(args, receiptSchema);
  return viewProposal(c, lookup(c, String(args.id)));
}
export function prepare(c: Context, args: Fields) {
  validate(args, prepareSchema);
  check(Buffer.byteLength(JSON.stringify(args)) <= 12288, "size", 413);
  const { db, viewer: v, now } = c;
  return inTransaction(db, () => {
    check(validSession(db, v, now) && (v.source === "owner" || /^(propose|manage):/.test(v.session)), "access", 403);
    const changes = args.changes as Fields[];
    const fingerprint = hash(changes.map((item) => Object.entries(item).sort(([a], [b]) => a.localeCompare(b))));
    const prev = db
      .prepare("SELECT * FROM research_proposal WHERE owner=? AND session=? AND request_key=?")
      .get(v.owner, v.session, String(args.key)) as Proposal | undefined;
    if (prev) {
      check(prev.fingerprint === fingerprint, "changed", 409);
      return viewProposal(c, prev);
    }
    const outstanding = db
      .prepare(
        "SELECT count(*) n FROM research_proposal WHERE owner=? AND session=? AND state='pending' AND expires>?",
      )
      .get(v.owner, v.session, now);
    check(Number(outstanding?.n) < 20, "busy", 429);
    const entries = changes.flatMap((input) => make(c, input));
    const ids = new Set(entries.map((e) => e.id));
    check(
      ids.size === entries.length &&
        entries.every(
          (e) =>
            refs(e.data).every((ref) => !ids.has(ref.split(":")[1]!)) &&
            (e.kind === "project" || !ids.has(e.project)),
        ),
      "duplicate",
    );
    const id = randomUUID(),
      preview = JSON.stringify(entries),
      digest = hash([id, preview]);
    check(Buffer.byteLength(preview) < 30000, "size", 413);
    db.prepare(
      "INSERT INTO research_proposal (id,owner,session,source,request_key,fingerprint,preview,digest,created,expires) VALUES (?,?,?,?,?,?,?,?,?,?)",
    ).run(id, v.owner, v.session, v.source, String(args.key), fingerprint, preview, digest, now, now + 86400000);
    audit(db, v, now, "prepare", id, null, "pending");
    return viewProposal(c, lookup(c, id));
  });
}
export function decide(c: Context, args: Fields) {
  check(c.viewer.source === "owner", "access", 403);
  validate(args, decideSchema);
  const { db, viewer, now } = c;
  return inTransaction(db, () => {
    const p = lookup(c, String(args.id)),
      view = viewProposal(c, p);
    check(args.digest === p.digest && hash([p.id, p.preview]) === p.digest, "changed", 409);
    const state = args.accept ? "approved" : "rejected";
    if (p.state === state) return view;
    check(view.state === "pending" && (!args.accept || !view.changed), "changed", 409);
    const changes = JSON.parse(p.preview) as Entry[];
    const receipt = changes.map((e) => ({
      id: e.id,
      project: e.project,
      revision: args.accept ? e.revision : null,
      state,
    }));
    // Publish the replacement last so newest-first pages start with the live finding.
    for (const e of changes.sort((a, b) => Number(b.state === "superseded") - Number(a.state === "superseded"))) {
      if (args.accept) {
        if (e.kind === "finding") {
          const project = current(c, e.project);
          check(project?.kind === "project" && (e.data.review || active(project.state)), "project", 409);
        }
        db.prepare(
          "INSERT INTO research_revision (owner,id,revision,project,kind,state,source,created,changed,data) VALUES (?,?,?,?,?,?,?,?,?,?)",
        ).run(
          viewer.owner,
          e.id,
          e.revision,
          e.project,
          e.kind,
          e.state,
          e.source,
          e.created,
          now,
          JSON.stringify(e.data),
        );
      }
      audit(db, viewer, now, "decide", e.id, args.accept ? e.revision : null, state);
    }
    db.prepare(
      "UPDATE research_proposal SET state=?,decided=?,receipt=? WHERE id=? AND owner=? AND state='pending'",
    ).run(state, now, JSON.stringify({ items: receipt, reason: args.reason ?? null }), p.id, viewer.owner);
    return viewProposal(c, lookup(c, p.id));
  });
}
function page<T extends { seq: number }>(rows: T[], args: Fields, render: (r: T) => Fields | null) {
  const items: Fields[] = [];
  let size = 0,
    cursor = Number(args.cursor ?? 0);
  for (const row of rows) {
    const value = render(row);
    if (value) {
      size += Buffer.byteLength(JSON.stringify(value));
      if (items.length >= Number(args.limit ?? 10) || size > 42000) {
        check(items.length, "size", 413);
        return { items, nextCursor: cursor };
      }
      items.push(value);
    }
    cursor = row.seq;
  }
  return { items, nextCursor: rows.length === 101 ? cursor : null };
}
export function list(c: Context, kind: "project" | "finding" | "timeline" | "due" | "history" | "run", args: Fields) {
  const history = kind === "history",
    run = kind === "run";
  validate(args, history ? getSchema : searchSchema);
  if (run)
    check(
      Object.keys(args).every((k) => ["project", "limit", "cursor"].includes(k)),
      "field",
    );
  if (args.start && args.end) check(String(args.start) < String(args.end), "period");
  const where = ["r.owner=?", "r.seq<?"],
    bindings: (number | string)[] = [c.viewer.owner, Number(args.cursor || Number.MAX_SAFE_INTEGER)];
  function filter(expr: string, arg: unknown) {
    if (arg != null) {
      where.push(expr);
      bindings.push(String(arg));
    }
  }
  filter("r.project=?", args.project);
  if (history) filter("r.id=?", args.id);
  if (kind === "project" || kind === "finding") filter("r.kind=?", kind);
  if (!run && !history) {
    filter("r.state=?", args.state);
    filter("r.source=?", args.source);
    for (const k of ["type", "confidence"]) filter("json_extract(r.data,'$." + k + "')=?", args[k]);
    filter(
      "EXISTS(SELECT 1 FROM research_current p,json_each(p.data,'$.domains') d WHERE p.owner=r.owner AND p.id=r.project AND d.value=?)",
      args.domain,
    );
    filter(
      "EXISTS(SELECT 1 FROM json_each(r.data,'$.provenance.sources') e WHERE json_extract(e.value,'$.ref')=?)",
      args.link,
    );
    filter("instr(lower(r.data),lower(?))>0", args.search);
    const local = (d: unknown) => localStartUtc(String(d), c.cfg.timeZone);
    if (args.start) filter("r.changed>=CAST(? AS INTEGER)", local(args.start));
    if (args.end) filter("r.changed<CAST(? AS INTEGER)", local(args.end));
  }
  const sql =
    "SELECT r.* FROM " +
    (run ? "research_run" : history ? "research_revision" : "research_current") +
    " r WHERE " +
    where.join(" AND ") +
    " ORDER BY r.seq DESC LIMIT 101";
  if (run) return page(c.db.prepare(sql).all(...bindings) as unknown as RunRow[], args, (r) => runView(c, r));
  return page(c.db.prepare(sql).all(...bindings) as unknown as Row[], args, (r) => {
    const item = rowView(c, r);
    return kind === "due" && !item.due ? null : item;
  });
}
export function runById(c: Context, args: Fields) {
  validate(args, receiptSchema);
  const row = c.db
    .prepare("SELECT * FROM research_run WHERE owner=? AND id=?")
    .get(c.viewer.owner, String(args.id)) as RunRow | undefined;
  check(row, "unknown", 404);
  return runView(c, row);
}
export function inbox(c: Context) {
  check(c.viewer.source === "owner", "access", 403);
  const rows = c.db
    .prepare(
      "SELECT * FROM research_proposal WHERE owner=? AND state='pending' AND expires>? ORDER BY created DESC LIMIT 60",
    )
    .all(c.viewer.owner, c.now) as unknown as Proposal[];
  return rows
    .map((p) => viewProposal(c, p))
    .filter((p) => p.state === "pending")
    .map(({ id, source, expires, changes, changed }) => ({ id, source, expires, count: changes.length, changed }));
}
export function purge(c: Context, args: Fields) {
  check(c.viewer.source === "owner", "access", 403);
  validate(args, purgeSchema);
  const {
      db,
      viewer: { owner },
    } = c,
    id = String(args.project);
  return inTransaction(db, () => {
    const project = current(c, id);
    check(
      project?.kind === "project" && args.confirmation === id && project.revision === args.expectedRevision,
      "changed",
      409,
    );
    db.prepare("DELETE FROM research_proposal WHERE owner=? AND instr(preview,?)>0").run(owner, id);
    db.prepare("DELETE FROM research_run WHERE owner=? AND project=?").run(owner, id);
    db.prepare("DELETE FROM research_revision WHERE owner=? AND project=?").run(owner, id);
    audit(db, c.viewer, c.now, "purge", id, null, "deleted");
    return { deleted: true };
  });
}
