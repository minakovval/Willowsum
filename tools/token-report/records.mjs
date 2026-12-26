// Створено: 2026-12-03
// PRC-02, А2 (owner, 2026-12-03, docs/decisions/log/2026-12-03-owner-sp-standard-and-tracking.md, §3 «Сирі дані»):
// the JSONL record of a PR and the lead's day — the source of truth; Markdown rows are only a view of it.
// Pure functions; README.md, «JSONL-записи (схема 2)». Zero dependencies, Node 22.
import { readSp, spOfLines } from "../pr-rules/lib/sp-line.mjs";
import { readWorkKind as readWorkKindLine, WORK_KINDS as LINE_KINDS } from "../pr-rules/lib/work-kind.mjs";
import { columnOf, directionNames, sessionDirectionNames } from "../pr-rules/lib/directions.mjs";
import { findMentions } from "../req-check/lib/coverage.mjs";
import { cleanExtra, extraErrors, prDirection } from "./extras.mjs";

export const RECORD_SCHEMA = 2;
/** The «Вид роботи» values (owner decision 2026-12-07 added «дефект»); one list with the description check. */
export const WORK_KINDS = LINE_KINDS;
/** Category of an owner session (owner, 2026-12-11): «Вимоги» (work on requirements; the name is approved by the owner on 2026-12-11: «Вимоги», one constant) by default, or one of the PR work kinds. */
export const REQUIREMENTS_CATEGORY = "Вимоги";
export const OWNER_CATEGORIES = [REQUIREMENTS_CATEGORY, ...LINE_KINDS];
/**
 * A `split` key is a direction of the directory (`docs/process/directions.json`, АН-1), the work-axis key «Дефекти» (`steps.mjs`),
 * a key of an old record (before 2026-12-17: the four step categories «Розробка», «Процеси», «Ведучий» and the old owner categories).
 */
const OLD_COLUMN = { Розробка: "work", Дефекти: "work", Вимоги: "requirements", Процеси: "overhead", Ведучий: "overhead", робота: "work", дефект: "work", накладні: "overhead", "зміна обсягу": "scope" };
export const SPLIT_KEYS = [...new Set([...Object.keys(OLD_COLUMN), ...directionNames(), ...sessionDirectionNames()])];
/** Dashboard column (`work`, `overhead`, `scope`, `requirements`) of every split key: a direction's by its group (АН-1; Q-090). */
const COLUMN_OF = { dev: "work", req: "requirements", proc: "overhead", lead: "overhead" };
export const SPLIT_COLUMN = Object.freeze({ ...OLD_COLUMN, ...Object.fromEntries([...directionNames(), ...sessionDirectionNames()].map((n) => [n, COLUMN_OF[columnOf(n)]])) });

/** A split as stored: known keys, positive whole percents adding up to 100 (the journal is public: nothing else gets in). */
export const validSplit = (s) => Boolean(s) && typeof s === "object" && !Array.isArray(s) && Object.keys(s).length > 0 && Object.entries(s).every(([k, v]) => Object.hasOwn(SPLIT_COLUMN, k) && Number.isInteger(v) && v > 0) && Object.values(s).reduce((a, b) => a + b, 0) === 100;

