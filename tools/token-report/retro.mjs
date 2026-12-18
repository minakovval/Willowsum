// Створено: 2026-12-11
// `retro` — one-off retroactive recompute of the per-step category split (owner, 2026-12-11, «схвалено ретроспективний
// перерахунок розбивки витрат по кроках», docs/decisions/log/2026-12-11-session-step-split-retro.md) and of the day of
// every step from its own timestamp (issue #1505: the 07–10.12 batch put every day on the run date).
// Reads saved transcripts (local Claude Code JSONL, or cloud session events in a JSON file), only Willowsum sessions
// (docs/decisions/log/2026-12-11-owner-sessions-scope-and-work-kind.md). 0 tokens, no model call; the only network is
// one optional `gh api …/pulls` listing for the PR link by head branch (#1517), and a link found once is kept, so a run
// without gh appends nothing.
// Writes only APPENDED correction lines (`kind: "correction"`, records.mjs): a line already in the journal is never
// touched (#1502); the second run appends nothing. A transcript is read for numbers, model names, times, tool names and
// categories — never copied: records hold aggregates (tokens, USD, percents) and the opaque session id.
// README.md, «retro: ретроспективний перерахунок».
import fs from "node:fs";
import path from "node:path";
import { collectUsage, UsageError } from "./lib.mjs";
import { cleanRecord, cloudInScope, defectPrs, lazyHeads, localSessionIds, localSessionRecords, redact, sessionFiles, sessionMeta } from "./owner.mjs";
import { applyCorrections, CORRECTION_REASON, effectiveSplit, leadDayRecord, parseRecords, recordKey, RECORD_SCHEMA } from "./records.mjs";
import { cleanPrs, OWNER_ROLE } from "./owner-agents.mjs";
import { parseLines, readSteps, splitByDay } from "./steps.mjs";

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const OPAQUE_ID = /^[A-Za-z0-9_-]{1,64}$/;
const WILLOWSUM = /willowsum/i;

/** A session is a Willowsum one when its project folder or its title says so (owner, 2026-12-11). */
export const localInScope = (projectName, title) => WILLOWSUM.test(projectName ?? "") || WILLOWSUM.test(title ?? "");

const splitLabel = (r) => (r ? Object.entries(effectiveSplit(r)).map(([k, v]) => `${k} ${v} %`).join(", ") : "—");
// the roles and the PR link are part of the record (owner, 2026-12-11): a row without `role` is the owner's
const norm = (r) => JSON.stringify({ t: r.tokens.map((t) => ({ ...t, role: t.role ?? OWNER_ROLE })).sort((a, b) => `${a.role}:${a.model}`.localeCompare(`${b.role}:${b.model}`)), s: effectiveSplit(r), u: r.usd ?? null, p: r.prs ?? [] });
const inRange = (date, from, to) => (!from || date >= from) && (!to || date <= to);

/** The project folders under `root` (or `root` itself) with their session ids: [{ dir, name, ids }]. Unreadable folders are skipped. */
function projectsOf(root) {
  const out = [];
  const add = (dir) => {
    try {
      const ids = localSessionIds(dir);
      if (ids.length) out.push({ dir, name: path.basename(dir), ids });
    } catch {
      // not a readable folder
    }
  };
  add(root);
  let entries = [];
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    throw new UsageError("--projects: cannot read the directory");
  }
  for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) if (e.isDirectory()) add(path.join(root, e.name));
  return out;
}

/** Events of a saved cloud session → { id, title, text } (JSON lines of the events); null when the JSON has no id or no events. */
function cloudSession(json) {
  const s = json?.ccr ?? json;
  const id = [json?.session_id, json?.id, s?.session_id, s?.id].find((v) => typeof v === "string" && OPAQUE_ID.test(v));
  const events = [s?.events, json?.events].find(Array.isArray);
  if (!id || !events?.length) return null;
  const title = [s?.title, json?.title].find((v) => typeof v === "string" && v.trim()) ?? null;
  return { id, title, text: events.map((e) => JSON.stringify(e)).join("\n") };
}

