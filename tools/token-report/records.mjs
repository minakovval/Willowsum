// Створено: 2026-12-03
// PRC-02, А2 (owner, 2026-12-03, docs/decisions/log/2026-12-03-owner-sp-standard-and-tracking.md, §3 «Сирі дані»):
// the JSONL record of a PR and the lead's day — the source of truth; Markdown rows are only a view of it.
// Pure functions; README.md, «JSONL-записи (схема 2)». Zero dependencies, Node 22.
import { findMentions } from "../req-check/lib/coverage.mjs";

export const RECORD_SCHEMA = 2;
export const WORK_KINDS = ["робота", "накладні", "зміна обсягу"];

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

const FIB = [1, 2, 3, 5, 8, 13, 21, 34];
/** SP of the owner's standard: (lines / 100)^0.72, the nearest Fibonacci number (100 → 1, 1 000 → 5, 3 500 → 13). */
export function spOfLines(lines) {
  const x = (lines / 100) ** 0.72;
  return FIB.reduce((best, f) => (Math.abs(f - x) < Math.abs(best - x) ? f : best), FIB[0]);
}

const NUM = "(\\d[\\d\\u00a0\\u202f ]*)";
const SP_LINE = new RegExp(
  `^[ \\t]*(?:[-*][ \\t]*)?(?:\\*\\*)?SP:?(?:\\*\\*)?:?[ \\t]*(\\d+)[ \\t]*\\(\\s*P10\\s*${NUM}\\s*[·,;/]\\s*P50\\s*${NUM}\\s*[·,;/]\\s*P90\\s*${NUM}(?:\\s*рядків)?\\s*\\)`,
  "m",
);
const toInt = (s) => Number(s.replace(/[\s  ]/g, ""));

/**
 * The SP line of a PR body: «SP: 5 (P10 300 · P50 1 000 · P90 2 000 рядків)» — P10/P50/P90 are expected diff lines of
 * the blind estimate. Returns { value: {sp, p10, p50, p90} | null, warning? }: a missing or malformed line is a warning.
 */
export function readSp(body) {
  const m = SP_LINE.exec(body ?? "");
  if (!m) return { value: null, warning: "no line «SP: N (P10 a · P50 b · P90 c рядків)» in the PR body" };
  const [sp, p10, p50, p90] = [Number(m[1]), toInt(m[2]), toInt(m[3]), toInt(m[4])];
  if (!FIB.includes(sp) || !(p10 <= p50 && p50 <= p90) || p10 <= 0) {
    return { value: null, warning: `the SP line «${m[0].trim()}» is not SP ∈ {${FIB.join(", ")}} with 0 < P10 ≤ P50 ≤ P90` };
  }
  const value = { sp, p10, p50, p90 };
  const want = spOfLines(p50);
  return want === sp ? { value } : { value, warning: `SP ${sp} differs from the standard for P50 ${p50} lines (${want}); kept as written` };
}

/** «Рядок плану: poc-wave-2.md №14» → «poc-wave-2.md №14» (at most 80 characters), or null. */
export function readPlanRow(body) {
  const m = /^[ \t]*(?:[-*][ \t]*)?Рядок плану:[ \t]*(\S[^\n]{0,79}?)[ \t]*$/m.exec(body ?? "");
  return m ? m[1] : null;
}

/** «Вид роботи: накладні» → «накладні», or null. */
export function readWorkKind(body) {
  const m = /^[ \t]*(?:[-*][ \t]*)?Вид роботи:[ \t]*(робота|накладні|зміна обсягу)[ \t]*$/m.exec(body ?? "");
  return m ? m[1] : null;
}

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
  const put = (role, model, at, usage) => {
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
export function prRecord({ pr, type, rounds, ci, at, calls, events, work, meta }) {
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
      type,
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
    },
    warnings,
  };
}

/** The lead's own day (owner, 2026-12-03, «щоденний рядок сам ведучий»): tokens by model of the lead transcript. */
export function leadDayRecord(date, calls) {
  const { tokens } = splitTokens(calls.map((c) => ({ ...c, role: "L" })));
  return { schema: RECORD_SCHEMA, kind: "lead-day", date, tokens: tokens.map(({ role, ...t }) => t) };
}

/** Records of a JSONL text; throws on a line that is not JSON or not a schema-2 record. Line 1 is 1. */
export function parseRecords(text, path = "token-report.jsonl") {
  const out = [];
  text.split("\n").forEach((line, i) => {
    if (!line.trim()) return;
    let r;
    try {
      r = JSON.parse(line);
    } catch {
      throw new Error(`${path}:${i + 1}: not JSON`);
    }
    if (r?.schema !== RECORD_SCHEMA || !["pr", "lead-day"].includes(r.kind)) throw new Error(`${path}:${i + 1}: not a schema-2 record (kind pr | lead-day)`);
    out.push(r);
  });
  return out;
}

/** Key of a record: one PR record per PR, one lead-day record per date. */
export const recordKey = (r) => (r.kind === "pr" ? `pr#${r.pr}` : `lead-day ${r.date}`);

/** USD of a token sum by the price table (USD per 1 M tokens); a model not in the table → null. */
export function costOf(t, prices) {
  const p = prices.models[t.model];
  if (!p) return null;
  return (t.input * p.input + t.cacheWrite * p.cacheWrite + t.cacheRead * p.cacheRead + t.output * p.output) / 1e6;
}

const mln = (n) => (Math.round(n / 1e5) / 10).toFixed(1).replace(".", ",");

/** The extra cells of a #180 «PR» row: «SP», «Рядки test/src/doc», «Вид роботи». */
export function extraCells(record) {
  const sp = record.sp ? `${record.sp.sp} (${record.sp.p10}–${record.sp.p90})` : "—";
  const diff = record.diff ? `${record.diff.test}/${record.diff.src}/${record.diff.doc}` : "—";
  return { SP: sp, "Рядки test/src/doc": diff, "Вид роботи": record.work };
}

/** The Markdown view of the records: one line per PR and per lead day, USD by the price table of `prices.version`. */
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
    const cr = mln(r.tokens.reduce((a, t) => a + t.cacheRead, 0));
    if (r.kind === "lead-day") {
      lines.push(`| сам ведучий ${r.date} | накладні | — | — | — | — | — | ${cr} | ${usd(r.tokens)} | ${r.date} |`);
      continue;
    }
    const x = extraCells(r);
    const days = r.days.map((d) => `${d.date.slice(5)} ${mln(d.cacheRead)}`).join("; ");
    lines.push(`| #${r.pr} | ${r.work} | ${r.process} | ${(r.plan ?? "—").replace(/\|/g, "\\|")} | ${x.SP} | ${x["Рядки test/src/doc"]} | ${r.items.length} | ${cr} | ${usd(r.tokens)} | ${days || "—"} |`);
  }
  return lines;
}