/** Causes of a lead turn (`wakes.mjs` CAUSES), the keys of `coord.cause`. */
export const COORD_CAUSES = ["agent", "workflow", "background", "github", "merge", "owner", "platform"];
const permille = (o, key) => Boolean(o) && typeof o === "object" && !Array.isArray(o) && Object.keys(o).length > 0 && Object.keys(o).length <= 400 && Object.entries(o).every(([k, v]) => key(k) && Number.isInteger(v) && v > 0) && Object.values(o).reduce((a, b) => a + b, 0) === 1000;
/** A lead day's `coord` as stored: `pr` ‰ by PR number (`#N`) or «—», `cause` ‰ by COORD_CAUSES; each adds up to 1000, nothing else gets in. */
export const validCoord = (c) => Boolean(c) && typeof c === "object" && !Array.isArray(c) && Object.keys(c).length === 2 && permille(c.pr, (k) => k === "—" || /^#[1-9]\d{0,5}$/.test(k)) && permille(c.cause, (k) => COORD_CAUSES.includes(k));

/** `{ category: percent }` of a record: its `split` (checked), else all of it in its `category` (default «Вимоги»). */
export function effectiveSplit(r) {
  const s = r?.split;
  if (validSplit(s)) return s;
  return { [OWNER_CATEGORIES.includes(r?.category) ? r.category : REQUIREMENTS_CATEGORY]: 100 };
}

/**
 * Generated files — the only list: their lines never count in the actual diff (owner, 2026-12-03, «фактичний diff
 * test/src/doc без згенерованих файлів»). Requirement views and fingerprints (`req-check --views`), the API
 * contract types (`pnpm contract:write`), the lock file, test snapshots and committed screenshots.
 */
export const GENERATED = [
  /^docs\/requirements\/.+\.(poc|poc-v2|mvp|v1|v1-mobile|v2)\.md$/,
  /^docs\/requirements\/.+\.fingerprints\.json$/,
  /^packages\/api-contract\/src\/schema\.ts$/,
  /(^|\/)pnpm-lock\.yaml$/,
  /(^|\/)__snapshots__\//,
  /^docs\/validation\/screenshots\//,
];

/** `test`, `src`, `doc` or `generated` for a repository path. */
export function fileKind(path) {
  if (GENERATED.some((re) => re.test(path))) return "generated";
  if (/(^|\/)(test|tests|__tests__|e2e)\//.test(path) || /\.(test|spec)\.[cm]?[jt]sx?$/.test(path)) return "test";
  if (/\.mdx?$/.test(path) || /^docs\//.test(path)) return "doc";
  return "src";
}

/** Lines added plus deleted per kind, from the `pulls/<N>/files` list (a renamed file counts by its new path). */
export function diffLines(files) {
  const out = { test: 0, src: 0, doc: 0, generated: 0 };
  for (const f of files) out[fileKind(f.filename)] += (f.additions ?? 0) + (f.deletions ?? 0);
  return out;
}

/**
 * Items the PR's tests name for the first time in its diff: the added lines of its test files read with the
 * coverage reader of req-check («BUD-03@PoC AC2»). A file without `patch` (too large for the API) gives nothing.
 */
export function closedItems(files) {
  const added = files
    .filter((f) => fileKind(f.filename) === "test" && typeof f.patch === "string")
    .map((f) => ({ rel: f.filename, text: f.patch.split("\n").filter((l) => l.startsWith("+") && !l.startsWith("+++")).join("\n") }));
  const keys = findMentions(added).map((m) => `${m.id}${m.release ? `@${m.release}` : ""} ${m.kind}${m.n}`);
  return [...new Set(keys)].sort();
}

export { readSp, spOfLines };

/** «Рядок плану: poc-wave-2.md №14» → «poc-wave-2.md №14» (at most 80 characters), or null. */
export function readPlanRow(body) {
  const m = /^[ \t]*(?:[-*][ \t]*)?Рядок плану:[ \t]*(\S[^\n]{0,79}?)[ \t]*$/m.exec(body ?? "");
  return m ? m[1] : null;
}

/** «Вид роботи: накладні» → «накладні», or null; the same reader as the description check (`tools/pr-rules`). */
export const readWorkKind = (body) => readWorkKindLine(body).value;

/** Without a «Вид роботи» line: `процес` → накладні, `вимоги` → зміна обсягу, else робота. */
export const defaultWorkKind = (type) => (type === "процес" ? "накладні" : type === "вимоги" ? "зміна обсягу" : "робота");

/**
 * Process version at a time: `process` of the latest events.json entry with one at or before `at`; «0» before the
 * first (the time before the SP standard).
 */
export function processVersion(events, at) {
  const t = Date.parse(at);
  const hit = (events ?? [])
    .filter((e) => typeof e.process === "string" && Date.parse(e.at) <= t)
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at))
    .pop();
  return hit ? hit.process : "0";
}

/** The model families the journal may store (#1028): the one list in the code; the tests take their exact ids from test/ids.mjs. */
export const FAMILIES = Object.freeze(["opus", "sonnet", "fable", "haiku"]);
/** A transcript record without `message.model` (lib.mjs): the journal keeps it under this name, never hides its tokens. */
export const UNKNOWN_MODEL = "unknown";
/** `<claude>-<family>-<n>` → the family (one of FAMILIES); anything else as it is. The journal stores the family only. */
export const modelFamily = (model) => /^claude-([a-z]+)-/.exec(model)?.[1] ?? model;

const ZERO = () => ({ input: 0, cacheWrite: 0, cacheRead: 0, output: 0 });
const add = (acc, u) => {
  acc.input += u.input_tokens ?? 0;
  acc.cacheWrite += u.cache_creation_input_tokens ?? 0;
  acc.cacheRead += u.cache_read_input_tokens ?? 0;
  acc.output += u.output_tokens ?? 0;
};

/**
 * Tokens by role × model and by working day (UTC date of the call) from `calls`: [{ role, model, at (ms|NaN), usage,
 * advisors? }]. A call without a time goes to the day «—».
 */
export function splitTokens(calls) {
  const byRm = new Map();
  const byDay = new Map();
  const put = (role, exactModel, at, usage) => {
    // a `<synthetic>` message (Claude Code's own notice) has no tokens: it is no model call and no row
    if (exactModel === "<synthetic>" && !Object.values(usage ?? {}).some((v) => typeof v === "number" && v > 0)) return;
    const model = modelFamily(exactModel);
    const k = `${role}\u0000${model}`;
    if (!byRm.has(k)) byRm.set(k, { role, model, ...ZERO() });
    add(byRm.get(k), usage);
    const day = Number.isFinite(at) ? new Date(at).toISOString().slice(0, 10) : "—";
    if (!byDay.has(day)) byDay.set(day, { date: day, ...ZERO() });
    add(byDay.get(day), usage);
  };
  for (const c of calls) {
    put(c.role, c.model, c.at, c.usage);
    for (const a of c.advisors ?? []) put(c.role, a.model, c.at, a.usage);
  }
  return {
    tokens: [...byRm.values()].sort((a, b) => a.role.localeCompare(b.role) || a.model.localeCompare(b.model)),
    days: [...byDay.values()].sort((a, b) => (a.date === "—") - (b.date === "—") || a.date.localeCompare(b.date)),
  };
}

/** The PR record (schema 2). `meta`: { body, files } from GitHub, or nothing when they could not be read. */
export function prRecord({ pr, type, rounds, ci, at, calls, events, work, meta, extra }) {
  const warnings = [];
  const { tokens, days } = splitTokens(calls);
  const sp = meta ? readSp(meta.body) : { value: null, warning: "the PR body could not be read" };
  if (sp.warning) warnings.push(sp.warning);
  const kind = work ?? (meta && readWorkKind(meta.body)) ?? defaultWorkKind(type);
  const plan = meta ? readPlanRow(meta.body) : null;
  if (meta && !plan) warnings.push("no line «Рядок плану: …» in the PR body");
  return {
    record: {
      schema: RECORD_SCHEMA,
      kind: "pr",
      pr: Number(String(pr).replace(/^#/, "")),
      at: Number.isFinite(at) ? new Date(at).toISOString() : null,
      work: kind,
      process: Number.isFinite(at) ? processVersion(events, new Date(at).toISOString()) : null,
      plan,
      sp: sp.value,
      diff: meta ? diffLines(meta.files) : null,
      items: meta ? closedItems(meta.files) : [],
      rounds: Number(rounds),
      ci: Math.round(ci * 10) / 10,
      tokens,
      days,
      // АН-6: the new optional fields (schema stays 2); `type` is no longer written (the direction replaces it)
      ...cleanExtra("pr", { ...(meta ? prDirection(meta.files) : {}), ...extra }),
    },
    warnings,
  };
}

/**
 * PRC-02 (owner, 2026-12-26): the leading of one merged PR by its thread. `seen` is `collectUsage` of the thread's main
 * transcript up to `at` (message.id → { usage, model, advisors, at }); messages from `since` on are counted, the earlier
 * ones only set the cached total. `rewriteShare`: of all cache writes, the part that repeats cached content — in a
 * request whose cache read fell below the previous request's cached total (read + write), min(write, fall).
 * null when the window has no message with tokens: there is never a zero record.
 */
export function threadLeadRecord({ pr, since = null, at, seen }) {
  const from = since ? Date.parse(since) : -Infinity;
  const byFamily = new Map();
  let cached = null;
  let writes = 0;
  let repeats = 0;
  for (const m of seen.values()) {
    const write = m.usage.cache_creation_input_tokens ?? 0;
    const read = m.usage.cache_read_input_tokens ?? 0;
    const fall = cached === null ? 0 : cached - read;
    cached = read + write;
    if (!(m.at >= from)) continue;
    writes += write;
    if (fall > 0) repeats += Math.min(write, fall);
    for (const call of [{ model: m.model, usage: m.usage }, ...(m.advisors ?? [])]) {
      const family = modelFamily(call.model);
      const model = FAMILIES.includes(family) ? family : UNKNOWN_MODEL;
      const t = byFamily.get(model) ?? { model, ...ZERO(), cacheWrite1h: 0 };
      add(t, call.usage);
      t.cacheWrite1h += Math.min(call.usage.cache_creation?.ephemeral_1h_input_tokens ?? 0, call.usage.cache_creation_input_tokens ?? 0);
      byFamily.set(model, t);
    }
  }
  const tokens = [...byFamily.values()].filter((t) => t.input + t.cacheWrite + t.cacheRead + t.output > 0).sort((a, b) => a.model.localeCompare(b.model));
  if (!tokens.length) return null;
  return { schema: RECORD_SCHEMA, kind: "thread-lead", pr, at, since, tokens, rewriteShare: writes ? Math.round((repeats / writes) * 1000) / 1000 : null };
}

/** The lead's own day (owner, 2026-12-03, «щоденний рядок сам ведучий»): tokens by model of the lead transcript. */
export function leadDayRecord(date, calls, split = null, coord = null, extra = null) {
  const { tokens } = splitTokens(calls.map((c) => ({ ...c, role: "L" })));
  // `split` (owner, 2026-12-11): { category: percent } of the day's cost by step; an old record has none (all overhead)
  // `coord` (owner, 2026-12-16): what the coordination went to — ‰ by the PR of each lead turn and by what woke the lead
  return { schema: RECORD_SCHEMA, kind: "lead-day", date, tokens: tokens.map(({ role, ...t }) => t), ...(validSplit(split) ? { split } : {}), ...(validCoord(coord) ? { coord } : {}), ...cleanExtra("lead-day", extra ?? {}) };
}

/** The kinds of a journal line: a record, or a correction line that supersedes the record it names (append-only, #1502/#1505). */
export const KINDS = ["pr", "lead-day", "owner-session", "thread-lead", "research", "correction"];
const KINDS_TEXT = KINDS.join(" | ");
export const CORRECTION_REASON = "retro-step-split";
/** `latest-totals`: an owner-session update (#1495) of a day that already has a correction: appended, never rewritten (sec #1509). */
export const UPDATE_REASON = "latest-totals";
const REV_MAX = 1_000_000;
const CORRECTION_TARGET = /^(?:lead-day \d{4}-\d{2}-\d{2}|owner-session \d{4}-\d{2}-\d{2} [A-Za-z0-9_-]{1,64}|thread-lead pr#[1-9]\d{0,5}|research \d{4}-\d{2}-\d{2} .{1,80})$/;
/** The record kinds a correction line may carry. */
const CORRECTABLE = ["lead-day", "owner-session", "thread-lead", "research"];
const isNumber = (v) => Number.isFinite(v) && v >= 0;

const isTime = (v) => typeof v === "string" && /^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/.test(v) && !Number.isNaN(Date.parse(v));
const isDate = (v) => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`));
const sameKeys = (o, keys) => Object.keys(o).length === keys.length && keys.every((k) => Object.hasOwn(o, k));
/** A plain public topic: letters, digits, spaces and light punctuation; no link, path, id or line break (the journal is public). */
const topic = (v, max) => typeof v === "string" && v.trim() !== "" && [...v].length <= max && /^[\p{L}\p{M}\p{N} ,.:;?!%()«»„“”'’ʼ–—+&-]+$/u.test(v) && !/:\/\/|session|[0-9a-f]{8}-[0-9a-f]{4}/i.test(v);
const TOKEN_KEYS = ["model", "input", "cacheWrite", "cacheRead", "output", "cacheWrite1h"];
export const RESEARCH_ESTIMATED = ["before", "after"];

/** Errors of a `thread-lead` or `research` record (empty = valid); other kinds give none. PRC-02 (owner, 2026-12-26). */
export function kindErrors(r) {
  const errs = [];
  if (r.kind === "thread-lead") {
    if (!sameKeys(r, ["schema", "kind", "pr", "at", "since", "tokens", "rewriteShare"])) errs.push("fields: schema, kind, pr, at, since, tokens, rewriteShare");
    if (!Number.isInteger(r.pr) || r.pr < 1 || r.pr > 999999) errs.push("pr: a PR number");
    if (!isTime(r.at)) errs.push("at: ISO time (UTC, Z)");
    if (r.since !== null && !(isTime(r.since) && r.since <= r.at)) errs.push("since: null or an ISO time not after at");
    const ok = (t) => t && typeof t === "object" && sameKeys(t, TOKEN_KEYS) && TOKEN_KEYS.slice(1).every((k) => Number.isInteger(t[k]) && t[k] >= 0) && t.cacheWrite1h <= t.cacheWrite;
    if (!Array.isArray(r.tokens) || !r.tokens.length || !r.tokens.every(ok)) errs.push("tokens: model and five counts each, cacheWrite1h within cacheWrite");
    if (r.rewriteShare !== null && !(isNumber(r.rewriteShare) && r.rewriteShare <= 1)) errs.push("rewriteShare: 0…1 or null");
  }
  if (r.kind === "research") {
    if (!sameKeys(r, ["schema", "kind", "date", "from", "to", "title", "question", "capUsd", "usd", "estimated"])) errs.push("fields: schema, kind, date, from, to, title, question, capUsd, usd, estimated");
    if (![r.date, r.from, r.to].every(isDate) || r.from > r.to || r.to > r.date) errs.push("date, from, to: YYYY-MM-DD, from ≤ to ≤ date");
    if (!topic(r.title, 80)) errs.push("title: a plain topic of at most 80 characters");
    if (r.question !== null && !topic(r.question, 200)) errs.push("question: null or plain text of at most 200 characters");
    if (r.capUsd !== null && !isNumber(r.capUsd)) errs.push("capUsd: number or null");
    if (!isNumber(r.usd)) errs.push("usd: a non-negative number");
    if (!RESEARCH_ESTIMATED.includes(r.estimated)) errs.push("estimated: before or after");
  }
  return errs;
}

/**
 * The records as token sums read them: `research` is in no sum (part of its money is already in PR records), and the
 * `thread-lead` records of a day become that day's lead (`lead-day` shape). On a day that has a real `lead-day` record
 * the thread ones are left out: the same leading is never counted twice.
 */
export function leadView(records) {
  const have = new Set(records.filter((r) => r.kind === "lead-day").map((r) => r.date));
  const days = new Map();
  const out = [];
  for (const r of records) {
    if (r.kind === "research") continue;
    if (r.kind !== "thread-lead") {
      out.push(r);
      continue;
    }
    const date = r.at.slice(0, 10);
    if (have.has(date)) continue;
    let day = days.get(date);
    if (!day) {
      day = { schema: RECORD_SCHEMA, kind: "lead-day", date, tokens: [] };
      days.set(date, day);
      out.push(day);
    }
    day.tokens.push(...r.tokens);
  }
  return out;
}

/** Errors of one correction line (empty = valid): `{ kind: "correction", target, rev, reason, record }`; `record` null withdraws the target. */
export function correctionErrors(r) {
  const errs = [];
  const keys = ["schema", "kind", "target", "rev", "reason", "record"];
  if (Object.keys(r).some((k) => !keys.includes(k))) errs.push("unknown fields");
  if (typeof r.target !== "string" || !CORRECTION_TARGET.test(r.target)) errs.push("target: `lead-day <date>`, `owner-session <date> <id>`, `thread-lead pr#N` or `research <date> <title>`");
  if (!Number.isInteger(r.rev) || r.rev < 1 || r.rev > REV_MAX) errs.push(`rev: integer from 1 to ${REV_MAX}`);
  if (r.reason !== CORRECTION_REASON && r.reason !== UPDATE_REASON) errs.push(`reason: ${CORRECTION_REASON} or ${UPDATE_REASON}`);
  const rec = r.record;
  // only an owner-session made on the run date can be withdrawn (retro); a lead day is corrected, never removed
  if (rec === null) return typeof r.target === "string" && r.target.startsWith("owner-session ") ? errs : [...errs, "record: null only withdraws an owner-session"];
  if (!rec || typeof rec !== "object" || Array.isArray(rec)) return [...errs, "record: an object or null"];
  if (rec.schema !== RECORD_SCHEMA || !CORRECTABLE.includes(rec.kind)) errs.push("record: a schema-2 lead-day, owner-session, thread-lead or research");
  else if (recordKey(rec) !== r.target) errs.push("record: its key is not the target");
  if (rec.kind === "thread-lead" || rec.kind === "research") return [...errs, ...kindErrors(rec).map((e) => `record.${e}`)];
  if (rec.split !== undefined && !validSplit(rec.split)) errs.push("record.split: known categories, whole percents, sum 100");
  if (rec.coord !== undefined && (rec.kind !== "lead-day" || !validCoord(rec.coord))) errs.push("record.coord: lead-day only, { pr, cause } per mille, sum 1000 each");
  for (const e of extraErrors(rec)) errs.push(`record.${e}`);
  const ok = Array.isArray(rec.tokens) && rec.tokens.every((t) => t && typeof t.model === "string" && ["input", "cacheWrite", "cacheRead", "output"].every((f) => isNumber(t[f])));
  if (!ok) errs.push("record.tokens: model and four non-negative numbers each");
  const roleOk = Array.isArray(rec.tokens) && rec.tokens.every((t) => t?.role === undefined || ["O", "a", "f", "r", "s", "c", "y"].includes(t.role));
  if (!roleOk) errs.push("record.tokens: role O, a, f, r, s or c");
  const prsOk = rec.prs === undefined || (rec.kind === "owner-session" && Array.isArray(rec.prs) && rec.prs.length > 0 && rec.prs.length <= 10 && rec.prs.every((n) => Number.isInteger(n) && n > 0 && n <= 999999));
  if (!prsOk) errs.push("record.prs: up to 10 PR numbers, owner-session only");
  if (rec.kind === "owner-session" && rec.usd !== null && !isNumber(rec.usd)) errs.push("record.usd: number or null");
  return errs;
}

/**
 * The records a reader sees: each valid correction (the highest `rev` per target wins) replaces the record it names, adds it
 * when the journal has none for that day, or withdraws it (`record: null`). Correction lines themselves are not in the result.
 * The file is never rewritten: this is a view over the lines.
 */
export function applyCorrections(records) {
  const latest = new Map();
  // a hand-set (manual) record is corrected only by a hand-set record (sec #1509; journal-check reports the others)
  const manual = new Set(records.filter((r) => r.kind !== "correction" && r.manual === true).map(recordKey));
  for (const r of records) if (r.kind === "correction" && correctionErrors(r).length === 0 && !(manual.has(r.target) && r.record?.manual !== true) && !(latest.get(r.target)?.rev >= r.rev)) latest.set(r.target, r);
  const out = [];
  const done = new Set();
  for (const r of records) {
    if (r.kind === "correction") continue;
    const c = latest.get(recordKey(r));
    if (!c) out.push(r);
    else if (c.record) (out.push(c.record), done.add(c.target));
    else done.add(c.target);
  }
  for (const c of latest.values()) if (!done.has(c.target) && c.record) out.push(c.record);
  return out;
}

/** Records of a JSONL text; throws on a line that is not JSON or not a schema-2 record. Line 1 is 1. `raw`: the lines as they are, corrections included; else the view after `applyCorrections`. */
export function parseRecords(text, path = "token-report.jsonl", { raw = false } = {}) {
  const out = [];
  text.split("\n").forEach((line, i) => {
    if (!line.trim()) return;
    let r;
    try {
      r = JSON.parse(line);
    } catch {
      throw new Error(`${path}:${i + 1}: not JSON`);
    }
    if (r?.schema !== RECORD_SCHEMA || !KINDS.includes(r.kind)) throw new Error(`${path}:${i + 1}: not a schema-2 record (kind ${KINDS_TEXT})`);
    out.push(r);
  });
  return raw ? out : applyCorrections(out);
}

/** Key of a record: one PR record and one thread-lead record per PR, one lead-day record per date. */
export const recordKey = (r) => {
  if (r.kind === "correction") return `correction ${r.target} r${r.rev}`;
  if (r.kind === "pr") return `pr#${r.pr}`;
  if (r.kind === "thread-lead") return `thread-lead pr#${r.pr}`;
  if (r.kind === "owner-session") return `owner-session ${r.date} ${r.session}`;
  return r.kind === "research" ? `research ${r.date} ${r.title}` : `lead-day ${r.date}`;
};

/** USD of a token sum by the price table (USD per 1 M tokens, keyed by family); a family not in the table → null. An old row with an exact id is looked up by its family. */
export function costOf(t, prices) {
  const p = prices.models[modelFamily(t.model)] ?? prices.models[t.model];
  if (!p) return null;
  // `cacheWrite1h`: the part of cacheWrite written for one hour, at its own price; a record without it keeps its price
  const hour = t.cacheWrite1h ?? 0;
  return (t.input * p.input + (t.cacheWrite - hour) * p.cacheWrite + hour * (p.cacheWrite1h ?? p.cacheWrite) + t.cacheRead * p.cacheRead + t.output * p.output) / 1e6;
}

/** «Вимоги 60 %, Розробка 40 %»; one category alone is its plain name. */
const splitText = (r) => {
  const e = Object.entries(effectiveSplit(r));
  return e.length === 1 ? e[0][0] : e.map(([k, v]) => `${k} ${v} %`).join(", ");
};

const mln = (n) => (Math.round(n / 1e5) / 10).toFixed(1).replace(".", ",");

/** The extra cells of a #180 «PR» row: «SP», «Рядки test/src/doc», «Вид роботи». */
export function extraCells(record) {
  const sp = record.sp ? `${record.sp.sp} (${record.sp.p10}–${record.sp.p90})` : "—";
  const diff = record.diff ? `${record.diff.test}/${record.diff.src}/${record.diff.doc}` : "—";
  return { SP: sp, "Рядки test/src/doc": diff, "Вид роботи": record.work };
}

/** The Markdown view of the records: one line per PR, lead day and owner session, USD by the price table of `prices.version`. */
export function renderView(records, prices) {
  const usd = (ts) => {
    const all = ts.map((t) => costOf(t, prices));
    return all.some((x) => x === null) ? "—" : all.reduce((a, b) => a + b, 0).toFixed(2).replace(".", ",");
  };
  const lines = [
    `Ціни: версія ${prices.version}.`,
    "",
    "| Запис | Вид роботи | Процес | Рядок плану | SP (P10–P90) | Рядки test/src/doc | Пункти | cache read, млн | ≈ USD | Дні |",
    "| --- | --- | --- | --- | --- | --- | ---: | ---: | ---: | --- |",
  ];
  for (const r of records) {
    if (r.kind === "research") {
      lines.push(`| дослідження «${r.title}» ${r.from} – ${r.to} | ${r.estimated === "after" ? "оцінено після роботи" : "оцінено до роботи"} | — | — | — | — | — | — | ${String(r.usd.toFixed(2)).replace(".", ",")} | ${r.date} |`);
      continue;
    }
    const cr = mln(r.tokens.reduce((a, t) => a + t.cacheRead, 0));
    if (r.kind === "thread-lead") {
      lines.push(`| ведення треду #${r.pr} | накладні | — | — | — | — | — | ${cr} | ${usd(r.tokens)} | ${r.at.slice(0, 10)} |`);
      continue;
    }
    if (r.kind === "lead-day") {
      lines.push(`| сам ведучий ${r.date} | ${r.split ? splitText(r) : "накладні"} | — | — | — | — | — | ${cr} | ${usd(r.tokens)} | ${r.date} |`);
      continue;
    }
    if (r.kind === "owner-session") {
      lines.push(`| сесія власника ${r.source} ${r.session} | ${splitText(r)} | — | — | — | — | — | ${cr} | ${r.usd === null || r.usd === undefined ? usd(r.tokens) : String(r.usd.toFixed(2)).replace(".", ",")} | ${r.date} |`);
      continue;
    }
    const x = extraCells(r);
    const days = r.days.map((d) => `${d.date.slice(5)} ${mln(d.cacheRead)}`).join("; ");
    lines.push(`| #${r.pr} | ${r.work} | ${r.process} | ${(r.plan ?? "—").replace(/\|/g, "\\|")} | ${x.SP} | ${x["Рядки test/src/doc"]} | ${r.items.length} | ${cr} | ${usd(r.tokens)} | ${days || "—"} |`);
  }
  return lines;
}