/** Lead days from the lead transcripts: one `lead-day` record per UTC day of the steps (the day of a step is its own timestamp). */
function leadRecords(texts, { prices }) {
  const seen = new Map();
  const stepMap = new Map();
  for (const text of texts) {
    try {
      collectUsage(text, { path: "transcript", seen, skipSidechain: true });
      readSteps(parseLines(text), { skipSidechain: true, into: stepMap });
    } catch {
      // no usage or not JSON lines: this transcript gives nothing
    }
  }
  const splits = splitByDay(readSteps([], { into: stepMap }), { mode: "lead", prices });
  const byDay = new Map();
  for (const c of seen.values()) {
    if (!Number.isFinite(c.at)) continue;
    const day = new Date(c.at).toISOString().slice(0, 10);
    if (!byDay.has(day)) byDay.set(day, []);
    byDay.get(day).push(c);
  }
  return [...byDay].sort((a, b) => a[0].localeCompare(b[0])).map(([day, calls]) => leadDayRecord(day, calls, splits.get(day) ?? null));
}

/**
 * The plan of the run, pure: `fresh` = the records the transcripts give (owner-session and lead-day, by the day of each
 * step), `scanned` = ids of the sessions whose transcript was read, `journal` = the lines of the journal as they are.
 * → { rows, lines }: `rows` for the table, `lines` the correction lines to append (objects).
 */
export function planCorrections({ fresh, scanned, journal, from, to }) {
  const effective = new Map(applyCorrections(journal).map((r) => [recordKey(r), r]));
  const rev = new Map();
  for (const r of journal) if (r.kind === "correction") rev.set(r.target, Math.max(rev.get(r.target) ?? 0, r.rev));
  const rows = [];
  const lines = [];
  const add = (target, record, row) => {
    lines.push({ schema: RECORD_SCHEMA, kind: "correction", target, rev: (rev.get(target) ?? 0) + 1, reason: CORRECTION_REASON, record });
    rows.push({ ...row, action: record ? "поправка" : "знято" });
  };
  // a key whose highest correction withdraws it stays withdrawn: a later run does not bring it back
  const withdrawn = new Set();
  for (const r of journal) if (r.kind === "correction" && r.record === null && r.rev === rev.get(r.target)) withdrawn.add(r.target);
  const made = new Set();
  for (const r0 of fresh) {
    if (!inRange(r0.date, from, to)) continue;
    const key = recordKey(r0);
    made.add(key);
    const was = effective.get(key);
    // the PR link only grows: a link found earlier (by head branch when gh answered) is kept when this run cannot see it (sec #1517)
    const links = r0.kind === "owner-session" ? cleanPrs([...(was?.kind === "owner-session" ? was.prs ?? [] : []), ...(r0.prs ?? [])]) : undefined;
    const r = links ? { ...r0, prs: links } : r0;
    const row = { date: r.date, kind: r.kind, session: r.session ?? "ведучий", before: splitLabel(was), after: splitLabel(r) };
    if (!was && withdrawn.has(key)) rows.push({ ...row, action: "знято: без змін" });
    else if (was?.manual === true) rows.push({ ...row, action: "вручну: без змін" });
    else if (was && norm(was) === norm(r)) rows.push({ ...row, action: "без змін" });
    else add(key, was?.kind === "owner-session" ? { ...r, title: was.title ?? r.title, purpose: was.purpose ?? r.purpose } : r, row);
  }
  for (const [key, was] of effective) {
    if (was.kind !== "owner-session" || made.has(key) || !inRange(was.date, from, to)) continue;
    const row = { date: was.date, kind: was.kind, session: was.session, before: splitLabel(was), after: "—" };
    // the transcript is there and has no step on that day: the day of the old record was the run date, not the work
    if (scanned.has(was.session) && was.manual !== true) add(key, null, row);
    else rows.push({ ...row, action: "немає журналу: збережено" });
  }
  for (const [key, was] of effective) {
    if (was.kind === "lead-day" && !made.has(key) && inRange(was.date, from, to)) rows.push({ date: was.date, kind: was.kind, session: "ведучий", before: splitLabel(was), after: "—", action: "немає журналу: збережено" });
  }
  rows.sort((a, b) => a.date.localeCompare(b.date) || a.kind.localeCompare(b.kind) || a.session.localeCompare(b.session));
  return { rows, lines };
}

const tableOf = (rows) => ["| Дата | Запис | Сесія | Було | Стало | Дія |", "| --- | --- | --- | --- | --- | --- |", ...rows.map((r) => `| ${r.date} | ${r.kind} | ${r.session} | ${r.before} | ${r.after} | ${r.action} |`)];

