// Створено: 2026-12-03
// PRC-02, А2 (owner, 2026-12-03, «давай трекати все»): the daily blind forecast journal and the daily weekly-limit
// snapshot (docs/metrics/*.jsonl) and the token-report records — schema checks and the append-only rule.
// README.md, «Журнали docs/metrics». Pure functions; `journal-check` in lib.mjs reads the files.
import { extraErrors } from "./extras.mjs";
import { correctionErrors, FAMILIES, KINDS, kindErrors, parseRecords, recordKey, UNKNOWN_MODEL, validCoord } from "./records.mjs";

export const JOURNALS = {
  forecast: "docs/metrics/forecast-journal.jsonl",
  limits: "docs/metrics/limit-snapshots.jsonl",
  tokens: "docs/metrics/token-report.jsonl",
};

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const isDate = (v) => typeof v === "string" && DATE.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`));
const isTime = (v) => typeof v === "string" && /^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/.test(v) && !Number.isNaN(Date.parse(v));
const isCount = (v) => Number.isInteger(v) && v >= 0;
const isNum = (v) => typeof v === "number" && Number.isFinite(v) && v >= 0;
const only = (o, keys) => Object.keys(o).filter((k) => !keys.includes(k));

/** A count forecast: P80 (the cautious one) is not more than P50. */
function countPair(x, where, errs) {
  if (!x || !isCount(x.p50) || !isCount(x.p80)) return errs.push(`${where}: needs integer p50 and p80`);
  if (x.p80 > x.p50) errs.push(`${where}: p80 ${x.p80} > p50 ${x.p50} (P80 is the cautious count)`);
}

/** A date forecast: P80 is not earlier than P50. */
function datePair(x, where, errs) {
  if (!x || !isDate(x.p50) || !isDate(x.p80)) return errs.push(`${where}: needs dates p50 and p80`);
  if (x.p80 < x.p50) errs.push(`${where}: p80 ${x.p80} is before p50 ${x.p50} (P80 is the cautious date)`);
}

/** Errors of one forecast-journal line (schema 1). */
export function forecastErrors(r) {
  const errs = [];
  const keys = ["schema", "date", "at", "process", "wave", "weekEnd", "forecast", "dashboard", "baseline", "note"];
  if (r.schema !== 1) errs.push("schema must be 1");
  if (only(r, keys).length) errs.push(`unknown fields: ${only(r, keys).join(", ")}`);
  if (!isDate(r.date)) errs.push("date: YYYY-MM-DD");
  if (!isTime(r.at) || r.at.slice(0, 10) !== r.date) errs.push("at: ISO time (UTC, Z) of the same date");
  if (typeof r.process !== "string" || typeof r.wave !== "string" || !r.wave) errs.push("process and wave: strings");
  if (!isDate(r.weekEnd) || r.weekEnd < r.date) errs.push("weekEnd: a date not before date");
  const f = r.forecast ?? {};
  countPair(f.pr20, "forecast.pr20", errs);
  countPair(f.week, "forecast.week", errs);
  datePair(f.wave, "forecast.wave", errs);
  const d = r.dashboard ?? {};
  if (!r.dashboard || !(d.pr20 === null || isCount(d.pr20)) || !(d.week === null || isCount(d.week)) || !(d.wave === null || isDate(d.wave))) {
    errs.push("dashboard: { pr20: count|null, week: count|null, wave: date|null }");
  }
  const b = r.baseline ?? {};
  if (!r.baseline || !isNum(b.pace5d) || !isCount(b.week) || !(b.wave === null || isDate(b.wave))) {
    errs.push("baseline: { pace5d: items per working day, week: count, wave: date|null }");
  }
  if (r.note !== undefined && (typeof r.note !== "string" || [...r.note].length > 200)) errs.push("note: at most 200 characters");
  return errs;
}

/** Errors of one weekly-limit snapshot line (schema 1). */
export function limitErrors(r) {
  const errs = [];
  const keys = ["schema", "date", "at", "weeklyUsedPct", "resetAt", "projectTokens", "otherTokens", "note"];
  if (r.schema !== 1) errs.push("schema must be 1");
  if (only(r, keys).length) errs.push(`unknown fields: ${only(r, keys).join(", ")}`);
  if (!isDate(r.date)) errs.push("date: YYYY-MM-DD");
  if (!isTime(r.at) || r.at.slice(0, 10) !== r.date) errs.push("at: ISO time (UTC, Z) of the same date");
  if (!isNum(r.weeklyUsedPct) || r.weeklyUsedPct > 100) errs.push("weeklyUsedPct: 0…100");
  if (!isTime(r.resetAt) || r.resetAt < r.at) errs.push("resetAt: ISO time of the next weekly reset, not before at");
  if (!isCount(r.projectTokens)) errs.push("projectTokens: integer");
  if (!(r.otherTokens === null || isCount(r.otherTokens))) errs.push("otherTokens: integer or null (unknown)");
  if (r.note !== undefined && (typeof r.note !== "string" || [...r.note].length > 200)) errs.push("note: at most 200 characters");
  return errs;
}

/** JSON lines of a journal; a blank line is an error (append-only files have none). */
function lines(text, path, errs) {
  const out = [];
  const all = text.split("\n");
  if (all[all.length - 1] === "") all.pop();
  all.forEach((line, i) => {
    try {
      out.push({ n: i + 1, r: JSON.parse(line) });
    } catch {
      errs.push(`${path}:${i + 1}: not a JSON line`);
    }
  });
  return out;
}

/** Errors of a whole journal: every line valid, one line per date, dates ascending. `kind`: forecast | limits. */
export function journalErrors(kind, text, path = JOURNALS[kind], { newFrom } = {}) {
  const errs = [];
  const check = kind === "forecast" ? forecastErrors : limitErrors;
  let prev = "";
  for (const { n, r } of lines(text, path, errs)) {
    if (!r || typeof r !== "object" || Array.isArray(r)) {
      errs.push(`${path}:${n}: not an object`);
      continue;
    }
    for (const e of check(r)) errs.push(`${path}:${n}: ${e}`);
    if (isDate(r.date) && r.date <= prev) errs.push(`${path}:${n}: date ${r.date} is not after the previous line (${prev}): one line a day, in order`);
    if (isDate(r.date)) prev = r.date;
  }
  // АН-4: only a line after the first `newFrom` ones is reported (its date is still compared with the old line before it)
  if (newFrom === undefined) return errs;
  return errs.filter((e) => Number(e.slice(path.length + 1).split(":")[0]) > newFrom);
}

/** Number of lines of a journal text (a trailing newline is not a line). */
export const lineCount = (text) => (text === undefined || text === "" ? 0 : text.split("\n").length - (text.endsWith("\n") ? 1 : 0));

/**
 * АН-4: the lines of `text` after the first `skip` ones, each as { n (1-based line number), r }; a line that is not
 * JSON is reported at its number in `errs` — only a new line is ever reported, an old one is not re-checked.
 */
function recordLines(text, skip, path, errs) {
  const out = [];
  text.split("\n").forEach((line, i) => {
    if (!line.trim()) return;
    let r;
    try {
      r = JSON.parse(line);
    } catch {
      if (i >= skip) errs.push(`${path}:${i + 1}: not JSON`);
      return;
    }
    if (r?.schema !== 2 || !KINDS.includes(r.kind)) {
      if (i >= skip) errs.push(`${path}:${i + 1}: not a schema-2 record (kind ${KINDS.join(" | ")})`);
      return;
    }
    out.push({ n: i + 1, r });
  });
  return out;
}

/**
 * Errors of the token-report records: schema 2, one record per PR and per lead day. With `newFrom` (АН-4, journal-check
 * --base) only the lines from that 0-based index on are reported, each as `path:N: …`; the older ones are read (a
 * second record of an old key, the hand-set rule) but never reported.
 */
export function recordsErrors(text, path = JOURNALS.tokens, { newFrom } = {}) {
  let records;
  let numbers;
  const errs = [];
  if (newFrom === undefined) {
    try {
      records = parseRecords(text, path, { raw: true });
    } catch (e) {
      return [e.message];
    }
  } else {
    const lines = recordLines(text, newFrom, path, errs);
    records = lines.map((l) => l.r);
    numbers = new Map(lines.map((l) => [l.r, l.n]));
  }
  const seen = new Set();
  // a hand-set record (manual) is corrected only by another hand-set record, never withdrawn (sec #1509)
  const manual = new Set(records.filter((r) => r.kind !== "correction" && r.manual === true).map(recordKey));
  for (const r of records) {
    const before = errs.length;
    if (r.kind === "correction") {
      for (const e of correctionErrors(r)) errs.push(`${path}: correction ${r.target} r${r.rev}: ${e}`);
      if (manual.has(r.target) && r.record?.manual !== true) errs.push(`${path}: correction ${r.target} r${r.rev}: the target is a hand-set (manual) record`);
      if (r.record) for (const t of [...(r.record.tokens ?? []), ...(r.record.other ?? [])]) if (!FAMILIES.includes(t?.model) && t?.model !== UNKNOWN_MODEL) errs.push(`${path}: correction ${r.target} r${r.rev}: model ${JSON.stringify(t?.model)} is not a family name or unknown`);
    }
    // `coord` (owner, 2026-12-16): the journal is public — only PR numbers, «—» and known causes, per mille
    if (r.kind !== "correction" && r.coord !== undefined && (r.kind !== "lead-day" || !validCoord(r.coord))) errs.push(`${path}: record ${recordKey(r)}: coord is lead-day only, { pr, cause } per mille, sum 1000 each`);
    if (r.kind !== "correction") for (const e of kindErrors(r)) errs.push(`${path}: record ${recordKey(r)}: ${e}`);
    // АН-6: the new optional fields — a wrong value or a field of another record kind is an error
    if (r.kind !== "correction") for (const e of extraErrors(r)) errs.push(`${path}: record ${recordKey(r)}: ${e}`);
    if (seen.has(recordKey(r))) errs.push(`${path}: a second record ${recordKey(r)}`);
    seen.add(recordKey(r));
    // #1028: the journal stores the family only; an exact model id (or anything else) would split the dashboard groups
    for (const t of [r.tokens, r.other].flatMap((l) => (Array.isArray(l) ? l : []))) {
      if (!FAMILIES.includes(t?.model) && t?.model !== UNKNOWN_MODEL) errs.push(`${path}: record ${recordKey(r)}: model ${JSON.stringify(t?.model)} is not a family name (${FAMILIES.join(", ")}) or unknown`);
    }
    if (numbers) {
      const n = numbers.get(r);
      const mine = errs.splice(before).map((e) => `${path}:${n}:${e.slice(path.length + 1)}`);
      if (n > newFrom) errs.push(...mine);
    }
  }
  return errs;
}

/** Append-only: the base content is an unchanged prefix of the new content, line by line. */
export function appendOnlyErrors(base, text, path) {
  if (base === undefined || base === "") return [];
  const a = base.split("\n");
  const b = text.split("\n");
  if (a[a.length - 1] === "") a.pop();
  for (let i = 0; i < a.length; i++) {
    if (b[i] !== a[i]) return [`${path}:${i + 1}: a line already on the base was changed or removed — the file is append-only`];
  }
  return [];
}

/**
 * #1182: a `pr` record whose PR was closed before the first day of its `days` is a mis-attributed agent (e.g. a
 * hand-off brief). `closedAt(pr)` → ISO time, null (still open) or undefined (unknown). Pure; the caller supplies it.
 */
export function closedBeforeWorkErrors(text, closedAt, path = JOURNALS.tokens) {
  let records;
  try {
    records = parseRecords(text, path, { raw: true });
  } catch {
    return []; // recordsErrors reports it
  }
  const errs = [];
  for (const r of records) {
    if (r.kind !== "pr") continue;
    const first = (r.days ?? []).map((d) => d.date).filter((d) => DATE.test(d)).sort()[0];
    const closed = first && closedAt(r.pr);
    if (closed && closed.slice(0, 10) < first) errs.push(`${path}: record #${r.pr}: the PR was closed ${closed.slice(0, 10)}, before its first day ${first}`);
  }
  return errs;
}
