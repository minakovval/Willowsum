// Створено: 2026-12-18
// Мікрореліз dev-analytics, рядок A5 (АН-6, АН-15; docs/plans/release-dev-analytics.md): the new optional fields of the
// journal records (schema stays 2) and the «про запас» cards read from the logs (Q-077). Numbers, closed lists and short
// hashes only — never a line of a log (the journal is public). README.md, «Нові поля записів». Pure functions, Node 22.
import crypto from "node:crypto";
import { countedLines, directionNames, repoPath, sessionDirectionNames } from "../pr-rules/lib/directions.mjs";

/** Closed list of the reasons of a second round (`round2` of a PR record). */
export const ROUND2_REASONS = ["review", "security", "ci", "conflict", "owner"];
/**
 * A rule file an agent may read: the only paths `rulesRead` stores (the journal is public: no other path gets in). Every
 * segment starts with a letter, digit, `_` or `-` (no `.`/`..` segment), and `.claude/` is limited to its rule folders
 * (never `.claude/projects/…`, whose names carry the local home path).
 */
export const RULE_FILE = /^(?:AGENTS\.md|CLAUDE\.md|\.claude\/(?:settings\.json|(?:agents|references|skills|workflows)(?:\/[A-Za-z0-9_-][A-Za-z0-9_.-]{0,80}){1,6})|docs\/process\/[A-Za-z0-9_-][A-Za-z0-9_.-]{0,80})$/;

const int = (max) => (v) => Number.isInteger(v) && v >= 0 && v <= max;
const oneOf = (list) => (v) => list.includes(v);
const DIR_MAX = 1e7;
const dirLines = (v) => Boolean(v) && typeof v === "object" && !Array.isArray(v) && Object.keys(v).length > 0 && Object.entries(v).every(([k, n]) => directionNames().includes(k) && Number.isInteger(n) && n > 0 && n <= DIR_MAX);

/** field → { kinds it may appear on, check }. One table: the validator, the cleaner and the README follow it. */
export const EXTRA_FIELDS = {
  // АН-6: PR record
  dir: { kinds: ["pr"], ok: oneOf(directionNames()) },
  dirLines: { kinds: ["pr"], ok: dirLines },
  syncs: { kinds: ["pr"], ok: int(99) },
  dur: { kinds: ["pr"], ok: int(525_600) },
  round2: { kinds: ["pr"], ok: oneOf(ROUND2_REASONS) },
  // А7 turns and context of the runs, А8 runs without a result, А9 brief size and rules version, А10 rule files read
  turns: { kinds: ["pr"], ok: int(100_000) },
  ctx: { kinds: ["pr"], ok: int(10_000_000) },
  empty: { kinds: ["pr"], ok: int(99) },
  brief: { kinds: ["pr"], ok: int(10_000_000) },
  rules: { kinds: ["pr"], ok: (v) => typeof v === "string" && /^[0-9a-f]{8}$/.test(v) },
  rulesRead: { kinds: ["pr"], ok: (v) => Array.isArray(v) && v.length <= 60 && new Set(v).size === v.length && v.every((p) => typeof p === "string" && RULE_FILE.test(p)) },
  // В8 compactions and restarts of the lead, В9 waiting
  compactions: { kinds: ["lead-day"], ok: int(999) },
  restarts: { kinds: ["lead-day"], ok: int(999) },
  waitMin: { kinds: ["lead-day"], ok: int(100_000) },
  // АН-6/АН-15: direction of an owner session (closed list); Г7: the owner's active time
  sessionDir: { kinds: ["owner-session"], key: "dir", ok: oneOf([...directionNames(), ...sessionDirectionNames()]) },
  activeMin: { kinds: ["owner-session"], ok: int(100_000) },
};
const keyOf = (name) => EXTRA_FIELDS[name].key ?? name;
/** The record key of each field of a kind. */
const fieldsOf = (kind) => Object.entries(EXTRA_FIELDS).filter(([, f]) => f.kinds.includes(kind)).map(([name]) => [keyOf(name), EXTRA_FIELDS[name]]);

