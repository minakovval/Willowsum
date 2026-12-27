// Створено: 2026-11-14 · Оновлено: 2026-12-03
// Token and time accounting for the issue «Облік токенів» (#180); owner, 2026-11-14 (#178, comment 6873950124, item 5).
// Per-model split added (owner, 2026-11-15, #178, comment 6894721169); `append` (owner, 2026-11-15, #178, comment 6899108018).
// Note cap and body size cap with `archive` (owner, 2026-11-16, #178, comment 6904503474, proposal 2).
// Advisor calls from `usage.iterations[]` (2026-12-03, docs/reviews/2026-12-03-agent-tooling-evaluation.md).
// Agents from the session meta files instead of a hand-kept ledger, and `wakes` (PRC-02, owner, 2026-12-03): meta.mjs, wakes.mjs.
// Pure functions plus `main` with injected I/O, so the tests need no network. Zero dependencies, Node 22.
import fs from "node:fs";
import { StringDecoder } from "node:string_decoder";
import { corridor, cusum, forecastCalibration, limitRate, limitWeeks, renderDashboardB, tokenShares } from "./dashboard-b.mjs";
import { limitPeriods } from "../progress-dashboard/state-lib.mjs";
import { exitChecklist, renderExitChecklist } from "./exit-poc.mjs";
import { BLOCKING, defects, earliest, issueList, latest, parseRegister, releaseOrder, renderDefects, renderTechDebt, renderWaiting, techDebt, waitingOnOwner } from "./dashboard-blocks.mjs";
import { PLAN_FILE_NAME } from "../pr-rules/lib/sp-line.mjs";
import { calibration, DEFAULT_WINDOW, excludedDays, latestPlanName, parsePlan, planKey, remaining, renderDashboard, spPrice } from "./dashboard.mjs";
import { appendOnlyErrors, closedBeforeWorkErrors, JOURNALS, journalErrors, lineCount, recordsErrors } from "./journal.mjs";
import { logStart, readAgents } from "./meta.mjs";
import { classifySteps, LEAD, parseLines, readSteps, splitOf, stepWeight } from "./steps.mjs";
import { prDirections, refineLeadSteps } from "./lead-dirs.mjs";
import { runLimitSnapshot, writeForecast } from "./forecast.mjs";
import { leadFacts, prRunFields, round2Reason, rulesVersion, runFacts } from "./extras.mjs";
import { applyCorrections, extraCells, leadDayRecord, leadView, RECORD_SCHEMA, UPDATE_REASON, UNKNOWN_MODEL, modelFamily, parseRecords, prRecord, recordKey, renderView, WORK_KINDS } from "./records.mjs";
import { coordOf, leadTurns, wakesTable } from "./wakes.mjs";
import { runRetro } from "./retro.mjs";
import { eventsOf, sessionRecords } from "./session-events.mjs";
import { cloudGrowth, OWNER_ACCOUNTING_START, dayBefore, ownerGaps, addToBodyTable, sameTotals, defectPrs, cloudInScope, cloudSessionRecord, commentText, dayTotalLine, keepCategory, lazyHeads, localSessionIds, mergeOwnerTotals, localSessionRecords, ownerCommentBodies, ownerTotals, ownerTotalsFromBody, parseCategoryOverrides, postComment, recordsInText, sameRecord, sessionFiles, summaryLine, withCategory } from "./owner.mjs";

export class UsageError extends Error {}

export { UNKNOWN_MODEL };

/** Roles of an agent run → the #180 time column they add to. */
const ROLES = {
  author: { column: "author", label: "автор" },
  fix: { column: "author", label: "виправлення" },
  review: { column: "review", label: "рецензія" },
  security: { column: "review", label: "безпека" },
  confirm: { column: "review", label: "підтвердження" },
  sync: { column: "author", label: "синхронізація" },
};

const FIELDS = [
  ["input", "input_tokens"],
  ["cacheCreation", "cache_creation_input_tokens"],
  ["cacheRead", "cache_read_input_tokens"],
  ["output", "output_tokens"],
];

/**
 * Collects the `message.usage` of every model call in a JSONL agent log or session transcript into `seen`
 * (message.id → { usage, model }; a later record of the same id replaces the earlier one: streamed records repeat it;
 * a record without `message.model` counts as `unknown`).
 * Throws UsageError on a line that is not JSON and on a log with no usage at all.
 * @returns {{ records: number, sidechainSkipped: number }}
 */
/**
 * Large transcripts (a lead's is hundreds of MB, over Node's string limit): the lines of a file, read in chunks and never
 * as one string. Re-iterable (each loop reads the file again); the file is opened once here, so a missing file throws at once.
 * A multi-byte character split by a chunk boundary stays whole; the last line counts without its `\n`; `\r` is kept as in `split("\n")`.
 * @returns {Iterable<string>}
 */
export function fileLines(file, { chunk = 1 << 20 } = {}) {
  fs.closeSync(fs.openSync(file, "r"));
  return {
    *[Symbol.iterator]() {
      const fd = fs.openSync(file, "r");
      try {
        const buf = Buffer.alloc(chunk);
        const dec = new StringDecoder("utf8");
        let tail = "";
        for (;;) {
          const n = fs.readSync(fd, buf, 0, chunk, null);
          if (n === 0) break;
          const parts = (tail + dec.write(buf.subarray(0, n))).split("\n");
          tail = parts.pop();
          yield* parts;
        }
        tail += dec.end();
        if (tail !== "") yield tail;
      } finally {
        fs.closeSync(fd);
      }
    },
  };
}

/** The lines of a transcript given as text or as `fileLines`. */
export const linesOf = (text) => (typeof text === "string" ? text.split("\n") : text);

/** A small file (meta, journal) read through a reader that may return lines: the text. */
export const textOf = (x) => (typeof x === "string" ? x : [...x].join("\n"));

export function collectUsage(text, { path, seen, skipSidechain = false, since, until }) {
  const from = since ? Date.parse(since) : -Infinity;
  const to = until ? Date.parse(until) : Infinity;
  let records = 0;
  let sidechainSkipped = 0;
  let anonymous = 0;
  let i = -1;
  let nonEmpty = 0;
  for (const raw of linesOf(text)) {
    i++;
    const line = raw.trim();
    if (!line) continue;
    nonEmpty++;
    let rec;
    try {
      rec = JSON.parse(line);
    } catch {
      throw new UsageError(
        `${path}:${i + 1}: not a JSON line — is this a JSONL agent log or session transcript?`,
      );
    }
    const usage = rec?.message?.usage;
    if (!usage || typeof usage !== "object") continue;
    records++;
    if (skipSidechain && rec.isSidechain === true) {
      sidechainSkipped++;
      continue;
    }
    const at = rec.timestamp ? Date.parse(rec.timestamp) : NaN;
    if ((since || until) && !(at >= from && at < to)) continue;
    const id = rec.message.id ?? `${path}#${anonymous++}`;
    const model = rec.message.model || seen.get(id)?.model || UNKNOWN_MODEL;
    seen.set(id, { usage, model, advisors: advisorIterations(usage), at });
  }
  if (records === 0) {
    throw new UsageError(
      `${path}: no \`usage\` fields in ${nonEmpty} lines — the log format may have ` +
        "changed or this is not an agent log; refusing to count zero",
    );
  }
  return { records, sidechainSkipped };
}

/**
 * Advisor tool: the API reports each advisor sub-inference only in `usage.iterations[]` with
 * `type: "advisor_message"` and its own `model`; the top-level usage is the executor's alone (billed at another
 * model's rate), so these are added on top of it. Every call reads the whole transcript, uncached.
 * @returns {{ model: string, usage: object }[]}
 */
function advisorIterations(usage) {
  if (!Array.isArray(usage.iterations)) return [];
  return usage.iterations
    .filter((it) => it?.type === "advisor_message")
    .map((it) => ({ model: it.model || UNKNOWN_MODEL, usage: it }));
}

/** Sums the four usage fields of the collected messages, advisor calls included (each one a model call). */
export function addUp(seen) {
  const acc = { messages: seen.size, input: 0, cacheCreation: 0, cacheRead: 0, output: 0 };
  for (const { usage, advisors = [] } of seen.values()) {
    addUsage(acc, usage);
    for (const a of advisors) {
      acc.messages++;
      addUsage(acc, a.usage);
    }
  }
  return acc;
}

function addUsage(acc, usage) {
  for (const [key, field] of FIELDS) {
    const n = usage[field] ?? 0;
    if (!Number.isFinite(n)) throw new UsageError(`usage.${field} is not a number: ${JSON.stringify(n)}`);
    acc[key] += n;
  }
}

/** The same sums per `message.model` (each message.id once): a Map model → sums, largest cache read first. */
export function addUpByModel(seen) {
  const byModel = new Map();
  const accOf = (model) => {
    if (!byModel.has(model)) byModel.set(model, { messages: 0, input: 0, cacheCreation: 0, cacheRead: 0, output: 0 });
    return byModel.get(model);
  };
  for (const { usage, model, advisors = [] } of seen.values()) {
    const acc = accOf(model);
    acc.messages++;
    addUsage(acc, usage);
    for (const a of advisors) {
      const adv = accOf(a.model);
      adv.messages++;
      addUsage(adv, a.usage);
      adv.advisorCalls = (adv.advisorCalls ?? 0) + 1;
      adv.advisorInput = (adv.advisorInput ?? 0) + (a.usage.input_tokens ?? 0);
    }
  }
  return new Map([...byModel].sort((a, b) => b[1].cacheRead - a[1].cacheRead));
}

/** A transcript model id → its family (`opus`, `fable`, …); anything else as it is. Defined in records.mjs. */
export { modelFamily };

/** One line per model, printed after the row or the total. */
export function modelLines(byModel) {
  return [...byModel].map(
    ([model, u]) =>
      `  модель ${model}: ${grouped(u.messages)} model calls` +
      `${u.advisorCalls ? ` (порадник ${grouped(u.advisorCalls)})` : ""}, cache read ${grouped(u.cacheRead)}, cache creation ` +
      `${grouped(u.cacheCreation)}, input ${grouped(u.input)}, output ${grouped(u.output)}`,
  );
}

/** «моделі: opus 4,1 млн / fable 1,2 млн cache read» — the note of the row; families merged; models with no cache read (`<synthetic>`) stay out. */
export function modelNote(byModel) {
  const fam = new Map();
  for (const [model, u] of byModel) if (u.cacheRead > 0) fam.set(modelFamily(model), (fam.get(modelFamily(model)) ?? 0) + u.cacheRead);
  const list = [...fam].sort((a, b) => b[1] - a[1]).map(([f, n]) => `${f} ${oneDecimal(n / 1e6)} млн`);
  const adv = new Map();
  for (const [model, u] of byModel) if (u.advisorCalls) adv.set(modelFamily(model), (adv.get(modelFamily(model)) ?? 0) + u.advisorInput);
  const advisor = [...adv].map(([f, n]) => `${f} ${grouped(n / 1000)} тис. input`).join(" / ");
  return `моделі: ${list.join(" / ")} cache read${advisor ? `; порадник: ${advisor}` : ""}`;
}

/** «ролі: a 3,1 / r 1,2 / c 0,8 млн cache read» — cache read per ledger role (a, f, r, s, c); roles with none stay out. */
export function roleNote(byRole) {
  const order = ["a", "f", "r", "s", "c", "y"];
  const list = order.filter((r) => byRole.get(r) > 0).map((r) => `${r} ${oneDecimal(byRole.get(r) / 1e6)}`);
  return list.length ? `ролі: ${list.join(" / ")} млн` : "";
}

/** One log or transcript: its usage sums (each message.id once). */
export function sumUsage(text, opts) {
  const seen = new Map();
  const { sidechainSkipped } = collectUsage(text, { ...opts, seen });
  return { ...addUp(seen), sidechainSkipped };
}

/**
 * Every page of a branch's Actions runs (#1443): `per_page=100`, `page=1…n`, until `total_count` runs are read, a page
 * comes back empty or short (the last one). A page error is thrown as is; too few runs after the last page is
 * `ciMinutes`' error — fail closed.
 */
export function fetchRuns(gh, branch, what = "the GitHub Actions runs") {
  const pages = [];
  let got = 0;
  for (let page = 1; ; page++) {
    let parsed;
    try {
      parsed = JSON.parse(gh(["api", `repos/{owner}/{repo}/actions/runs?branch=${encodeURIComponent(branch)}&per_page=100&page=${page}`]));
    } catch (e) {
      if (e instanceof UsageError) throw e;
      if (e instanceof SyntaxError) throw new UsageError(`${what} are not JSON`);
      throw e;
    }
    const n = parsed?.workflow_runs?.length ?? 0;
    pages.push(parsed);
    got += n;
    if (n < 100 || got >= (parsed?.total_count ?? 0)) return pages;
  }
}

/** A run belongs to the PR when it started between the PR's `created_at` and `merged_at` (or `closed_at`); a branch reused by many PRs is not counted in each. */
function inWindow(startedAt, { from, to }) {
  const t = Date.parse(startedAt);
  return Number.isFinite(t) && t >= Date.parse(from) && (!to || t <= Date.parse(to));
}