/**
 * The `retro` command. `opts`: projects, cloud[], lead, jsonl, from, to, prices (already read), dry-run.
 * `io`: stdout, stderr, readFile, appendFile. Returns the exit code.
 */
export function runRetro(opts, io, { prices }) {
  for (const k of ["from", "to"]) if (opts[k] !== undefined && !DATE.test(opts[k])) throw new UsageError(`--${k} needs YYYY-MM-DD`);
  if (!opts.jsonl) throw new UsageError("retro needs --jsonl <journal>");
  if (!opts.projects && !opts.cloud?.length) throw new UsageError("retro needs --projects <Claude Code projects dir> and/or --cloud <events.json …>");
  const lead = new Set((opts.lead ?? "").split(",").filter(Boolean));
  const exists = io.exists ?? ((p) => fs.existsSync(p));
  const readFile = io.readFile ?? ((p) => fs.readFileSync(p, "utf8"));
  const readLog = io.readLog ?? readFile; // transcripts: lines, not one string (lib.mjs `fileLines`)
  const appendFile = io.appendFile ?? ((p, text) => fs.appendFileSync(p, text, "utf8"));
  const old = exists(opts.jsonl) ? readFile(opts.jsonl) : "";
  let journal;
  try {
    journal = parseRecords(old, opts.jsonl, { raw: true });
  } catch (e) {
    throw new UsageError(e.message);
  }
  const defects = defectPrs(applyCorrections(journal));
  const headOf = lazyHeads(io.gh);
  const fresh = [];
  const scanned = new Set();
  const leadTexts = [];
  let skipped = 0;
  if (opts.projects) {
    for (const p of projectsOf(opts.projects)) {
      for (const id of p.ids) {
        const files = sessionFiles(p.dir, id);
        let main;
        try {
          main = readLog(files[0]);
        } catch {
          continue;
        }
        if (!localInScope(p.name, sessionMeta(main).title)) {
          skipped++;
          continue;
        }
        if (lead.has(id)) {
          leadTexts.push(main);
          continue;
        }
        scanned.add(id);
        fresh.push(...localSessionRecords(files, id, { prices, defects, headOf, readFile: readLog, warn: io.stderr }));
      }
    }
  }
  for (const [i, f] of (opts.cloud ?? []).entries()) {
    let json;
    try {
      json = JSON.parse(readFile(f));
    } catch {
      throw new UsageError(`--cloud file ${i + 1}: cannot read it or not JSON`);
    }
    if (cloudInScope(json) === false) {
      skipped++;
      io.stderr(`skipped --cloud file ${i + 1}: not a Willowsum session`);
      continue;
    }
    const c = cloudSession(json);
    if (!c) {
      io.stderr(`--cloud file ${i + 1}: no session id or no events: its record stays as it is`);
      continue;
    }
    scanned.add(c.id);
    for (const r of localSessionRecords(["cloud"], c.id, { prices, defects, headOf, readFile: () => c.text, warn: io.stderr })) {
      fresh.push({ ...r, source: "cloud", title: c.title ? redact(c.title, 80) || null : null });
    }
  }
  if (leadTexts.length) fresh.push(...leadRecords(leadTexts, { prices }));
  const clean = [];
  for (const r of fresh) {
    const c = r.kind === "owner-session" ? cleanRecord(r) : r;
    if (c) clean.push(c);
    else io.stderr("a record failed validation and was dropped");
  }
  const { rows, lines } = planCorrections({ fresh: clean, scanned, journal, from: opts.from, to: opts.to });
  for (const l of tableOf(rows)) io.stdout(l);
  if (skipped) io.stderr(`${skipped} sessions outside Willowsum were skipped`);
  if (!lines.length) {
    io.stderr("nothing to append");
    return 0;
  }
  if (opts["dry-run"]) {
    io.stderr(`dry run: ${lines.length} correction lines would be appended; ${opts.jsonl} is not changed`);
    return 0;
  }
  appendFile(opts.jsonl, `${old && !old.endsWith("\n") ? "\n" : ""}${lines.map((l) => JSON.stringify(l)).join("\n")}\n`);
  io.stderr(`appended ${lines.length} correction lines to ${opts.jsonl}`);
  return 0;
}