/** Errors of the new fields of one record (empty = valid or none): a wrong value, or a field of another record kind. */
export function extraErrors(r) {
  const errs = [];
  const mine = new Map(fieldsOf(r.kind));
  for (const [name, f] of Object.entries(EXTRA_FIELDS)) {
    const key = keyOf(name);
    if (r[key] === undefined) continue;
    if (!f.kinds.includes(r.kind)) {
      // `dir` is both a PR and an owner-session field
      if (!mine.has(key)) errs.push(`${key}: not a field of a ${r.kind} record`);
      continue;
    }
    if (!f.ok(r[key])) errs.push(`${key}: invalid value`);
  }
  return [...new Set(errs)];
}

/** `fields` cleaned for a record of `kind`: only the known fields with a valid value (a bad value never reaches the journal). */
export function cleanExtra(kind, fields = {}) {
  const out = {};
  for (const [key, f] of fieldsOf(kind)) if (fields[key] !== undefined && f.ok(fields[key])) out[key] = fields[key];
  return out;
}

/** `dir` and `dirLines` of a PR from the `pulls/<N>/files` list (АН-1 directory: tests and generated files are not counted). */
export function prDirection(files) {
  const counted = countedLines((files ?? []).map((f) => ({ path: f.filename, lines: (f.additions ?? 0) + (f.deletions ?? 0) })));
  const total = [...counted.values()].reduce((a, b) => a + b, 0);
  if (!total) return {};
  const sorted = [...counted].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  return { dir: sorted[0][0], dirLines: Object.fromEntries(sorted) };
}

/** The `dir` of an owner session: its biggest part of the split that is a direction (АН-15); none for an old category. */
export function sessionDirection(split) {
  const names = new Set([...directionNames(), ...sessionDirectionNames()]);
  const best = Object.entries(split ?? {}).filter(([k, v]) => names.has(k) && v > 0).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0];
  return best ? { dir: best[0] } : {};
}

/** The closed `round2` reason of a ledger reason text (free words of the author), or nothing. */
export function round2Reason(text) {
  const t = String(text ?? "").toLowerCase();
  if (!t) return undefined;
  if (/secur|безпек/.test(t)) return "security";
  if (/conflict|конфлікт|sync|синхрон/.test(t)) return "conflict";
  if (/\bci\b/.test(t)) return "ci";
  if (/owner|власник/.test(t)) return "owner";
  if (/review|рецензі|finding|зауваж/.test(t)) return "review";
  return undefined;
}

/** First 8 hex digits of the SHA-256 of the rule files' text: the version of the rules an agent worked under (А9). */
export const rulesVersion = (...texts) => crypto.createHash("sha256").update(texts.join("\u0000")).digest("hex").slice(0, 8);

const records = (text) => {
  const out = [];
  // a log is text, or the lines of a large file (`fileLines`), never held as one string
  for (const line of typeof text === "string" ? text.split("\n") : (text ?? [])) {
    if (!line.trim()) continue;
    try {
      const rec = JSON.parse(line);
      if (rec && typeof rec === "object" && !Array.isArray(rec)) out.push(rec); // `null`, numbers, arrays: not a record
    } catch {
      // not JSON: the usage reader reports it; the facts skip it
    }
  }
  return out;
};
const blocks = (rec) => (Array.isArray(rec.message?.content) ? rec.message.content : []);
const isToolResult = (rec) => blocks(rec).some((b) => b?.type === "tool_result");
const textLength = (rec) => {
  const c = rec.message?.content;
  return typeof c === "string" ? c.length : blocks(rec).filter((b) => b?.type === "text").reduce((n, b) => n + (typeof b.text === "string" ? b.text.length : 0), 0);
};

/**
 * Facts of one agent run from its log (А7 turns and context, А8 no result, А9 brief size, А10 rule files read): `turns` model
 * calls, `ctx` the biggest context of a call (input + cache write + cache read), `brief` characters of the first prompt,
 * `empty` the run ended without a text answer, `rulesRead` rule files it read. Only numbers and rule-file paths leave it.
 */