/**
 * Minutes of GitHub Actions runs, `run_started_at` → `updated_at` each (#178, comment 6866721229). Takes the
 * response of `gh api "repos/{owner}/{repo}/actions/runs?branch=<b>&per_page=100"`, or an array of such pages.
 */
export function ciMinutes(json, window) {
  const pages = Array.isArray(json) ? json : [json];
  const all = pages.flatMap((p) => p?.workflow_runs ?? []);
  const runs = window ? all.filter((r) => inWindow(r.run_started_at, window)) : all;
  const expected = Math.max(0, ...pages.map((p) => p?.total_count ?? 0));
  if (all.length < expected) {
    throw new UsageError(
      `got ${all.length} of ${expected} runs: fetch every page (page=1…n) and pass the result`,
    );
  }
  let seconds = 0;
  let unfinished = 0;
  for (const r of runs) {
    const start = Date.parse(r.run_started_at);
    const end = Date.parse(r.updated_at);
    if (!Number.isFinite(start) || !Number.isFinite(end)) {
      throw new UsageError(`run ${r.id}: no run_started_at or updated_at`);
    }
    if (r.status && r.status !== "completed") unfinished++;
    seconds += Math.max(0, end - start) / 1000;
  }
  return { runs: runs.length, minutes: seconds / 60, unfinished };
}

/** `role=<author|fix|review|security|confirm>,log=<path>,ms=<duration_ms>` (log optional). A legacy `tokens=` is accepted and ignored: `subagent_tokens` is no longer reported (owner, 2026-11-28). */
export function parseRun(spec) {
  const kv = Object.fromEntries(
    spec.split(",").map((part) => {
      const at = part.indexOf("=");
      return at < 0 ? [part, ""] : [part.slice(0, at), part.slice(at + 1)];
    }),
  );
  if (!ROLES[kv.role]) {
    throw new UsageError(`--run ${spec}: role must be one of ${Object.keys(ROLES).join(", ")}`);
  }
  const int = (key, what) => {
    if (!/^\d+$/.test(kv[key] ?? "")) throw new UsageError(`--run ${spec}: ${key}=<${what}> is required`);
    return Number.parseInt(kv[key], 10);
  };
  return {
    role: kv.role,
    log: kv.log || undefined,
    ms: int("ms", "duration_ms"),
  };
}

/** 485196 → «485 196». */
export const grouped = (n) => String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, " ");
/** 13.24 → «13,2». */
export const oneDecimal = (n) => {
  const [whole, frac] = (Math.round(n * 10) / 10).toFixed(1).split(".");
  return `${grouped(Number(whole))},${frac}`;
};

/**
 * The row of the table «PR» in #180. Columns (owner, 2026-11-28, token review, proposal 0): cache read, cache write
 * and input of the agents from `usage` in their logs; `subagent_tokens` (the last context of a run) is dropped.
 */
export function formatRow({ pr, type, rounds, runs, usage, ci, note }) {
  const minutes = (column) =>
    runs.filter((r) => ROLES[r.role].column === column).reduce((a, r) => a + r.ms, 0) / 60000;
  const cells = [
    `#${String(pr).replace(/^#/, "")}`,
    type,
    rounds,
    oneDecimal(usage.cacheRead / 1e6),
    oneDecimal(usage.cacheCreation / 1e6),
    oneDecimal(usage.input / 1000),
    grouped(usage.output / 1000),
    oneDecimal(minutes("author")),
    oneDecimal(minutes("review")),
    grouped(ci),
    note || "—",
  ];
  return `| ${cells.join(" | ")} |`;
}

/** The tables of the #180 body that `append` writes to: their section headings. */
const TABLES = {
  pr: { heading: /^## PR(\s|$)/, name: "«PR»", maxNote: 120 },
  sessions: { heading: /^## Сесії(\s|$)/, name: "«Сесії»", maxNote: 250 },
};

/** PR types of the table «PR» (owner, 2026-11-16, process review 15, proposal 4); the first three need CI > 0. */
export const PR_TYPES = ["код", "UI", "вимоги", "процес", "виправлення"];
const CI_REQUIRED = new Set(["код", "UI", "виправлення"]);

/** `| a | b \| c |` → ["a", "b \| c"]: the cells of a Markdown table row (an escaped `\|` stays in its cell). */
const tableCells = (line) =>
  line
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split(/(?<!\\)\|/)
    .map((c) => c.trim());

/**
 * A «Сесії» segment of a thread session or of the coordinator («гілка <назва>», «координатор»; PRC-02, owner, 2026-12-19):
 * its row is built from `get_session` snapshots and PR rows only, never from a transcript.
 */
export const isThreadSegment = (segment) => /^(гілка\s+\S.*|координатор)$/.test(String(segment ?? "").trim());

/**
 * The #180 body with `row` added after the last row of the table «PR» (or «Сесії» with `table: "sessions"`);
 * every other byte stays as it is (owner, 2026-11-15, #178, comment 6899108018). Throws UsageError when the row is
 * not one table line, its cell count differs from the header, the table is missing, or the first cell (the PR or
 * the segment) is already in the table.
 */
export function appendRow(body, row, { table = "pr" } = {}) {
  const t = TABLES[table];
  const line = row.trim();
  if (/[\r\n]/.test(line) || !line.startsWith("|") || !line.endsWith("|")) {
    throw new UsageError("--row must be one table line «| … |» (the first line that `pr` prints)");
  }
  const { lines, header, last } = locateTable(body, t);
  const width = tableCells(lines[header]).length;
  const rowCells = tableCells(line);
  if (rowCells.length !== width) {
    throw new UsageError(`the row has ${rowCells.length} cells, the table ${t.name} has ${width}`);
  }
  const noteAt = tableCells(lines[header]).findIndex((c) => c === "Примітка");
  const note = noteAt >= 0 ? rowCells[noteAt] : undefined;
  if (note !== undefined && [...note].length > t.maxNote) {
    throw new UsageError(
      `the «Примітка» cell is ${[...note].length} characters, the limit is ${t.maxNote} (owner, 2026-11-16, #178): ` +
        "shorten --note; detail stays in the agent logs and the PR comments",
    );
  }
  if (table === "sessions") {
    for (const name of ["Час агентів, год", "CI, год"]) {
      const at = tableCells(lines[header]).findIndex((c) => c === name);
      if (at >= 0 && /^(—|-|)$/.test(rowCells[at])) {
        throw new UsageError(
          `the «${name}» cell is empty: build the row with --segment/--start/--end/--prs (process review 15, proposal 4)`,
        );
      }
    }
  }
  const key = (c) => c.replace(/^\[([^\]]*)\]\([^)]*\)$/, "$1");
  // A thread or coordinator segment is the same row when the name AND the UTC day the period starts on match
  // (a branch thread may come back on another day); any other key is the first cell alone.
  const rowKey = (cells) =>
    table === "sessions" && isThreadSegment(key(cells[0])) ? `${key(cells[0])} @ ${(cells[1] ?? "").slice(0, 10)}` : key(cells[0]);
  for (let i = header + 2; i <= last; i++) {
    if (rowKey(tableCells(lines[i])) === rowKey(rowCells)) {
      throw new UsageError(`the table ${t.name} already has a row «${rowCells[0]}»${rowKey(rowCells) !== key(rowCells[0]) ? ` for ${(rowCells[1] ?? "").slice(0, 10)}` : ""} (line ${i + 1})`);
    }
  }
  const eol = lines[last].endsWith("\r") ? "\r" : "";
  lines.splice(last + 1, 0, line + eol);
  const updated = lines.join("\n");
  if ([...updated].length > MAX_BODY) {
    throw new UsageError(
      `the body would be ${[...updated].length} characters, over ${MAX_BODY} (GitHub allows ${GITHUB_BODY_LIMIT}; ` +
        "owner, 2026-11-16, #178): lead, move the «PR» table to an archive issue first: " +
        "`node tools/token-report/index.mjs archive --body <file> --out <archive.md>`, then fill the link " +
        "in the line «Архів рядків PR: <посилання>» and append again",
    );
  }
  return updated;
}

/** Longest «Примітка» cell of a PR row («Сесії»: 250) and longest #180 body, in characters (owner, 2026-11-16, #178). */
export const MAX_NOTE = TABLES.pr.maxNote;
export const MAX_SESSION_NOTE = TABLES.sessions.maxNote;
export const MAX_BODY = 55_000;
/** GitHub's own limit for an issue body. */
export const GITHUB_BODY_LIMIT = 65_536;
/** The line `archive` leaves in the body for the lead to fill with the link. */
export const ARCHIVE_LINE = "Архів рядків PR: <посилання>";
const ARCHIVE_PREFIX = /^Архів рядків PR:\s*/;

/**
 * Locates the table of `t`: { lines, header, last } — the index of its header line and of its last row.
 * Throws UsageError when the section, the table or the separator is missing.
 */
function locateTable(body, t) {
  const lines = body.split("\n");
  const start = lines.findIndex((l) => t.heading.test(l));
  if (start < 0) throw new UsageError(`the body has no section of the table ${t.name}`);
  let header = start + 1;
  while (header < lines.length && !lines[header].startsWith("|")) {
    if (lines[header].startsWith("## ")) throw new UsageError(`the section of the table ${t.name} has no table`);
    header++;
  }
  if (header >= lines.length - 1 || !/^\|\s*:?-{3}/.test(lines[header + 1])) {
    throw new UsageError(`the table ${t.name} has no header and separator line`);
  }
  let last = header + 1;
  while (last + 1 < lines.length && lines[last + 1].startsWith("|")) last++;
  return { lines, header, last };
}

/**
 * Moves every row of the table «PR» to a separate markdown (a new archive issue) and leaves the header, the
 * separator and, after a blank line, ARCHIVE_LINE in the body; every other byte stays (owner, 2026-11-16, #178).
 * @returns {{ body: string, archive: string, rows: number }}
 */
export function archivePrRows(body) {
  const t = TABLES.pr;
  const { lines, header, last } = locateTable(body, t);
  const rows = lines.slice(header + 2, last + 1);
  if (rows.length === 0) throw new UsageError(`the table ${t.name} has no rows to archive`);
  const eol = lines[last].endsWith("\r") ? "\r" : "";
  const clean = (l) => l.replace(/\r$/, "");
  const archive =
    ["# Архів рядків PR (облік токенів, #180)", "", clean(lines[header]), clean(lines[header + 1]), ...rows.map(clean)].join("\n") + "\n";
  // A second run (rows added after the first archive) keeps one line: the earlier one is replaced, its link kept (#319).
  let line = ARCHIVE_LINE;
  const at = lines.findIndex((l, i) => i > last && ARCHIVE_PREFIX.test(l));
  if (at >= 0) {
    const old = clean(lines[at]).replace(ARCHIVE_PREFIX, "").trim();
    if (old && old !== "<посилання>" && !old.startsWith("<посилання>")) line = `${ARCHIVE_LINE}; раніше: ${old}`;
    else if (old.startsWith("<посилання>")) line = `${ARCHIVE_LINE}${old.slice("<посилання>".length)}`;
    const blankBefore = at === last + 2 && clean(lines[last + 1]) === "";
    lines.splice(blankBefore ? last + 1 : at, blankBefore ? 2 : 1);
  }
  lines.splice(header + 2, rows.length, "" + eol, line + eol);
  return { body: lines.join("\n"), archive, rows: rows.length };
}

/**
 * One `get_session` snapshot: { at, cacheRead, output, usd }. Takes the saved `get_session` result
 * (`ccr.external_metadata.usage`, time `ccr.updated_at`) or the short form `{ "at": ISO, "usage": { … } }`;
 * an `at` field wins over `updated_at`.
 */
export function readSnapshot(json, path) {
  const s = json?.ccr ?? json;
  const usage = s?.usage ?? s?.external_metadata?.usage;
  const at = json?.at ?? s?.at ?? s?.updated_at;
  const n = (f) => {
    if (!Number.isFinite(usage?.[f])) throw new UsageError(`${path}: no usage.${f} — save the \`get_session\` result`);
    return usage[f];
  };
  const time = Date.parse(at ?? "");
  if (!Number.isFinite(time)) throw new UsageError(`${path}: no time (\`at\` or \`updated_at\`)`);
  return { at: new Date(time), cacheRead: n("cache_read_tokens"), output: n("output_tokens"), usd: n("cost_usd") };
}

/** «12,0» or «1 234» → number; anything else → NaN. */
const cellNumber = (c) => (/^\d[\d\s\u00a0\u202f]*(,\d+)?$/.test(c) ? Number(c.replace(/[\s\u00a0\u202f]/g, "").replace(",", ".")) : NaN);

/** 1.123 → «1,12». */
const twoDecimals = (n) => n.toFixed(2).replace(".", ",");

/** «2026-11-16 13:20 → 15:25 UTC» (the end date only when it differs). */
function period(a, b) {
  const [da, ta] = a.toISOString().slice(0, 16).split("T");
  const [db, tb] = b.toISOString().slice(0, 16).split("T");
  return `${da} ${ta} → ${da === db ? "" : `${db} `}${tb} UTC`;
}

/**
 * The «Сесії» row of a segment (owner, 2026-11-16, process review 15, proposal 4): cache read, output and USD are
 * the end snapshot minus the start one (`get_session` → `usage`, agents included); «Час агентів» and CI are the sums
 * of the segment's rows in the table «PR» of `body` («Час автора» + «Час рецензій», «CI», minutes → hours).
 * Three cache-read columns (owner, 2026-11-28, token review, A2): total (snapshot difference), agents (sum of the
 * segment's PR rows, «Агенти: cache read, млн») and the lead alone (`lead` = cache read of the lead's own
 * transcript in the window, from `session`; «—» when no transcript was given).
 * Throws UsageError when a PR has no row or a non-numeric cell, or the end is not after the start.
 */
export function sessionRow(body, { segment, start, end, prs, note, lead }) {
  if (!(end.at > start.at)) throw new UsageError("the end snapshot is not later than the start snapshot");
  const diff = { cacheRead: end.cacheRead - start.cacheRead, output: end.output - start.output, usd: end.usd - start.usd };
  if (Object.values(diff).some((v) => v < 0)) {
    throw new UsageError("usage went down between the snapshots: are they from the same session?");
  }
  const { lines, header, last } = locateTable(body, TABLES.pr);
  const head = tableCells(lines[header]);
  const col = (name) => {
    const at = head.findIndex((c) => c === name);
    if (at < 0) throw new UsageError(`the table «PR» has no column «${name}»`);
    return at;
  };
  const cols = { author: col("Час автора, хв"), review: col("Час рецензій, хв"), ci: col("CI, хв"), cacheRead: col("Агенти: cache read, млн") };
  const key = (c) => c.replace(/^\[([^\]]*)\]\([^)]*\)$/, "$1");
  let agentMin = 0;
  let ciMin = 0;
  let agentRead = 0;
  for (const pr of prs) {
    const i = lines.findIndex((l, k) => k > header + 1 && k <= last && key(tableCells(l)[0]) === pr);
    if (i < 0) throw new UsageError(`${pr} has no row in the table «PR»: add it first (\`pr\`, then \`append\`)`);
    const cells = tableCells(lines[i]);
    const [a, r, c, m] = [cells[cols.author], cells[cols.review], cells[cols.ci], cells[cols.cacheRead]].map(cellNumber);
    if ([a, r, c, m].some(Number.isNaN)) throw new UsageError(`${pr}: its time, CI or cache read cell is not a number — fix that row first`);
    agentMin += a + r;
    agentRead += m;
    ciMin += c;
  }
  let merged = prs.length ? `${prs.length} PR (${prs.join(", ")})` : "0 PR";
  // A long segment: the full list would take the cell over the «Сесії» limit, so only the count stays (the list is in the table «PR»).
  if ([...[merged, note].filter(Boolean).join("; ")].length > TABLES.sessions.maxNote) merged = `${prs.length} PR (перелік — у таблиці «PR»)`;
  const cells = [
    segment,
    period(start.at, end.at),
    `${oneDecimal(diff.cacheRead / 1e6)} млн`,
    `${oneDecimal(agentRead)} млн`,
    lead === undefined ? "—" : `${oneDecimal(lead / 1e6)} млн`,
    `${twoDecimals(diff.output / 1e6)} млн`,
    oneDecimal(diff.usd),
    oneDecimal((end.at - start.at) / 3_600_000),
    oneDecimal(agentMin / 60),
    oneDecimal(ciMin / 60),
    [merged, note].filter(Boolean).join("; "),
  ];
  return `| ${cells.join(" | ")} |`;
}

/** The lead's own cache read in the window of the two snapshots, from his transcript (the same sums as `session`). */
export function leadCacheRead(text, path, start, end) {
  const seen = new Map();
  collectUsage(text, { path, seen, skipSidechain: true, since: start.at.toISOString(), until: end.at.toISOString() });
  return addUp(seen).cacheRead;
}

/** Ledger roles (one letter) → the `--run` role; the model code of the note stays as the lead wrote it (S, O, F). */
const LEDGER_ROLES = { a: "author", r: "review", s: "security", f: "fix", c: "confirm", y: "sync" };

/** Reasons of a second round (optional 5th ledger column; owner, 2026-11-28, token review, proposal 2): the note gets `r2: <reason>`. */
export const ROUND_REASONS = ["тест", "правило", "безпека", "інше"];

/** A ledger key that is a PR number (`612`, `#612`); any other key is a branch name that `batch` resolves to a PR. */
/** The ledger key of an agent that belongs to no PR (planning, release map, daily accounting). */
export const NO_PR_KEY = "-";

export const isPrNumber = (key) => /^#?\d+$/.test(key);

/**
 * The ledger TSV: `key<TAB>role<TAB>model<TAB>agentId[<TAB>reason]` per line; empty lines and lines starting with «# »
 * are skipped. The key is a PR number or, until the PR exists, a branch name (any non-numeric key; `batch` resolves
 * it). The 5th column is optional and may be empty; when given it is one of ROUND_REASONS. The lead's own
 * confirmation (`c<TAB>L`) has no agent log: its agentId column may be anything (`-`) or absent. The key `-` names an
 * agent of the window that belongs to no PR (`batch` counts it in «Агенти без PR», not in a «PR» row).
 */
export function parseLedger(text, path = "ledger") {
  const rows = [];
  text.split("\n").forEach((raw, i) => {
    const line = raw.replace(/\r$/, "");
    if (!line.trim() || /^#\s/.test(line)) return;
    const f = line.split("\t").map((c) => c.trim());
    const leadConfirm = f[1] === "c" && f[2] === "L";
    if (leadConfirm && f.length === 3) f.push("-");
    if (f.length < 4 || f.length > 5 || f.slice(0, 4).some((c) => !c)) {
      throw new UsageError(`${path}:${i + 1}: need PR-or-branch<TAB>role<TAB>model<TAB>agentId[<TAB>reason]`);
    }
    if (f[4] && !ROUND_REASONS.includes(f[4])) {
      throw new UsageError(`${path}:${i + 1}: reason «${f[4]}» must be one of ${ROUND_REASONS.join("/")} or empty`);
    }
    if (!LEDGER_ROLES[f[1]]) throw new UsageError(`${path}:${i + 1}: role «${f[1]}» must be one of ${Object.keys(LEDGER_ROLES).join("/")}`);
    if (!leadConfirm && !/^[\w-]+$/.test(f[3])) throw new UsageError(`${path}:${i + 1}: agentId «${f[3]}» is not a plain id`);
    const pr = isPrNumber(f[0]) ? `#${f[0].replace(/^#/, "")}` : f[0];
    rows.push({ pr, role: f[1], model: f[2], agentId: f[3], reason: f[4] || undefined, noLog: leadConfirm });
  });
  return rows;
}

/** First/last timestamp of a JSONL log → duration in ms. */
export function logSpan(text) {
  let first = Infinity;
  let last = -Infinity;
  for (const line of linesOf(text)) {
    if (!line.trim()) continue;
    let rec;
    try {
      rec = JSON.parse(line);
    } catch {
      continue; // collectUsage has already rejected a broken line
    }
    const t = Date.parse(rec.timestamp ?? "");
    if (Number.isFinite(t)) {
      first = Math.min(first, t);
      last = Math.max(last, t);
    }
  }
  return { ms: Number.isFinite(first) ? last - first : 0 };
}

/**
 * Rows of «PR» for every PR of the ledger (or `prs`) that has no row in `body` yet, from the agent logs in `tasksDir`.
 * `io`: { readFile, exists(path), gh }. Returns { rows: [{ pr, row, lines }], skipped: [pr], warnings: [text] }.
 * A missing log still gives the row (with what exists) and a warning; CI = 0 for a код/UI/виправлення PR throws.
 */
/** The PR keys (`#N`) that already have a row in the table «PR» of the #180 body. */
export function prRowKeys(body) {
  const { lines, header, last } = locateTable(body, TABLES.pr);
  const key = (c) => c.replace(/^\[([^\]]*)\]\([^)]*\)$/, "$1");
  return lines.slice(header + 2, last + 1).map((l) => key(tableCells(l)[0]));
}

export function batchRows(body, ledger, { tasksDir, prs, types = {}, defaultType = "код", branchOf, ciOf, io, jsonlHave }) {
  const have = new Set(prRowKeys(body));
  const scope = prs ?? [...new Set(ledger.map((l) => l.pr))];
  const out = { rows: [], skipped: [], warnings: [] };
  for (const pr of scope) {
    // With a JSONL file the record is independent of the #180 body: a PR is skipped only when the body has its row
    // and the JSONL has its record; a PR with a row but no record yields a row with `inBody` (the body keeps its row).
    if (have.has(pr) && (!jsonlHave || jsonlHave.has(pr))) {
      out.skipped.push(pr);
      continue;
    }
    const entries = ledger.filter((l) => l.pr === pr);
    if (entries.length === 0) throw new UsageError(`${pr}: not in the ledger`);
    const type = types[pr] ?? defaultType;
    if (!PR_TYPES.includes(type)) throw new UsageError(`${pr}: type ${type} must be one of ${PR_TYPES.join(", ")}`);
    const seen = new Map();
    const runs = [];
    const missing = [];
    const byRole = new Map(); // ledger role letter → cache read of the messages first seen in its logs
    const facts = []; // АН-6 (А7–А10): the facts of each run log
    const calls = []; // А2: every first-seen call with its role, model and time, for the JSONL record
    let start = Infinity;
    for (const e of entries) {
      if (e.noLog) {
        runs.push({ role: LEDGER_ROLES[e.role], ms: 0 });
        continue;
      }
      const path = e.log ?? `${(tasksDir ?? "").replace(/\/$/, "")}/${e.agentId}.output`;
      let text;
      if (io.exists(path)) text = (io.readLog ?? io.readFile)(path);
      if (text === undefined) {
        missing.push(`${e.role}:${e.agentId}`);
        out.warnings.push(`${pr}: log ${path} is missing — the row has no numbers of ${e.role} ${e.agentId}`);
        runs.push({ role: LEDGER_ROLES[e.role], ms: 0 });
        continue;
      }
      const mine = new Map();
      collectUsage(text, { path, seen: mine });
      for (const [id, v] of mine) {
        if (seen.has(id)) continue;
        seen.set(id, v);
        calls.push({ role: e.role, model: v.model, at: v.at, usage: v.usage, advisors: v.advisors });
        if (Number.isFinite(v.at)) start = Math.min(start, v.at);
        byRole.set(e.role, (byRole.get(e.role) ?? 0) + (v.usage.cache_read_input_tokens ?? 0) + (v.advisors ?? []).reduce((n, a) => n + (a.usage.cache_read_input_tokens ?? 0), 0));
      }
      facts.push(runFacts(text));
      runs.push({ role: LEDGER_ROLES[e.role], ...logSpan(text) });
    }
    const usage = addUp(seen);
    const byModel = addUpByModel(seen);
    const ci = ciOf(pr, branchOf?.(pr));
    if (CI_REQUIRED.has(type) && Math.round(ci.minutes) === 0) {
      throw new UsageError(`${pr}: CI = 0 for a «${type}» PR (${ci.runs} runs): check the branch`);
    }
    if (ci.unfinished > 0) out.warnings.push(`${pr}: ${ci.unfinished} of ${ci.runs} CI runs are not completed yet`);
    // Rounds (owner, 2026-11-28): a second round exists when the ledger has an `f` or `c` row, not by the number of `r` rows;
    // АН-5: a sync (`y`) is not a round.
    const second = entries.some((e) => e.role === "f" || e.role === "c");
    const reason = second ? entries.find((e) => e.reason)?.reason : undefined;
    const codes = [[...new Set(entries.map((e) => `${e.role}:${e.model}`))].join(" "), reason ? `r2: ${reason}` : ""]
      .filter(Boolean)
      .join(" ");
    const lost = missing.length ? `журнал втрачено: ${missing.join(", ")}` : "";
    const roles = roleNote(byRole);
    const models = seen.size ? modelNote(byModel) : "";
    const fits = (t) => [...t].length <= MAX_NOTE;
    const note =
      [[codes, lost, roles, models], [lost, roles, models], [codes, lost, models], [codes, lost]]
        .map((parts) => parts.filter(Boolean).join("; "))
        .find(fits) ?? [codes, lost].filter(Boolean).join("; ");
    const rounds = second ? "2" : "1";
    out.rows.push({
      pr,
      row: formatRow({ pr, type, rounds, runs, usage, ci: ci.minutes, note }),
      lines: modelLines(byModel),
      data: { pr, type, rounds, ci: ci.minutes, at: start, calls, extra: { ...prRunFields(facts), ...(second ? { round2: round2Reason(reason) } : {}) } },
      inBody: have.has(pr),
    });
  }
  return out;
}