export function runFacts(text) {
  const ids = new Set();
  const read = new Set();
  let ctx = 0;
  let brief = null;
  let last = null;
  let anon = 0;
  for (const rec of records(text)) {
    if (rec.type === "user" && brief === null && !isToolResult(rec)) brief = textLength(rec);
    if (rec.type !== "assistant") continue;
    const u = rec.message?.usage;
    if (u) {
      const id = rec.message.id ?? `#${anon++}`;
      if (!ids.has(id)) ids.add(id);
      ctx = Math.max(ctx, (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0));
    }
    for (const b of blocks(rec)) {
      const file = b?.type === "tool_use" && b.name === "Read" ? b.input?.file_path : undefined;
      if (typeof file === "string" && RULE_FILE.test(repoPath(file))) read.add(repoPath(file));
    }
    last = rec;
  }
  const answered = last ? blocks(last).some((b) => b?.type === "text" && typeof b.text === "string" && b.text.trim() !== "") : false;
  return { turns: ids.size, ctx, brief: brief ?? 0, empty: !answered, rulesRead: [...read].sort() };
}

/** The PR fields of the runs of a PR: turns and briefs added up, the biggest context, runs without a result, rule files read by any run. */
export function prRunFields(runs) {
  const list = (runs ?? []).filter(Boolean);
  if (!list.length) return {};
  const read = [...new Set(list.flatMap((r) => r.rulesRead))].sort();
  return { turns: list.reduce((n, r) => n + r.turns, 0), ctx: Math.max(...list.map((r) => r.ctx)), empty: list.filter((r) => r.empty).length, brief: list.reduce((n, r) => n + r.brief, 0), ...(read.length ? { rulesRead: read } : {}) };
}

const GAP_MIN_MS = 60_000;
const GAP_MAX_MS = 12 * 3_600_000;

/**
 * Facts of the lead's day from his transcript, within `[since, until)` (В8, В9): `compactions` of the context, `restarts`
 * (a new `sessionId` in the log), `waitMin` minutes the lead idled between his last answer and the next prompt (a gap from
 * one minute to 12 hours). The log shape of compaction and restart is not verified against a real log: README «Нові поля».
 */
export function leadFacts(text, { since, until } = {}) {
  const from = since ? Date.parse(since) : -Infinity;
  const to = until ? Date.parse(until) : Infinity;
  let compactions = 0;
  let waitMs = 0;
  let prev = null;
  const sessions = new Set();
  for (const rec of records(text)) {
    if (rec.isSidechain === true) continue;
    const at = Date.parse(rec.timestamp ?? "");
    if (!(at >= from && at < to)) continue;
    if (rec.isCompactSummary === true || rec.subtype === "compact_boundary") {
      compactions++;
      continue; // the summary is Claude Code's own record, not a prompt
    }
    if (typeof rec.sessionId === "string") sessions.add(rec.sessionId);
    if (rec.type === "user" && !isToolResult(rec) && prev && prev.type === "assistant" && !blocks(prev.rec).some((b) => b?.type === "tool_use")) {
      const gap = at - prev.at;
      if (gap >= GAP_MIN_MS && gap <= GAP_MAX_MS) waitMs += gap;
    }
    if (rec.type === "user" || rec.type === "assistant") prev = { type: rec.type, at, rec };
  }
  return { compactions, restarts: Math.max(0, sessions.size - 1), waitMin: Math.round(waitMs / 60_000) };
}

/** Г7: the minutes of a UTC `date` in which the log has a record — the time an owner session was active. */
export function activeMinutes(texts, date) {
  const minutes = new Set();
  for (const text of [].concat(texts)) {
    for (const rec of records(text)) {
      const at = Date.parse(rec.timestamp ?? "");
      if (Number.isFinite(at) && new Date(at).toISOString().slice(0, 10) === date) minutes.add(Math.floor(at / 60_000));
    }
  }
  return minutes.size;
}