const USAGE = `usage:
  node tools/token-report/index.mjs pr --pr <n> --type <код|UI|вимоги|процес|виправлення> --rounds <text>
      --run role=<author|fix|review|security|confirm>,log=<agent log>,ms=<duration_ms> [--run …]
      (--ci-runs <runs.json> | --branch <PR branch>) [--note <text>]
  node tools/token-report/index.mjs session <transcript.jsonl> [--since <ISO time>] [--until <ISO time>]
  node tools/token-report/index.mjs session-events <list_events file|dir>… [--since <ISO>] [--until <ISO>] [--jsonl <file>] [--coordinator <id,…>]
  node tools/token-report/index.mjs owner-gaps --jsonl <file> [--from YYYY-MM-DD] [--to YYYY-MM-DD]
  node tools/token-report/index.mjs append --body <#180 body file> --row "<| … |>"
  node tools/token-report/index.mjs append --body <#180 body file> --sessions --segment "ведучий N"
      --start <get_session.json> --end <get_session.json> --prs <#a,#b | none> --lead <transcript.jsonl> [--note <text>]
  node tools/token-report/index.mjs append --body <#180 body file> --sessions --segment "гілка <назва>" | "координатор"
      [--start <get_session.json> | --started <ISO>] --end <get_session.json> --prs <#a,#b | none> [--note <text>]   (no transcript)
  node tools/token-report/index.mjs batch --body <#180 body file> (--subagents <session>/subagents | --lead <transcript.jsonl>)
      (--since <ISO> [--until <ISO>] | --start <snap.json> --end <snap.json> --segment "ведучий N" | --prs <#a,#b>)
      [--types <#a=UI,#b=процес>] [--branches <#a=branch,…>] [--note <text>] [--day <YYYY-MM-DD>] [--dry-run]
      [--ledger <tsv> [--tasks <dir>]]   (optional override of the meta files)
  node tools/token-report/index.mjs wakes <lead transcript.jsonl> [--since <ISO>] [--until <ISO>] [--subagents <dir>]
  node tools/token-report/index.mjs archive --body <#180 body file> --out <archive.md>
  А2 (JSONL records, README «JSONL-записи»): batch … [--jsonl <docs/metrics/token-report.jsonl>] [--work <#a=накладні,…>] [--events <events.json>]
      АН-6: [--syncs <#a=2,…>] [--dur <#a=minutes,…>] [--round2 <#a=review|security|ci|conflict|owner,…>] [--rules <AGENTS.md>]
  node tools/token-report/index.mjs limit-snapshot --jsonl <docs/metrics/limit-snapshots.jsonl> [--tokens <token-report.jsonl>] [--date YYYY-MM-DD] [--reset <ISO>] [--dry-run]
      А9 (АН-9): batch … --jsonl also appends the day's blind forecast to forecast-journal.jsonl beside it [--forecasts <file>] [--limits <file>] [--plan <wave-N.md|latest>] [--plans <dir>] [--week-end YYYY-MM-DD] [--forecast-date YYYY-MM-DD]
  node tools/token-report/index.mjs lead-day <lead transcript.jsonl> --date YYYY-MM-DD [--subagents <dir>] [--jsonl <file>] [--dry-run]
  node tools/token-report/index.mjs owner-day --date YYYY-MM-DD [--local <Claude Code transcripts dir>] [--cloud <get_session.json …>]
      [--jsonl <file>] [--exclude <id,id>] [--category <session-id>=<category>,…] [--post] [--dry-run]   (owner sessions: numbers and ids only)
  node tools/token-report/index.mjs owner-import --comments <#180 comments text> [--jsonl <file>] [--body <#180 body file>] [--category <session-id>=<category>,…] [--dry-run]
  node tools/token-report/index.mjs retro --jsonl <file> (--projects <~/.claude/projects> | --cloud <events.json …>) [--lead <id,id>]
      [--from <YYYY-MM-DD>] [--to <YYYY-MM-DD>] [--dry-run]   (appends correction lines only; numbers and ids, never transcript text)
  node tools/token-report/index.mjs view --jsonl <file> [--prices <prices.json>]
  node tools/token-report/index.mjs journal-check [--root <repo>] [--base <ref>] [--github]   (--github: a GitHub API failure is an error)
  node tools/token-report/index.mjs dashboard --jsonl <file> [--plan <poc-wave-N.md|wave-N.md|latest>] [--plans <dir>] [--history <history.json>]
      [--events <events.json>] [--prices <prices.json>] [--window 20…40] [--limits <limit-snapshots.jsonl>] [--forecasts <forecast-journal.jsonl>]
      [--coverage <req-check --coverage-json file>] [--confirmed <poc-exit-confirmed.json>] [--register <owner-questions-later.md>] [--releases <releases.md>] [--github]
      [--format md|json]   (json: { schema: 1, asOf, blocks: [{ id, title, markdown }] } for the progress page)`;

/**
 * The `dashboard --format json` document for the progress page: { schema: 1, asOf, blocks: [{ id, title, markdown }] };
 * `title` — the block's first heading without «#», `markdown` — the block's other lines, trailing blanks dropped.
 */
export function dashboardJson(blocks, asOf) {
  return {
    schema: 1,
    asOf: asOf ?? null,
    blocks: blocks.map(({ id, lines }) => {
      const i = lines.findIndex((l) => /^#{1,6} /.test(l));
      const rest = lines.filter((_, k) => k !== i);
      while (rest.length && rest[0].trim() === "") rest.shift();
      while (rest.length && rest[rest.length - 1].trim() === "") rest.pop();
      return { id, title: i < 0 ? id : lines[i].replace(/^#{1,6} /, ""), markdown: rest };
    }),
  };
}

/** Columns of the #180 «PR» row that `formatRow` prints; the header may add more after them (А2). */
const PR_BASE_COLUMNS = 11;
const REPO_ROOT = fs.realpathSync(new URL("../..", import.meta.url));

/** events.json entries (А2: process versions); `path` defaults to tools/progress-dashboard/events.json. */
function readEvents(readFile, path) {
  const file = path ?? new URL("../progress-dashboard/events.json", import.meta.url).pathname;
  try {
    const j = JSON.parse(readFile(file));
    if (!Array.isArray(j.events)) throw new Error("no events");
    return j.events;
  } catch (e) {
    if (e instanceof UsageError) throw e;
    throw new UsageError(`${file}: not an events file (${e.message})`);
  }
}

/** The model price table (prices.json): { version, models: { <family>: USD per 1 M tokens } }. */
function readPrices(readFile, path) {
  const file = path ?? new URL("./prices.json", import.meta.url).pathname;
  let j;
  try {
    j = JSON.parse(readFile(file));
  } catch (e) {
    if (e instanceof UsageError) throw e;
    throw new UsageError(`${file}: not JSON`);
  }
  if (typeof j?.version !== "string" || !j.version || !j.models || typeof j.models !== "object") {
    throw new UsageError(`${file}: needs a version and models`);
  }
  return j;
}

/** Body and files of a PR from GitHub; a failure is a warning and gives undefined (the record keeps nulls). */
function prMeta(io, pr) {
  const n = pr.replace(/^#/, "");
  try {
    const body = JSON.parse(io.gh(["api", `repos/{owner}/{repo}/pulls/${n}`]))?.body ?? "";
    const pages = JSON.parse(io.gh(["api", "--paginate", "--slurp", `repos/{owner}/{repo}/pulls/${n}/files?per_page=100`]));
    const files = pages.flat();
    if (!files.every((f) => typeof f?.filename === "string")) throw new Error("not a file list");
    return { body: String(body), files };
  } catch (e) {
    io.stderr(`warning: ${pr}: the PR body or files could not be read from GitHub (${e.message}) — SP, plan row, diff and items stay empty`);
    return undefined;
  }
}

/** `session-events` (PRC-02, owner 2026-12-26): records from saved `list_events` pages; README, «Облік із журналу сесії». */
function runSessionEvents(opts, io, { readFile, exists }) {
  const time = (k) => {
    if (opts[k] === undefined) return undefined;
    const at = Date.parse(opts[k]);
    if (Number.isNaN(at)) throw new UsageError(`--${k}: an ISO time`);
    return at;
  };
  const [since, until] = [time("since"), time("until")];
  if (!opts.positional.length) throw new UsageError(`session-events needs the saved list_events files or their folders\n${USAGE}`);
  const paths = opts.positional.flatMap((p) => (fs.statSync(p, { throwIfNoEntry: false })?.isDirectory() ? fs.readdirSync(p).sort().map((f) => `${p.replace(/\/$/, "")}/${f}`) : [p]));
  const events = paths.flatMap((p) => eventsOf(readFile(p), p) ?? []);
  if (!events.length) throw new UsageError("no list_events pages in the files");
  const gh = (args) => JSON.parse(io.gh(args));
  const known = new Map();
  const facts = (key) => {
    if (!known.has(key)) {
      try {
        const n = key.startsWith("#") ? key.slice(1) : gh(["api", `repos/{owner}/{repo}/pulls?head={owner}:${encodeURIComponent(key)}&state=all`])[0]?.number;
        const p = n && gh(["api", `repos/{owner}/{repo}/pulls/${n}`]);
        known.set(key, p ? { number: Number(n), state: p.merged_at ? "merged" : p.state === "closed" ? "closed" : "open", mergedAt: p.merged_at, createdAt: p.created_at, branch: p.head?.ref } : null);
      } catch (e) {
        if (!/HTTP 404/.test(`${e.message} ${e.stderr ?? ""}`)) throw new UsageError(`${key}: could not read its pull request from GitHub (${e.message})`);
        known.set(key, null); // a number that is no pull request
      }
    }
    return known.get(key);
  };
  const prices = readPrices(readFile, opts.prices);
  const coordinators = (opts.coordinator ?? "").split(",").filter(Boolean);
  const { threads, prs, report, failed } = sessionRecords(events, { since, until, coordinators, prices, facts });
  for (const line of report) io.stderr(line);
  const old = opts.jsonl && exists(opts.jsonl) ? readFile(opts.jsonl) : "";
  let have;
  try {
    have = new Set(parseRecords(old, opts.jsonl).map(recordKey));
  } catch (e) {
    throw new UsageError(e.message);
  }
  const fresh = [];
  for (const r of threads) {
    if (have.has(recordKey(r))) io.stderr(`skipped ${recordKey(r)}: it already has a record`);
    else fresh.push(r);
  }
  const eventsLog = prs.size ? readEvents(readFile, opts.events) : [];
  for (const [n, { facts: f, calls }] of [...prs].sort(([a], [b]) => a - b)) {
    if (have.has(`pr#${n}`)) {
      io.stderr(`skipped #${n}: it already has a record`);
      continue;
    }
    const ci = ciMinutes(fetchRuns(io.gh, f.branch, `#${n}: the GitHub Actions runs`), { from: f.createdAt, to: f.mergedAt });
    const second = calls.some((c) => c.role === "f" || c.role === "c");
    const { record, warnings } = prRecord({ pr: n, rounds: second ? 2 : 1, ci: ci.minutes, at: Math.min(...calls.map((c) => c.at)), calls, events: eventsLog, meta: prMeta(io, `#${n}`) });
    for (const w of warnings) io.stderr(`warning: #${n}: ${w}`);
    fresh.push(record);
  }
  const text = fresh.map((r) => `${JSON.stringify(r)}\n`).join("");
  if (fresh.length) io.stdout(text.trimEnd());
  const writeFile = io.writeFile ?? ((p, t) => fs.writeFileSync(p, t, "utf8"));
  if (opts.jsonl && !failed && fresh.length) writeFile(opts.jsonl, `${old}${old && !old.endsWith("\n") ? "\n" : ""}${text}`);
  return failed ? 1 : 0;
}

/** Appends records to a JSONL file; a record whose PR or lead day is already there is skipped with a message. */
function appendRecords(path, records, { io, readFile, exists, explicit = new Set() }) {
  const old = exists(path) ? readFile(path) : "";
  let have;
  let raw;
  try {
    raw = parseRecords(old, path, { raw: true });
    have = new Map(applyCorrections(raw).map((r) => [recordKey(r), r]));
  } catch (e) {
    throw new UsageError(e.message);
  }
  // a key with a correction line (retro, #1505): readers see the highest rev, so an update or a new record of that key is
  // one more correction line (appended); rewriting the original line or adding a second one would be lost or duplicate (sec #1509)
  const revs = new Map();
  for (const r of raw) if (r.kind === "correction" && Number.isInteger(r.rev)) revs.set(r.target, Math.max(revs.get(r.target) ?? 0, r.rev));
  // every version a corrected key has held (its plain line, each correction's record): owner-import re-reads every #180
  // comment, so the run-date record that retro corrected comes back unchanged; it is stale, not new totals (sec #1509 r2)
  const versions = new Map();
  for (const r of raw) {
    const v = r.kind === "correction" ? r.record : r;
    const k = r.kind === "correction" ? r.target : recordKey(r);
    if (v && revs.has(k)) versions.set(k, [...(versions.get(k) ?? []), v]);
  }
  const stale = (key, next, r) => (versions.get(key) ?? []).some((v) => sameRecord(v, next) || (!explicit.has(r.session) && r.manual !== true && sameTotals(v, next)));
  // totals a corrected key once held: a record with them is stale even under an explicit --category (sec #1509 r3)
  const superseded = (key, rec) => (versions.get(key) ?? []).some((v) => sameTotals(v, rec));
  const corrections = [];
  const correct = (key, record) => {
    const rev = revs.get(key) + 1;
    revs.set(key, rev);
    corrections.push({ schema: RECORD_SCHEMA, kind: "correction", target: key, rev, reason: UPDATE_REASON, record });
  };
  const replace = new Map();
  const fresh = records.filter((r) => {
    const key = recordKey(r);
    const was = have.get(key);
    if (was?.kind === "owner-session" && r.kind === "owner-session") {
      // the same session ended again the same UTC day (#1495): the day's row takes the latest totals, never a second row
      let next = keepCategory(r, was, explicit.has(r.session));
      // stale totals with an explicit category: the category applies to the corrected totals, never brings the old ones back
      if (!sameTotals(was, next) && superseded(key, next)) next = { ...next, tokens: was.tokens, usd: was.usd };
      // an automatic record with the same totals (only its split differs) keeps the committed line (#1502)
      if (sameRecord(was, next) || (!explicit.has(r.session) && r.manual !== true && sameTotals(was, next)) || stale(key, next, r)) {
        io.stderr(`skipped ${key}: already in ${path}`);
      } else {
        if (revs.has(key)) correct(key, next);
        else replace.set(key, next);
        have.set(key, next);
      }
      return false;
    }
    if (was || stale(key, r, r) || superseded(key, r)) {
      io.stderr(`skipped ${key}: already in ${path}`);
      return false;
    }
    have.set(key, r);
    if (r.kind !== "pr" && revs.has(key)) {
      correct(key, r); // the key was withdrawn by a correction: a plain line would be hidden by it and be a second record
      return false;
    }
    return true;
  });
  if (!fresh.length && !replace.size && !corrections.length) return;
  const writeFile = io.writeFile ?? ((p, text) => fs.writeFileSync(p, text, "utf8"));
  const kept = replace.size
    ? old.split("\n").map((l) => {
        if (!l.trim()) return l;
        const key = recordKey(JSON.parse(l));
        return replace.has(key) ? JSON.stringify(replace.get(key)) : l;
      }).join("\n")
    : old;
  const added = [...fresh, ...corrections];
  writeFile(path, `${kept}${kept && !kept.endsWith("\n") ? "\n" : ""}${added.map((r) => JSON.stringify(r)).join("\n")}${added.length ? "\n" : ""}`);
  io.stderr(`appended ${fresh.length} records to ${path}${replace.size || corrections.length ? `; updated ${replace.size + corrections.length} (same session and day, latest totals${corrections.length ? `; ${corrections.length} as correction lines` : ""})` : ""}`);
}

/** Flags without a value. */
const SWITCHES = new Set(["sessions", "dry-run", "github", "post"]);

function options(argv) {
  const opts = { run: [], positional: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) {
      opts.positional.push(a);
      continue;
    }
    const key = a.slice(2);
    if (SWITCHES.has(key)) {
      opts[key] = true;
      continue;
    }
    const value = argv[++i];
    if (value === undefined) throw new UsageError(`${a} needs a value`);
    if (key === "run") opts.run.push(value);
    else if (key === "cloud") (opts.cloud ??= []).push(value);
    else opts[key] = value;
  }
  return opts;
}

/**
 * CLI. `io`: { stdout(text), stderr(text), gh(args) → stdout text, readFile(path) → text, writeFile(path, text) }.
 * @returns {number} exit code
 */
const DATE_ARG = /^\d{4}-\d{2}-\d{2}$/;

export function main(argv, io) {
  const rawRead = io.readFile ?? ((p) => fs.readFileSync(p, "utf8"));
  const readFile = (p) => {
    try {
      return rawRead(p);
    } catch (e) {
      if (e instanceof UsageError) throw e;
      throw new UsageError(`${p}: cannot read the file (${e.code ?? e.message})`);
    }
  };
  // transcripts and agent logs: lines from the file, never one string (tests inject `io.readFile`: text)
  const readLog = (p) => {
    if (io.readFile) return readFile(p);
    try {
      return fileLines(p);
    } catch (e) {
      throw new UsageError(`${p}: cannot read the file (${e.code ?? e.message})`);
    }
  };
  try {
    const [mode, ...rest] = argv;
    const opts = options(rest);
    if (mode === "session") {
      const file = opts.positional[0];
      if (!file) throw new UsageError(USAGE);
      const seen = new Map();
      const { sidechainSkipped } = collectUsage(readLog(file), {
        path: file,
        seen,
        skipSidechain: true,
        since: opts.since,
        until: opts.until,
      });
      const u = { ...addUp(seen), sidechainSkipped };
      if (u.messages === 0 && (opts.since || opts.until)) {
        io.stderr("warning: no messages in the window --since/--until — the sums below are zero");
      }
      io.stdout(
        `messages ${grouped(u.messages)} · input ${grouped(u.input)} · cache creation ${grouped(u.cacheCreation)} · ` +
          `cache read ${oneDecimal(u.cacheRead / 1e6)} млн (${grouped(u.cacheRead)}) · output ${grouped(u.output)} · ` +
          `${u.sidechainSkipped} sidechain records skipped`,
      );
      for (const line of modelLines(addUpByModel(seen))) io.stdout(line);
      return 0;
    }
    if (mode === "session-events") return runSessionEvents(opts, io, { readFile, exists: io.exists ?? ((p) => fs.existsSync(p)) });
    if (mode === "append") {
      if (!opts.body) throw new UsageError(`--body is required\n${USAGE}`);
      const body = readFile(opts.body);
      let row = opts.row;
      const thread = isThreadSegment(opts.segment);
      if (opts.sessions && !row && thread && opts.lead) {
        throw new UsageError("a thread or coordinator segment does not read a transcript: drop --lead (snapshots and PR rows only)");
      }
      if (opts.sessions && !row && !thread && !opts.lead) throw new UsageError("the «Сесії» row needs --lead <the lead's transcript.jsonl>");
      if (opts.sessions && !row) {
        for (const key of thread ? ["segment", "end", "prs"] : ["segment", "start", "end", "prs"])
          if (!opts[key]) throw new UsageError(`--sessions needs --${key} (or --row)\n${USAGE}`);
        const snap = (p) => {
          try {
            return readSnapshot(JSON.parse(readFile(p)), p);
          } catch (e) {
            if (e instanceof UsageError) throw e;
            throw new UsageError(`${p}: not JSON`);
          }
        };
        const prs =
          opts.prs.trim() === "none"
            ? []
            : opts.prs.split(",").map((p) => `#${p.trim().replace(/^#/, "")}`).filter((p) => p !== "#");
        const end = snap(opts.end);
        // A thread session that began inside the period has no start snapshot: it counts from zero at --started
        // (or at the `created_at` of the end snapshot).
        let start;
        if (opts.start) start = snap(opts.start);
        else {
          const raw = JSON.parse(readFile(opts.end));
          const at = Date.parse(opts.started ?? raw?.ccr?.created_at ?? raw?.created_at ?? "");
          if (!Number.isFinite(at)) throw new UsageError("without --start the session counts from zero: give --started <ISO> (or save the `get_session` result with `created_at`)");
          start = { at: new Date(at), cacheRead: 0, output: 0, usd: 0 };
        }
        const lead = opts.lead ? leadCacheRead(readLog(opts.lead), opts.lead, start, end) : undefined;
        row = sessionRow(body, { segment: opts.segment, start, end, prs, note: opts.note, lead });
        io.stdout(row);
      }
      if (!row) throw new UsageError(`--body and --row are required\n${USAGE}`);
      const updated = appendRow(body, row, { table: opts.sessions ? "sessions" : "pr" });
      const writeFile = io.writeFile ?? ((p, text) => fs.writeFileSync(p, text, "utf8"));
      writeFile(opts.body, updated);
      io.stderr(
        `appended to the table ${opts.sessions ? "«Сесії»" : "«PR»"} in ${opts.body}; now: ` +
          "gh api -X PATCH repos/{owner}/{repo}/issues/180 -F body=@" + opts.body,
      );
      return 0;
    }
    if (mode === "batch") {
      if (!opts.body) throw new UsageError(`batch needs --body\n${USAGE}`);
      // PRC-02 (owner, 2026-12-03): the agents come from the session's meta files; a hand-kept ledger is an optional override.
      const subagents = opts.subagents ?? (opts.lead && !opts.ledger ? `${opts.lead.replace(/\.jsonl$/, "")}/subagents` : undefined);
      if (!subagents && !opts.ledger) throw new UsageError(`batch needs --subagents <session>/subagents (or --lead, or --ledger with --tasks)\n${USAGE}`);
      if (opts.ledger && !subagents && !opts.tasks) throw new UsageError(`batch --ledger without --subagents needs --tasks\n${USAGE}`);
      const sessions = ["start", "end", "segment"].filter((k) => opts[k]);
      if (sessions.length && sessions.length < 3) throw new UsageError("the «Сесії» row needs --start, --end and --segment together");
      const pairs = (text) =>
        Object.fromEntries(
          (text ?? "").split(",").filter(Boolean).map((p) => {
            const at = p.indexOf("=");
            if (at < 0) throw new UsageError(`${p}: need <#PR>=<value>`);
            return [`#${p.slice(0, at).trim().replace(/^#/, "")}`, p.slice(at + 1).trim()];
          }),
        );
      const list = (text) => text.split(",").map((p) => `#${p.trim().replace(/^#/, "")}`).filter((p) => p !== "#");
      const types = pairs(opts.types);
      if (sessions.length && !opts.lead) throw new UsageError("the «Сесії» row needs --lead <the lead's transcript.jsonl>");
      const branches = pairs(opts.branches);
      const exists = io.exists ?? ((p) => fs.existsSync(p));
      // A branch-name key (the PR did not exist when the agent started) → the PR number by its head branch.
      const found = new Map();
      const resolvePr = io.resolvePr ?? ((branch) => {
        let list;
        try {
          list = JSON.parse(io.gh(["api", `repos/{owner}/{repo}/pulls?head={owner}:${encodeURIComponent(branch)}&state=all`]));
        } catch {
          throw new UsageError(`${branch}: could not look up its pull request on GitHub`);
        }
        return Array.isArray(list) && list.length ? list[0].number : undefined;
      });
      const snap = (p) => {
        try {
          return readSnapshot(JSON.parse(readFile(p)), p);
        } catch (e) {
          if (e instanceof UsageError) throw e;
          throw new UsageError(`${p}: not JSON`);
        }
      };
      const [start, end] = sessions.length ? [snap(opts.start), snap(opts.end)] : [];
      let ledger = [];
      const unbound = [];
      const windowAgents = new Map(); // agentId → the agent of the window (for «-» ledger lines)
      const noPr = new Map(); // agentId → agent named in --ledger with the key «-»: it belongs to no PR
      if (subagents) {
        const since = opts.since ?? start?.at.toISOString();
        const until = opts.until ?? end?.at.toISOString();
        if (!since && !opts.prs) {
          throw new UsageError("batch without --ledger needs --since <ISO>, --start <snapshot> or --prs: else every PR of the session's history gets a row");
        }
        const fsx = { list: io.list ?? ((d) => fs.readdirSync(d)), readFile, readLog, exists };
        const inWindow = (a) => {
          if (!since) return true;
          const t = a.log ? logStart(readLog(a.log)) : NaN;
          return t >= Date.parse(since) && (!until || t < Date.parse(until));
        };
        for (const a of readAgents(subagents, fsx)) {
          const recent = inWindow(a);
          if (recent) windowAgents.set(a.agentId, a);
          let pr = a.pr ?? a.branch;
          if (!pr) {
            if (recent) unbound.push(a); // АН-5: an error after the --ledger lines are read, not a warning
            continue;
          }
          if (recent && !a.finished) io.stderr(`warning: agent ${a.agentId} «${a.description}» (${pr}) has not finished`);
          ledger.push({ pr, fromMeta: true, role: a.role, model: a.model, agentId: a.agentId, log: a.log ?? `${subagents.replace(/\/$/, "")}/agent-${a.agentId}.jsonl`, recent });
        }
      }
      if (opts.ledger) {
        // The override: a ledger line replaces the meta entry of its agentId (PR, role, model, reason) or adds a run.
        for (const l of parseLedger(readFile(opts.ledger), opts.ledger)) {
          if (l.pr === NO_PR_KEY) {
            const a = l.noLog ? undefined : windowAgents.get(l.agentId);
            if (!a) io.stderr(`warning: ledger: «${NO_PR_KEY}» line for agent ${l.agentId}, which is not an agent of the window — ignored`);
            else {
              noPr.set(l.agentId, a);
              ledger = ledger.filter((m) => m.agentId !== l.agentId);
            }
            continue;
          }
          const i = ledger.findIndex((m) => m.agentId === l.agentId && !l.noLog);
          const log = i >= 0 ? ledger[i].log : opts.tasks ? undefined : `${subagents.replace(/\/$/, "")}/agent-${l.agentId}.jsonl`;
          const entry = { ...l, log, recent: true };
          if (i >= 0) ledger[i] = entry;
          else ledger.push(entry);
        }
      }
      const lost = unbound.filter((a) => !noPr.has(a.agentId) && !ledger.some((l) => l.agentId === a.agentId));
      if (lost.length) {
        throw new UsageError(`${lost.map((a) => `agent ${a.agentId} «${a.description}»`).join("; ")}: the brief has no «PR: #N» (an author before the PR: «Гілка: <назва>») — add the lines to the brief, or name the agent in --ledger`);
      }
      // Meta entries: one listing of the latest PRs first (an author's brief names only its branch), then a lookup per
      // branch for the agents of the window only; a branch without a PR is a warning there, not an error.
      let heads;
      const refOf = new Map(); // #PR → its head branch, for CI minutes when --branches does not name it
      const fromList = (branch) => {
        if (!heads) {
          heads = new Map();
          try {
            const all = JSON.parse(io.gh(["api", "repos/{owner}/{repo}/pulls?state=all&sort=updated&direction=desc&per_page=100"]));
            if (Array.isArray(all)) {
              for (const p of all) {
                if (p?.head?.ref && !heads.has(p.head.ref)) heads.set(p.head.ref, p.number);
                if (p?.head?.ref && Number.isInteger(p.number)) refOf.set(`#${p.number}`, p.head.ref);
              }
            }
          } catch {
            // fall back to the lookup per branch
          }
        }
        return heads.get(branch);
      };
      ledger = ledger.flatMap((l) => {
        if (l.pr.startsWith("#")) return [l];
        if (!found.has(l.pr)) {
          const n = l.fromMeta ? (fromList(l.pr) ?? (l.recent ? resolvePr(l.pr) : undefined)) : resolvePr(l.pr);
          if (!Number.isInteger(n)) {
            if (!l.fromMeta) throw new UsageError(`${l.pr}: no pull request has this head branch`);
            if (l.recent) io.stderr(`warning: agent ${l.agentId}: no pull request has its branch ${l.pr} yet — not counted`);
            return [];
          }
          found.set(l.pr, `#${n}`);
          if (!branches[`#${n}`]) branches[`#${n}`] = l.pr;
        }
        return [{ ...l, pr: found.get(l.pr) }];
      });
      let scope = opts.prs ? list(opts.prs) : [...new Set(ledger.filter((l) => l.recent).map((l) => l.pr))];
      const body = readFile(opts.body);
      const ciOf = (pr, branch) => {
        if (!branch) throw new UsageError(`${pr}: no branch — give --branches ${pr}=<branch> (CI minutes come from its Actions runs)`);
        const p = JSON.parse(io.gh(["api", `repos/{owner}/{repo}/pulls/${pr.slice(1)}`]));
        const window = p?.created_at ? { from: p.created_at, to: p.merged_at ?? p.closed_at ?? null } : undefined;
        return ciMinutes(fetchRuns(io.gh, branch, `${pr}: the GitHub Actions runs`), window);
      };
      const branchOf = (pr) => {
        if (branches[pr] || !subagents) return branches[pr];
        fromList("");
        if (!refOf.has(pr)) {
          try {
            const ref = JSON.parse(io.gh(["api", `repos/{owner}/{repo}/pulls/${pr.slice(1)}`]))?.head?.ref;
            if (ref) refOf.set(pr, ref);
          } catch {
            // no branch: ciOf names the missing --branches
          }
        }
        return refOf.get(pr);
      };
      // A number from a description that GitHub does not know as a PR («Migrate #180 …» names the issue #180) is a
      // warning, not the end of the run; --prs keeps the hard error.
      if (subagents && !opts.prs) {
        const have = new Set(prRowKeys(body));
        scope = scope.filter((pr) => {
          if (have.has(pr) || branchOf(pr)) return true;
          io.stderr(`warning: ${pr}: GitHub has no pull request with this number (an issue?) — not counted; give --branches ${pr}=<branch> or --prs if it is one`);
          return false;
        });
      }
      let jsonlHave;
      if (opts.jsonl) {
        try {
          jsonlHave = new Set(parseRecords(exists(opts.jsonl) ? readFile(opts.jsonl) : "", opts.jsonl).filter((r) => r.kind === "pr").map((r) => `#${r.pr}`));
        } catch (e) {
          throw new UsageError(e.message);
        }
      }
      const result = batchRows(body, ledger, {
        jsonlHave,
        tasksDir: opts.tasks,
        prs: scope,
        types,
        branchOf,
        ciOf,
        io: { readFile, readLog, exists },
      });
      for (const w of result.warnings) io.stderr(`warning: ${w}`);
      for (const pr of result.skipped) io.stderr(`skipped ${pr}: already has a row`);
      // А2 (owner, 2026-12-03): the JSONL record of each PR; the #180 row gets the extra columns its header names
      // after «Примітка» (old rows stay as they are).
      const t = locateTable(body, TABLES.pr);
      const extras = tableCells(t.lines[t.header]).slice(PR_BASE_COLUMNS);
      const wantRecords = Boolean(opts.jsonl) || extras.length > 0;
      const work = pairs(opts.work);
      for (const [pr, w] of Object.entries(work)) if (!WORK_KINDS.includes(w)) throw new UsageError(`--work ${pr}=${w}: must be one of ${WORK_KINDS.join(", ")}`);
      const events = wantRecords ? readEvents(readFile, opts.events) : [];
      // АН-6: counts the log cannot give — `--syncs #N=2`, `--dur #N=340` (minutes), `--round2 #N=ci`; А9: the version of the rules read now
      const syncs = pairs(opts.syncs);
      const durs = pairs(opts.dur);
      const round2s = pairs(opts.round2);
      const numberPairs = (o, pr, key) => (o[pr] !== undefined && /^\d+$/.test(o[pr]) ? { [key]: Number(o[pr]) } : {});
      const rulesPath = opts.rules ?? "AGENTS.md";
      const exists0 = io.exists ?? ((p) => fs.existsSync(p));
      const rulesField = exists0(rulesPath) ? { rules: rulesVersion(readFile(rulesPath)) } : {};
      const records = [];
      let updated = body;
      let noPrLine;
      if (noPr.size) {
        const seenNoPr = new Map();
        for (const a of noPr.values()) {
          const log = a.log ?? `${subagents.replace(/\/$/, "")}/agent-${a.agentId}.jsonl`;
          try {
            collectUsage(readLog(log), { path: log, seen: seenNoPr });
          } catch (e) {
            if (!(e instanceof UsageError)) throw e;
            io.stderr(`warning: agent ${a.agentId} (no PR): ${e.message} — counted as zero`);
          }
        }
        const sum = addUp(seenNoPr);
        noPrLine = `Агенти без PR: ${noPr.size}, cache read ${oneDecimal(sum.cacheRead / 1e6)} млн, output ${grouped(sum.output / 1000)} тис.`;
      }
      for (const r of result.rows) {
        let row = r.row;
        if (wantRecords) {
          const { record, warnings } = prRecord({ ...r.data, events, work: work[r.pr], meta: prMeta(io, r.pr), extra: { ...r.data.extra, ...rulesField, ...numberPairs(syncs, r.pr, "syncs"), ...numberPairs(durs, r.pr, "dur"), ...(round2s[r.pr] ? { round2: round2s[r.pr] } : {}) } });
          for (const w of warnings) io.stderr(`warning: ${r.pr}: ${w}`);
          records.push(record);
          const x = extraCells(record);
          row += extras.map((name) => ` ${x[name] ?? "—"} |`).join("");
        }
        if (r.inBody) {
          io.stderr(`${r.pr}: already has a row in the body — only the JSONL record is written`);
          continue;
        }
        updated = appendRow(updated, row);
        io.stdout(row);
        for (const l of r.lines) io.stdout(l);
      }
      for (const rec of records) io.stdout(JSON.stringify(rec));
      if (noPrLine) io.stdout(noPrLine);
      if (sessions.length) {
        const lead = opts.lead ? leadCacheRead(readLog(opts.lead), opts.lead, start, end) : undefined;
        const row = sessionRow(updated, { segment: opts.segment, start, end, prs: scope, note: [opts.note, noPrLine].filter(Boolean).join("; "), lead });
        updated = appendRow(updated, row, { table: "sessions" });
        io.stdout(row);
        // #1496: the day's total = lead + agents («Сесії») + owner sessions; the owner part from the journal, else from the body table
        // --day names one day; else every UTC day of the batch window (start..end), so a window over 00:00 UTC counts both
        if (opts.day !== undefined && !DATE_ARG.test(opts.day)) throw new UsageError("--day: YYYY-MM-DD");
        const days = [];
        if (opts.day) days.push(opts.day);
        else for (let t = Date.parse(start.at.toISOString().slice(0, 10)); t <= end.at.getTime(); t += 86_400_000) days.push(new Date(t).toISOString().slice(0, 10));
        const day = days.length > 1 ? `${days[0]} … ${days.at(-1)}` : days[0];
        let journal = null;
        if (opts.jsonl && (io.exists ?? ((p) => fs.existsSync(p)))(opts.jsonl)) {
          try {
            journal = parseRecords(readFile(opts.jsonl), opts.jsonl);
          } catch (e) {
            throw new UsageError(e.message);
          }
        }
        const owner = mergeOwnerTotals(days.map((d) => (journal ? ownerTotals(journal, d) : null) ?? ownerTotalsFromBody(updated, d)));
        io.stdout(dayTotalLine(day, { cacheRead: end.cacheRead - start.cacheRead, output: end.output - start.output, usd: end.usd - start.usd }, owner));
      }
      if (opts["dry-run"]) {
        io.stderr("dry run: the body file is not changed");
      } else if (updated !== body) {
        const writeFile = io.writeFile ?? ((p, text) => fs.writeFileSync(p, text, "utf8"));
        writeFile(opts.body, updated);
        io.stderr(`appended ${result.rows.filter((r) => !r.inBody).length} rows to ${opts.body}; now: gh api -X PATCH repos/{owner}/{repo}/issues/180 -F body=@${opts.body}`);
      } else io.stderr("nothing to add");
      if (opts.jsonl && !opts["dry-run"]) {
        appendRecords(opts.jsonl, records, { io, readFile, exists });
        // А9 (АН-9): the day's blind forecast is written by the command, not by the lead's memory (README.md, «АН-9»)
        writeForecast(opts, io, { readFile, exists, events });
      }
      return 0;
    }
    if (mode === "limit-snapshot") return runLimitSnapshot(opts, io, { readFile, exists: io.exists ?? ((p) => fs.existsSync(p)), UsageError });
    if (mode === "lead-day") {
      // А2 (owner, 2026-12-03): the daily «сам ведучий» record — the lead's own calls of one UTC day, by model.
      const file = opts.positional[0];
      if (!file || !/^\d{4}-\d{2}-\d{2}$/.test(opts.date ?? "")) throw new UsageError(`lead-day needs <transcript.jsonl> --date YYYY-MM-DD\n${USAGE}`);
      const since = `${opts.date}T00:00:00Z`;
      const until = new Date(Date.parse(since) + 86_400_000).toISOString();
      const seen = new Map();
      collectUsage(readLog(file), { path: file, seen, skipSidechain: true, since, until });
      if (seen.size === 0) io.stderr(`warning: no lead calls on ${opts.date}`);
      // owner, 2026-12-11: the day's cost split by step into categories (the lead's coordination is «Ведучий», his own file edits take the file category)
      const inDay = parseLines(readLog(file)).filter((r) => r.timestamp && Date.parse(r.timestamp) >= Date.parse(since) && Date.parse(r.timestamp) < Date.parse(until));
      const prices = readPrices(readFile, opts.prices);
      const steps = readSteps(inDay, { skipSidechain: true });
      // owner, 2026-12-16: what the coordination went to — each call's cost to its turn's PR and cause (README.md, «coord»)
      const exists = io.exists ?? ((p) => fs.existsSync(p));
      const subagents = opts.subagents ?? `${file.replace(/\.jsonl$/, "")}/subagents`;
      const prOf = new Map();
      if (exists(subagents)) {
        for (const a of readAgents(subagents, { list: io.list ?? ((d) => fs.readdirSync(d)), readFile, readLog, exists })) if (a.pr) prOf.set(a.agentId, a.pr);
      } else if (opts.subagents) throw new UsageError(`${subagents}: no such subagents directory`);
      const weights = steps.map((s) => stepWeight(s, prices));
      const byUsd = weights.every((w) => w.usd !== null);
      const cost = new Map(steps.map((s, i) => [s.id, byUsd ? weights[i].usd : weights[i].tokens]));
      const turns = leadTurns(readLog(file), { agentPr: (id) => prOf.get(id), all: true });
      const coord = coordOf(turns, cost);
      // А9 (АН-9): a coordination step takes the direction of its turn — the owner, a restart, or the PR's direction from the journal
      const journal = opts.jsonl && exists(opts.jsonl) ? parseRecords(readFile(opts.jsonl), opts.jsonl) : [];
      const split = splitOf(refineLeadSteps(classifySteps(steps, { lead: true, fallback: LEAD }), turns, prDirections(journal)), prices);
      const record = leadDayRecord(opts.date, [...seen.values()], split, coord, leadFacts(readLog(file), { since, until }));
      io.stdout(JSON.stringify(record));
      if (opts.jsonl && !opts["dry-run"]) appendRecords(opts.jsonl, [record], { io, readFile, exists: io.exists ?? ((p) => fs.existsSync(p)) });
      return 0;
    }
    if (mode === "retro") {
      // one-off retroactive recompute of the per-step split and of each step's day (owner, 2026-12-11; #1505); README.md, «retro»
      return runRetro(opts, { ...io, readFile: rawRead, readLog }, { prices: readPrices(readFile, opts.prices) });
    }
    if (mode === "owner-day") {
      // Owner sessions (owner, 2026-12-11): numbers and opaque ids only, never transcript text. README.md, «Сесії власника».
      if (!DATE_ARG.test(opts.date ?? "")) throw new UsageError(`owner-day needs --date YYYY-MM-DD\n${USAGE}`);
      const cloudFiles = [...(opts.cloud ?? []), ...(opts.cloud ? opts.positional : [])];
      if (!opts.local && !cloudFiles.length) throw new UsageError(`owner-day needs --local <dir> and/or --cloud <get_session.json …>\n${USAGE}`);
      const prices = readPrices(readFile, opts.prices);
      const exclude = new Set((opts.exclude ?? "").split(",").filter(Boolean));
      const overrides = parseCategoryOverrides(opts.category);
      // offline tie to a defect: the PRs of the journal with «Вид роботи: дефект» (no network)
      const exists0 = io.exists ?? ((p) => fs.existsSync(p));
      let defects = new Set();
      if (opts.jsonl && exists0(opts.jsonl)) {
        try {
          defects = defectPrs(parseRecords(readFile(opts.jsonl), opts.jsonl));
        } catch {
          // a damaged journal is reported below
        }
      }
      const headOf = lazyHeads(io.gh);
      let records = [];
      if (opts.local) {
        let ids;
        try {
          ids = localSessionIds(opts.local);
        } catch {
          throw new UsageError("--local: cannot read the directory");
        }
        for (const id of ids.filter((i) => !exclude.has(i))) records.push(...localSessionRecords(sessionFiles(opts.local, id), id, { date: opts.date, prices, defects, headOf, readFile: io.readFile ? rawRead : readLog, warn: io.stderr }));
      }
      cloudFiles.forEach((f, i) => {
        let json;
        try {
          json = JSON.parse(rawRead(f));
        } catch {
          throw new UsageError(`--cloud file ${i + 1}: cannot read it or not JSON`);
        }
        // owner decision 2026-12-11: only Willowsum sessions; a title, repo or project that is visible and does not match → skipped
        if (cloudInScope(json) === false) {
          io.stderr(`skipped --cloud file ${i + 1}: not a Willowsum session (title, repository or project)`);
          return;
        }
        records.push(cloudSessionRecord(json, `--cloud file ${i + 1}`, opts.date, { prices, defects }));
      });
      // a cloud snapshot is cumulative: with --jsonl a session of earlier days counts only its growth since its last record
      if (opts.jsonl && exists0(opts.jsonl)) {
        const journal = parseRecords(readFile(opts.jsonl), opts.jsonl);
        records = records.flatMap((r) => {
          if (r.source !== "cloud") return [r];
          const g = cloudGrowth(r, journal);
          if (g.drop) io.stderr(`skipped ${r.session} ${r.date}: no growth since the last record`);
          return g.drop ? [] : [g.record];
        });
      }
      records = withCategory(records, overrides);
      for (const id of Object.keys(overrides)) if (!records.some((r) => r.session === id)) io.stderr(`warning: --category ${id}: no such session among today's records`);
      const explicit = new Set(Object.keys(overrides));
      const exists = io.exists ?? ((p) => fs.existsSync(p));
      if (opts.jsonl) {
        let have;
        try {
          have = new Map((exists(opts.jsonl) ? parseRecords(readFile(opts.jsonl), opts.jsonl) : []).map((r) => [recordKey(r), r]));
        } catch (e) {
          throw new UsageError(e.message);
        }
        // a session already in the journal with the same totals is skipped; with new totals (it ended again) the row is updated
        records = records.map((r) => keepCategory(r, have.get(recordKey(r)), explicit.has(r.session))).filter((r) => {
          const was = have.get(recordKey(r));
          if (!was || !(sameRecord(was, r) || (!explicit.has(r.session) && r.manual !== true && sameTotals(was, r)))) return true;
          io.stderr(`skipped ${r.session} ${r.date}: already in the journal`);
          return false;
        });
      }
      for (const r of records) io.stdout(JSON.stringify(r));
      io.stdout(summaryLine(records, opts.date));
      if (opts.jsonl && !opts["dry-run"]) appendRecords(opts.jsonl, records, { io, readFile, exists, explicit });
      if (opts.post && records.length && !opts["dry-run"]) {
        const text = commentText(records, opts.date);
        if (postComment(io.gh, text)) io.stderr("posted to #180");
        else io.stdout(`gh is not available or not logged in; paste this comment into #180:\n\n${text}`);
      }
      return 0;
    }
    if (mode === "owner-gaps") {
      // Gap warning (owner, 2026-12-12): UTC days since 2026-12-11 with no `owner-session` record; exit 1 when there are any.
      if (!opts.jsonl) throw new UsageError(`owner-gaps needs --jsonl <file>\n${USAGE}`);
      const to = opts.to ?? dayBefore((io.now ? io.now() : new Date()).toISOString());
      const gaps = ownerGaps(parseRecords(readFile(opts.jsonl), opts.jsonl), { from: opts.from, to });
      if (gaps.length === 0) {
        io.stdout(`Сесії власника: кожен день ${opts.from ?? OWNER_ACCOUNTING_START} … ${to} має запис.`);
        return 0;
      }
      io.stdout(`Сесії власника: немає запису за ${gaps.length} дн.: ${gaps.join(", ")}. Закрити: owner-day (README, «Сесії власника»).`);
      return 1;
    }
    if (mode === "owner-import") {
      // The lead reads the owner's #180 comments: `gh api repos/{owner}/{repo}/issues/180/comments --paginate --slurp > <file>`; only the owner's own comments count.
      if (!opts.comments || (!opts.jsonl && !opts.body)) throw new UsageError(`owner-import needs --comments <file> and --jsonl <file> and/or --body <#180 body file>\n${USAGE}`);
      let bodies;
      try {
        bodies = ownerCommentBodies(readFile(opts.comments));
      } catch {
        throw new UsageError("--comments: save it with `gh api repos/{owner}/{repo}/issues/180/comments --paginate --slurp > <file>` (JSON with the authors)");
      }
      const overrides = parseCategoryOverrides(opts.category);
      const found = withCategory(recordsInText(bodies.join("\n")), overrides);
      for (const id of Object.keys(overrides)) if (!found.some((r) => r.session === id)) io.stderr(`warning: --category ${id}: no such session in the comments`);
      const explicit = new Set(Object.keys(overrides));
      const exists = io.exists ?? ((p) => fs.existsSync(p));
      if (opts.jsonl && !opts["dry-run"]) appendRecords(opts.jsonl, found, { io, readFile, exists, explicit });
      if (opts.body) {
        const body = readFile(opts.body);
        const { body: updated, added, updated: changed } = addToBodyTable(body, found, explicit);
        if (updated !== body && !opts["dry-run"]) (io.writeFile ?? ((p, text) => fs.writeFileSync(p, text, "utf8")))(opts.body, updated);
        io.stderr(`${added} rows added${changed ? `, ${changed} updated` : ""} in the table «Сесії власника» of ${opts.body}`);
      }
      io.stdout(summaryLine(found, "з коментарів"));
      return 0;
    }
    if (mode === "view") {
      if (!opts.jsonl) throw new UsageError(`view needs --jsonl <file>\n${USAGE}`);
      const prices = readPrices(readFile, opts.prices);
      let records;
      try {
        records = parseRecords(readFile(opts.jsonl), opts.jsonl);
      } catch (e) {
        throw new UsageError(e.message);
      }
      for (const line of renderView(records, prices)) io.stdout(line);
      return 0;
    }
    if (mode === "dashboard") {
      // PRC-02, дашборд «В» а): rolling SP price, remaining scope, calibration of the estimate. README.md, «dashboard».
      if (!opts.jsonl) throw new UsageError(`dashboard needs --jsonl <file>\n${USAGE}`);
      const format = opts.format ?? "md";
      if (format !== "md" && format !== "json") throw new UsageError("--format: md or json");
      const window = opts.window === undefined ? DEFAULT_WINDOW : Number(opts.window);
      if (!/^\d+$/.test(String(window)) || window < 20 || window > 40) throw new UsageError("--window: a whole number 20…40");
      const prices = readPrices(readFile, opts.prices);
      const events = readEvents(readFile, opts.events);
      let records;
      try {
        records = leadView(parseRecords(readFile(opts.jsonl), opts.jsonl));
      } catch (e) {
        throw new UsageError(e.message);
      }
      const plansDir = (opts.plans ?? `${REPO_ROOT}/docs/plans`).replace(/\/$/, "");
      const lookup = new Map();
      const planRows = (name) => {
        if (!lookup.has(name)) {
          const file = `${plansDir}/${name}`;
          if (!PLAN_FILE_NAME.test(name)) lookup.set(name, null);
          else {
            try {
              lookup.set(name, parsePlan(readFile(file), file));
            } catch (e) {
              io.stderr(`warning: ${file}: the plan cannot be read — its PRs are «без класу»`);
              lookup.set(name, null);
            }
          }
        }
        return lookup.get(name);
      };
      const classOf = (r) => {
        const key = planKey(r.plan);
        return (key && planRows(key.split(" №")[0])?.find((p) => p.key === key)?.class) || null;
      };
      let rem = null;
      let planName = null;
      if (opts.plan) {
        planName = opts.plan === "latest" ? latestPlanName((io.list ?? ((d) => fs.readdirSync(d)))(plansDir)) : opts.plan;
        if (!planName) throw new UsageError(`--plan latest: no poc-wave-N.md or wave-N.md in ${plansDir}`);
        const rows = planRows(planName);
        if (!rows) throw new UsageError(`--plan ${opts.plan}: not a readable poc-wave-N.md or wave-N.md in ${plansDir} (or pass \`latest\`)`);
        let history = null;
        if (opts.history) {
          try {
            history = JSON.parse(readFile(opts.history));
          } catch {
            throw new UsageError(`${opts.history}: not JSON`);
          }
          if (!Array.isArray(history?.points)) throw new UsageError(`${opts.history}: not a history file (points)`);
        }
        rem = remaining(rows, records, history);
      }
      const excluded = excludedDays(events);
      const left = records.filter((r) => r.kind === "pr" && r.at && excluded.has(r.at.slice(0, 10)) && r.sp).length;
      const data = { price: spPrice(records, { classOf, window, excluded, prices }), remaining: rem, calibration: calibration(records, { classOf }), window, pricesVersion: prices.version, excludedCount: left };
      // Blocks «Чекає на вас», «Дефекти», «Техборг» (owner, 2026-12-03): the register's first dates come from git and the
      // issues and PR bodies from GitHub (gh api REST) here only; dashboard-blocks.mjs gets them as data.
      const optionalText = (path, fallback) => {
        if (path) return readFile(path);
        try {
          return readFile(fallback);
        } catch {
          return null;
        }
      };
      const registerPath = opts.register ?? `${REPO_ROOT}/docs/plans/owner-questions-later.md`;
      const registerText = optionalText(opts.register, registerPath);
      const releasesText = optionalText(opts.releases, `${REPO_ROOT}/docs/plans/releases.md`);
      const register = registerText === null ? null : parseRegister(registerText);
      const releases = releasesText === null ? null : releaseOrder(releasesText);
      const since = new Map();
      let shallow = null;
      if (register && io.git) {
        try {
          shallow = io.git(["rev-parse", "--is-shallow-repository"], REPO_ROOT).trim() === "true";
        } catch {
          shallow = null;
        }
        // The question's first 60 characters, not the whole cell: rows Q-033…Q-056 were reformatted on 2026-12-03.
        for (const r of register.filter((x) => x.open && BLOCKING.includes(x.type))) {
          const firsts = [[...r.question].slice(0, 60).join(""), `| ${r.q} |`].filter(Boolean).flatMap((needle) => {
            try {
              return io.git(["log", "--format=%cI", "-S", needle, "--", registerPath], REPO_ROOT).split("\n").map((l) => l.trim()).filter(Boolean).slice(-1);
            } catch {
              return [];
            }
          });
          const at = earliest(firsts);
          if (at) since.set(r.q, at);
        }
      }
      let issues = null;
      let pulls = null;
      let labelNames = null;
      if (opts.github) {
        const slurp = (url) => JSON.parse(io.gh(["api", "--paginate", "--slurp", url]));
        let bugs = null;
        try {
          // A label the repository does not have is a missing source, not zero issues (GitHub returns [] for it).
          labelNames = new Set(slurp("repos/{owner}/{repo}/labels?per_page=100").flat().map((l) => l?.name));
          bugs = issueList(slurp("repos/{owner}/{repo}/issues?state=all&labels=bug&per_page=100"));
          const debt = issueList(slurp("repos/{owner}/{repo}/issues?state=all&labels=tech-debt&per_page=100"));
          issues = [...new Map([...bugs, ...debt].map((i) => [i.number, i])).values()];
        } catch (e) {
          io.stderr(`warning: GitHub issues could not be read (${e.message}) — «Дефекти» and «Техборг» say «немає даних»`);
          bugs = null;
          labelNames = null;
        }
        if (bugs?.length) {
          try {
            const list = slurp("repos/{owner}/{repo}/pulls?state=all&per_page=100").flat();
            if (!list.every((p) => p && typeof p.number === "number")) throw new Error("not a pull request list");
            pulls = list.map((p) => ({ number: p.number, body: p.body ?? "" }));
          } catch (e) {
            io.stderr(`warning: GitHub PR bodies could not be read (${e.message}) — defects' share of tokens says «немає даних»`);
          }
        }
      }
      let historyAll = null;
      if (opts.history) {
        try {
          historyAll = JSON.parse(readFile(opts.history));
        } catch {
          throw new UsageError(`${opts.history}: not JSON`);
        }
      }
      // «Зараз»: also the date of HEAD, so stale data does not undercount days (the pure functions stay clock-free).
      let headAt = null;
      if (io.git) {
        try {
          headAt = io.git(["log", "-1", "--format=%cI", "HEAD"], REPO_ROOT).trim();
        } catch {
          headAt = null;
        }
      }
      const blocksAsOf = latest([
        headAt,
        ...(historyAll?.points ?? []).map((p) => p[1]),
        ...records.map((r) => r.at),
        ...(issues ?? []).flatMap((i) => [i.created_at, i.updated_at, i.closed_at]),
        ...since.values(),
      ]);
      const waiting = waitingOnOwner({ register, since, shallow, releases, asOf: blocksAsOf, planRows: planName ? planRows(planName) : null, records });
      // Each block is collected first: `--format json` publishes them for the progress page (PRC-02, owner, 2026-12-04).
      const blocks = [];
      blocks.push({ id: "waiting", lines: renderWaiting(waiting) });
      blocks.push({ id: "a", lines: renderDashboard(data) });
      // Part б): the limit and forecast journals are optional; a part without its source says «немає даних».
      const jsonlOf = (path, label) => {
        try {
          return readFile(path).split("\n").filter((l) => l.trim()).map((l) => JSON.parse(l));
        } catch (e) {
          throw new UsageError(`${path}: ${label} is not readable JSON lines (${e.message})`);
        }
      };
      const snapshots = opts.limits ? jsonlOf(opts.limits, "--limits") : null;
      const forecasts = opts.forecasts ? jsonlOf(opts.forecasts, "--forecasts") : null;
      const history = historyAll;
      const times = [...(history?.points ?? []).map((p) => p[1]), ...records.map((r) => r.at).filter(Boolean)].sort();
      const asOf = times.length ? times[times.length - 1] : null;
      const weeks = snapshots ? limitWeeks(snapshots) : [];
      const part = {
        shares: snapshots ? tokenShares(records, weeks) : null,
        rate: snapshots ? limitRate(snapshots, limitPeriods(JSON.parse(fs.readFileSync(new URL("../progress-dashboard/limit-periods.json", import.meta.url), "utf8")))) : null,
        forecast: forecasts ? forecastCalibration(forecasts, { history, records, asOf, weeks }) : null,
        corridor: corridor(data.price.groups, { window }),
        cusum: cusum(data.calibration.rows),
        ownerGaps: blocksAsOf ? ownerGaps(records, { to: dayBefore(blocksAsOf) }) : null,
      };
      blocks.push({ id: "b", lines: renderDashboardB(part) });
      // The PoC exit checklist, conditions 2–6 (owner, 2026-12-03): coverage JSON and tags are optional sources.
      let coverage = null;
      if (opts.coverage) {
        try {
          coverage = JSON.parse(readFile(opts.coverage));
        } catch (e) {
          throw new UsageError(`${opts.coverage}: --coverage is not readable JSON (${e.message})`);
        }
        if (!Array.isArray(coverage?.features)) throw new UsageError(`${opts.coverage}: no \`features\` — write it with node tools/req-check/index.mjs --coverage-json <file>`);
      }
      let tags = null;
      try {
        if (io.git) tags = io.git(["tag", "--list"], REPO_ROOT).split("\n").map((t) => t.trim()).filter(Boolean);
      } catch {
        tags = null;
      }
      // The owner's confirmations of conditions 2–6 (default docs/plans/poc-exit-confirmed.json; absent file — none).
      const confirmedText = optionalText(opts.confirmed, `${REPO_ROOT}/docs/plans/poc-exit-confirmed.json`);
      let confirmed = [];
      if (confirmedText !== null) {
        try {
          confirmed = JSON.parse(confirmedText);
        } catch (e) {
          throw new UsageError(`--confirmed is not readable JSON (${e.message})`);
        }
        const ok = (x) => Number.isInteger(x?.n) && /^\d{4}-\d{2}-\d{2}$/.test(x?.at ?? "") && Number.isInteger(x?.issue);
        if (!Array.isArray(confirmed) || !confirmed.every(ok)) throw new UsageError("--confirmed: expected [{ n, at: YYYY-MM-DD, issue }]");
      }
      blocks.push({ id: "exit-poc", lines: renderExitChecklist(exitChecklist({ coverage, records, tags, confirmed })) });
      blocks.push({ id: "defects", lines: renderDefects(defects({ issues, pulls, records, releases, asOf: blocksAsOf, labelExists: labelNames?.has("bug") ?? true })) });
      blocks.push({ id: "tech-debt", lines: renderTechDebt(techDebt({ issues, asOf: blocksAsOf, labelExists: labelNames?.has("tech-debt") ?? true })) });
      if (format === "json") io.stdout(JSON.stringify(dashboardJson(blocks, blocksAsOf)));
      else blocks.forEach((b, i) => [...(i ? [""] : []), ...b.lines].forEach((line) => io.stdout(line)));
      return 0;
    }
    if (mode === "journal-check") {
      // А2: docs/metrics/*.jsonl — schema of every line and, with --base, append-only against that ref.
      const root = (opts.root ?? REPO_ROOT).replace(/\/$/, "");
      const exists = io.exists ?? ((p) => fs.existsSync(p));
      const errs = [];
      for (const [kind, path] of Object.entries(JOURNALS)) {
        if (!exists(`${root}/${path}`)) {
          errs.push(`${path}: missing`);
          continue;
        }
        const text = readFile(`${root}/${path}`);
        // АН-4: with --base only the lines this change adds are checked; the base's own lines are not re-checked
        let base;
        if (opts.base) {
          try {
            base = io.git(["show", `${opts.base}:${path}`], root);
          } catch {
            base = undefined; // not on the base yet: a new file, every line is new
          }
        }
        const newFrom = opts.base ? lineCount(base) : undefined;
        errs.push(...(kind === "tokens" ? recordsErrors(text, path, { newFrom }) : journalErrors(kind, text, path, { newFrom })));
        if (kind === "tokens") {
          // #1182: needs the GitHub API; offline-safe — one warning, the rule is skipped.
          const cache = new Map();
          let offline = false;
          const closedAt = (n) => {
            if (offline) return undefined;
            if (!cache.has(n)) {
              try {
                cache.set(n, JSON.parse(io.gh(["api", `repos/{owner}/{repo}/pulls/${n}`]))?.closed_at ?? null);
              } catch (e) {
                // --github (CI): GitHub must answer; a failure (404, 403, rate limit) is an error, never a skipped rule
                if (opts.github) {
                  errs.push(`${path}: record #${n}: GitHub did not return the PR (${String(e?.message ?? e).split("\n")[0]}) — the closed-before-first-day check cannot pass`);
                  cache.set(n, undefined);
                  return undefined;
                }
                offline = true;
                io.stderr("warning: GitHub API not available — the closed-before-first-day check is skipped");
                return undefined;
              }
            }
            return cache.get(n);
          };
          // GitHub is asked only for the new records (АН-4), never for an old one
          const added = newFrom === undefined ? text : text.split("\n").slice(newFrom).join("\n");
          errs.push(...closedBeforeWorkErrors(added, closedAt, path));
        }
        if (opts.base) errs.push(...appendOnlyErrors(base, text, path));
      }
      for (const e of errs) io.stderr(`error: ${e}`);
      io.stdout(`journal-check: ${Object.keys(JOURNALS).length} files, ${errs.length} errors`);
      return errs.length ? 1 : 0;
    }
    if (mode === "wakes") {
      // PRC-02 b (owner, 2026-12-03): lead turns per PR and per cause, and the lead's average context per turn.
      const file = opts.positional[0];
      if (!file) throw new UsageError(USAGE);
      const subagents = opts.subagents ?? `${file.replace(/\.jsonl$/, "")}/subagents`;
      const exists = io.exists ?? ((p) => fs.existsSync(p));
      const prOf = new Map();
      if (exists(subagents)) {
        for (const a of readAgents(subagents, { list: io.list ?? ((d) => fs.readdirSync(d)), readFile, readLog, exists })) if (a.pr) prOf.set(a.agentId, a.pr);
      } else if (opts.subagents) throw new UsageError(`${subagents}: no such subagents directory`);
      const turns = leadTurns(readLog(file), { since: opts.since, until: opts.until, agentPr: (id) => prOf.get(id) });
      if (turns.length === 0) io.stderr("warning: no lead turns in the window --since/--until");
      const label = `Разом${opts.since || opts.until ? ` ${opts.since ?? "…"} – ${opts.until ?? "…"}` : ""}`;
      for (const line of wakesTable(turns, { label })) io.stdout(line);
      return 0;
    }
    if (mode === "archive") {
      if (!opts.body || !opts.out) throw new UsageError(`--body and --out are required\n${USAGE}`);
      const { body, archive, rows } = archivePrRows(readFile(opts.body));
      const writeFile = io.writeFile ?? ((p, text) => fs.writeFileSync(p, text, "utf8"));
      writeFile(opts.out, archive);
      writeFile(opts.body, body);
      io.stderr(
        `moved ${rows} rows of the table «PR» to ${opts.out}; the body ${opts.body} keeps the header and the line ` +
          `«${ARCHIVE_LINE}»: create the archive issue from ${opts.out}, put its link into that line, then ` +
          "gh api -X PATCH repos/{owner}/{repo}/issues/180 -F body=@" + opts.body,
      );
      return 0;
    }
    if (mode !== "pr") throw new UsageError(USAGE);
    for (const key of ["pr", "type", "rounds"])
      if (!opts[key]) throw new UsageError(`--${key} is required\n${USAGE}`);
    if (!PR_TYPES.includes(opts.type)) {
      throw new UsageError(`--type ${opts.type}: must be one of ${PR_TYPES.join(", ")} (process review 15, proposal 4)`);
    }
    if (opts.run.length === 0) throw new UsageError(`at least one --run is required\n${USAGE}`);
    const runs = opts.run.map(parseRun);
    const noLog = runs.filter((r) => !r.log).map((r) => ROLES[r.role].label);
    if (noLog.length === runs.length) {
      throw new UsageError(
        "no --run has log=…: the agents' spend would be zero; record the row by hand («журнал втрачено»)",
      );
    }
    if (noLog.length) opts.note = [opts.note, `журнал втрачено: ${noLog.join(", ")}`].filter(Boolean).join("; ");
    const seen = new Map();
    for (const log of new Set(runs.map((r) => r.log).filter(Boolean))) {
      collectUsage(readLog(log), { path: log, seen });
    }
    let parsed;
    if (opts["ci-runs"]) {
      try {
        parsed = JSON.parse(readFile(opts["ci-runs"]));
      } catch {
        throw new UsageError("the GitHub Actions runs are not JSON");
      }
    } else if (opts.branch) parsed = fetchRuns(io.gh, opts.branch);
    else throw new UsageError(`--ci-runs <file> or --branch <name> is required\n${USAGE}`);
    const ci = ciMinutes(parsed);
    if (CI_REQUIRED.has(opts.type) && Math.round(ci.minutes) === 0) {
      throw new UsageError(
        `CI = 0 for a «${opts.type}» PR (${ci.runs} runs): check --branch or fetch every page ` +
          "(gh api --paginate --slurp …); a code PR always has CI runs",
      );
    }
    if (ci.unfinished > 0) io.stderr(`warning: ${ci.unfinished} of ${ci.runs} runs are not completed yet`);
    const usage = addUp(seen);
    const byModel = addUpByModel(seen);
    io.stderr(
      `agents: ${usage.messages} model calls, cache read ${grouped(usage.cacheRead)}, cache creation ` +
        `${grouped(usage.cacheCreation)}, input ${grouped(usage.input)}, output ${grouped(usage.output)}; CI ${ci.runs} runs`,
    );
    io.stdout(
      formatRow({
        pr: opts.pr,
        type: opts.type,
        rounds: opts.rounds,
        runs,
        usage,
        ci: ci.minutes,
        note: [opts.note, modelNote(byModel)].filter(Boolean).join("; "),
      }),
    );
    for (const line of modelLines(byModel)) io.stdout(line);
    return 0;
  } catch (e) {
    if (!(e instanceof UsageError)) throw e;
    io.stderr(`error: ${e.message}`);
    return 1;
  }
}
