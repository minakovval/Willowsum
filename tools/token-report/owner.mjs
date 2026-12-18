// Створено: 2026-12-11
// Owner sessions (owner, 2026-12-11, docs/decisions/log/2026-12-11-owner-sessions-accounting.md): the sessions the owner
// starts outside the lead — local ones (Claude Code transcripts on the owner's computer) and cloud ones (a saved
// `get_session` result). One JSONL record `"kind":"owner-session"` per session and UTC day.
// PRIVACY (owner, 2026-12-11, «назви сесій та загальний сенс витрат зберігався б»; the repo and #180 are PUBLIC): besides
// numbers and the opaque session id a record keeps two short strings — `title` and `purpose` («сенс», built mechanically:
// git branches, #N, requirement IDs) — each passed through `redact` (no e-mails, URLs, keys, absolute paths; capped).
// Nothing else of a transcript (prompts, answers, paths, file contents) is ever stored or printed.
// Pure functions with injected I/O; README.md, «Сесії власника». Zero dependencies, Node 22.
import { activeMinutes, cleanExtra, sessionDirection } from "./extras.mjs";
import fs from "node:fs";
import path from "node:path";
import { collectUsage, fileLines, grouped, linesOf, oneDecimal, readSnapshot, UsageError } from "./lib.mjs";
import { costOf, modelFamily, RECORD_SCHEMA, recordKey, splitTokens, SPLIT_KEYS, UNKNOWN_MODEL, OWNER_CATEGORIES, REQUIREMENTS_CATEGORY } from "./records.mjs";
import { readSteps, splitByDay, splitSession } from "./steps.mjs";
import { cleanPrs, OWNER_ROLE, readOwnerSession, TOKEN_ROLES } from "./owner-agents.mjs";

export const ISSUE_PATH = "repos/minakovval/Willowsum/issues/180/comments";
export const COMMENT_TITLE = "Сесії власника";
/** The only GitHub login whose sessions the hook posts and whose #180 comments `owner-import` trusts (the repo is public). */
export const OWNER_LOGIN = "minakovval";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const OPAQUE_ID = /^[A-Za-z0-9_-]{1,64}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const NUM_FIELDS = ["input", "cacheWrite", "cacheRead", "output"];
/** Category of an owner session unless the owner says otherwise (owner, 2026-12-11, docs/decisions/log/2026-12-11-owner-sessions-scope-and-work-kind.md): «Вимоги»; old records without the field read as this. */
export const DEFAULT_CATEGORY = REQUIREMENTS_CATEGORY;
const ownerCategory = (w) => (OWNER_CATEGORIES.includes(w) ? w : DEFAULT_CATEGORY);

/** The transcripts of one local session: its own file and every `*.jsonl` under `<uuid>/` (subagents/…). */
export function sessionFiles(dir, id) {
  const out = [path.join(dir, `${id}.jsonl`)];
  const walk = (d) => {
    let entries;
    try {
      entries = fs.readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith(".jsonl")) out.push(p);
    }
  };
  walk(path.join(dir, id));
  return out;
}

/** The session ids (UUID file names) of the transcripts directly in `dir`; other names are ignored. */
export function localSessionIds(dir) {
  return fs
    .readdirSync(dir)
    .filter((n) => n.endsWith(".jsonl") && UUID.test(n.slice(0, -6)))
    .map((n) => n.slice(0, -6))
    .sort();
}

const TITLE_MAX = 80;
const PURPOSE_MAX = 120;
const SECRETS = [
  /\b(?:bearer|basic)\s+\S+/gi,
  /\b(?:password|passwd|secret|token|api[_-]?key|key)\s*[:=]\s*\S+/gi,
  /\b(?:password|passwd|pwd|passphrase)(?:\s+is)?\s+\S+/gi,
  /(?<!\p{L})(?:пароль|паролі|пароля|токен|ключ|секрет)(?!\p{L})\s*(?:[:=—-]\s*\S+|(?:це|is)?\s+(?=\S*[\d!#$%^&*])\S+)/giu,
  /\bsk-[\w-]{6,}/g,
  /\b[sr]k_(?:live|test)_\w{8,}/g,
  /\bgh[pousr]_\w{8,}/g,
  /\bgithub_pat_\w+/g,
  /\bocid1\.\S+/g,
  /\bxox[abprs]-\S+/g,
  /\bAKIA[0-9A-Z]{12,}/g,
  /\beyJ[\w-]{8,}\.\S+/g,
  /\b[A-Fa-f0-9]{20,}\b/g,
  /[A-Za-z0-9+/_=-]{30,}/g,
];

/**
 * A string that may be stored in the public repo or #180: e-mails, URLs, anything that looks like a key or token and
 * absolute paths (home directories first) are removed; control characters and `|` go; the rest is cut to `max`.
 */
export function redact(text, max) {
  let t = String(text ?? "");
  t = t.replace(/[^\s@<>()]+@[^\s@<>()]+\.[^\s@<>()]+/g, "");
  t = t.replace(/\b[a-z][a-z0-9+.-]*:\/\/\S*/gi, "");
  // bare URLs (a host name, then a path, a query or a fragment), IPv4 and IPv6 addresses
  t = t.replace(/\b(?:[a-z0-9-]+\.)+[a-z]{2,}(?::\d+)?[/?#]\S*/gi, "");
  t = t.replace(/\b(?:\d{1,3}\.){3}\d{1,3}(?::\d+)?\b/g, "");
  t = t.replace(/\b(?:[0-9a-f]{2}:){15}[0-9a-f]{2}\b/gi, ""); // key fingerprints (OCI API keys)
  t = t.replace(/\+\d[\d ()-]{8,}\d/g, ""); // phone numbers
  t = t.replace(/(?<![\w:])(?=[0-9a-f:]*[a-f][0-9a-f:]*(?![\w:]))(?:[0-9a-f]{0,4}:){2,7}[0-9a-f]{0,4}(?![\w:])/gi, "");
  for (const re of SECRETS) t = t.replace(re, "");
  t = t.replace(/(?:[A-Za-z]:\\|~\/|(?<![\w.)\]-])\/)[^\s]*/g, "");
  t = t.replace(/[\u0000-\u001f\u007f|`<>]/g, " ").replace(/\s+/g, " ").trim();
  return t.length > max ? `${t.slice(0, max - 1).trimEnd()}…` : t;
}

const textOfContent = (c) => (typeof c === "string" ? c : Array.isArray(c) ? c.filter((b) => b?.type === "text").map((b) => b.text).join(" ") : "");

/** «сенс»: git branches seen, PR/issue numbers and requirement IDs mentioned in the title and prompts — no model, no free text. */
export function purposeOf({ branches = [], texts = [] }) {
  const all = texts.join(" ");
  const uniq = (xs, n) => [...new Set(xs)].slice(0, n);
  const parts = [];
  const br = uniq(branches.filter((b) => b && b !== "HEAD"), 3).map((b) => redact(b, 40)).filter(Boolean);
  if (br.length) parts.push(`гілка ${br.join(", ")}`);
  const nums = uniq([...all.matchAll(/(?<![\w&])#(\d{1,6})\b/g)].map((m) => `#${m[1]}`), 5);
  if (nums.length) parts.push(nums.join(", "));
  const ids = uniq([...all.matchAll(/\b[A-Z]{2,5}-\d{1,3}[a-z]?\b/g)].map((m) => m[0]), 6);
  if (ids.length) parts.push(ids.join(", "));
  return redact(parts.join("; "), PURPOSE_MAX);
}

/** Title and «сенс» of a local session from its own transcript: the title entry if there is one, else null (shown as «—»: no first-prompt fallback, free text is not filterable and #180 is public). */
export function sessionMeta(text) {
  let named = null;
  const prompts = [];
  const branches = [];
  for (const line of linesOf(text)) {
    if (!line.trim().startsWith("{")) continue;
    let rec;
    try {
      rec = JSON.parse(line);
    } catch {
      continue;
    }
    if (typeof rec.gitBranch === "string") branches.push(rec.gitBranch);
    const t = rec.customTitle ?? rec.aiTitle ?? (rec.type === "summary" ? rec.summary : undefined);
    if (typeof t === "string" && t.trim()) named = t;
    if (rec.type === "user" && !rec.isMeta && !rec.isSidechain) {
      const p = textOfContent(rec.message?.content).trim();
      if (p && !p.startsWith("<")) {
        if (prompts.length < 20) prompts.push(p.slice(0, 2000));
      }
    }
  }
  const title = redact(named ?? "", TITLE_MAX) || null;
  return { title, purpose: purposeOf({ branches, texts: [named ?? "", ...prompts] }) };
}

/**
 * `headOf(branch)` → the number of the PR whose head branch it is, or undefined — the lookup `batch` uses for an agent's branch
 * (one listing of the latest PRs through `gh api`, read at the first branch asked for; without `gh` or when it fails: nothing is linked by branch).
 */
export function lazyHeads(gh) {
  let heads;
  return (branch) => {
    if (typeof gh !== "function") return undefined;
    if (!heads) {
      heads = new Map();
      try {
        const all = JSON.parse(gh(["api", "repos/{owner}/{repo}/pulls?state=all&sort=updated&direction=desc&per_page=100"]));
        for (const p of Array.isArray(all) ? all : []) if (p?.head?.ref && Number.isInteger(p.number) && !heads.has(p.head.ref)) heads.set(p.head.ref, p.number);
      } catch {
        // no gh or no login: the link by branch is left out
      }
    }
    return heads.get(branch);
  };
}

const round = (x, d) => Math.round(x * 10 ** d) / 10 ** d;

/** A split read from a record: only known categories with whole percents that add up to 100, biggest first; else null. */
function cleanSplit(s) {
  if (!s || typeof s !== "object" || Array.isArray(s)) return null;
  const entries = Object.entries(s);
  if (!entries.length || !entries.every(([k, v]) => SPLIT_KEYS.includes(k) && Number.isInteger(v) && v > 0 && v <= 100)) return null;
  if (entries.reduce((a, [, v]) => a + v, 0) !== 100) return null;
  return Object.fromEntries(entries.sort((a, b) => b[1] - a[1]));
}

/**
 * The record of an owner session. `split` ({ category: percent }, from the steps or by hand) and `manual` (set by hand:
 * a later automatic record does not replace it) are optional; `category` is the biggest part of the split.
 */
function record({ date, source, session, title = null, purpose = "", category, split, manual, tokens, usd, prs, activeMin }) {
  const sp = cleanSplit(split);
  const links = cleanPrs(prs);
  return { schema: RECORD_SCHEMA, kind: "owner-session", date, source, session, title: title ? redact(title, TITLE_MAX) || null : null, purpose: redact(purpose, PURPOSE_MAX), category: sp ? Object.keys(sp)[0] : ownerCategory(category), ...(sp ? { split: sp } : {}), ...(manual === true ? { manual: true } : {}), tokens, output: tokens.reduce((a, t) => a + t.output, 0), usd, ...(links ? { prs: links } : {}), ...cleanExtra("owner-session", { ...sessionDirection(sp), activeMin }) };
}

/**
 * Records of one local session, one per UTC day of its model calls (each message.id once; all the session's files
 * together). `date` limits it to that day; `prices` gives the USD (null when a model has no price).
 * Nothing is read from a file but numbers, model names and times.
 */
export function localSessionRecords(files, id, { date, prices, defects, headOf, readFile = (p) => fileLines(p), warn = () => {} }) {
  const seen = new Map();
  let meta = { title: null, purpose: "" };
  const texts = [];
  const roles = new Map(); // message.id → role letter of the subagent whose log it was read from
  for (const f of files) {
    let text;
    try {
      text = readFile(f);
    } catch {
      continue; // a missing subagents file: the session's own is checked below
    }
    texts.push(text);
    if (f === files[0]) meta = sessionMeta(text);
    try {
      const before = new Map(seen);
      collectUsage(text, { path: "transcript", seen, skipSidechain: false });
      for (const [k, v] of seen) if (before.get(k) !== v) roles.set(k, f);
    } catch {
      warn(`session ${id}: one transcript file skipped (no usage or not JSON lines)`);
    }
  }
  // the steps and the subagents of the session (owner, 2026-12-11): a subagent's cost goes to the step that started it, its tokens get its role, the PRs it touched are linked
  const read = readOwnerSession(files, { readFile, headOf, warn: () => {} });
  const splits = splitByDay(read.steps, { mode: "owner", prices, defects, attach: read.attach });
  const byDay = new Map();
  for (const [k, c] of seen) {
    if (!Number.isFinite(c.at)) continue;
    const day = new Date(c.at).toISOString().slice(0, 10);
    if (date && day !== date) continue;
    if (!byDay.has(day)) byDay.set(day, []);
    byDay.get(day).push({ ...c, role: read.roleOfFile.get(roles.get(k)) ?? OWNER_ROLE });
  }
  return [...byDay].sort((a, b) => a[0].localeCompare(b[0])).map(([day, calls]) => {
    // money is computed once, from the tokens of each model (the same sum as before the roles): the roles only regroup the rows
    const flat = splitTokens(calls.map((c) => ({ ...c, role: OWNER_ROLE }))).tokens.map(({ role, ...t }) => t);
    const costs = flat.map((t) => costOf(t, prices));
    const usd = costs.some((x) => x === null) ? null : round(costs.reduce((a, b) => a + b, 0), 2);
    // a session without subagent calls keeps the old shape (rows without `role` are the owner's)
    const tokens = calls.some((c) => c.role !== OWNER_ROLE) ? splitTokens(calls).tokens : flat;
    return record({ date: day, source: "local", session: id, ...meta, split: splits.get(day), tokens, usd, prs: read.prsByDay.get(day), activeMin: activeMinutes(texts, day) });
  });
}

/** The record of a saved `get_session` result of a cloud session: cache read, output and cost from its snapshot. */
export function cloudSessionRecord(json, file, date, { prices, defects } = {}) {
  const snap = readSnapshot(json, file);
  const s = json?.ccr ?? json;
  const id = [json?.session_id, json?.id, s?.session_id, s?.id].find((v) => typeof v === "string" && OPAQUE_ID.test(v));
  if (!id) throw new UsageError(`${file}: no session id (\`id\` or \`session_id\`, letters, digits, - and _ only)`);
  const tokens = [{ model: UNKNOWN_MODEL, input: 0, cacheWrite: 0, cacheRead: snap.cacheRead, output: snap.output }];
  const title = [s?.title, json?.title].find((v) => typeof v === "string" && v.trim()) ?? null;
  const meta = s?.external_metadata ?? {};
  const branch = [meta.branch, meta.git_branch, s?.branch].find((v) => typeof v === "string");
  // per-step usage and tool calls from the assistant events of the saved result, when it carries them (`events`); none → one category
  const events = [s?.events, json?.events].find(Array.isArray) ?? [];
  const steps = readSteps(events);
  const split = splitSession(steps, { mode: "owner", prices, defects });
  const prs = steps.flatMap((x) => x.pulls);
  return record({ date, source: "cloud", session: id, title, purpose: purposeOf({ branches: branch ? [branch] : [], texts: [title ?? ""] }), split, tokens, usd: round(snap.usd, 2), prs });
}

/** A strict check of a record read from a comment or a queue: only the known fields and numbers survive. Null for anything else. */
export function cleanRecord(r) {
  if (!r || r.schema !== RECORD_SCHEMA || r.kind !== "owner-session") return null;
  if (!DATE.test(r.date ?? "") || !["local", "cloud"].includes(r.source) || !OPAQUE_ID.test(r.session ?? "")) return null;
  if (!Array.isArray(r.tokens)) return null;
  const tokens = [];
  for (const t of r.tokens) {
    if (typeof t?.model !== "string" || !/^[a-z0-9._<>-]{1,40}$/i.test(t.model)) return null;
    if (!NUM_FIELDS.every((f) => Number.isFinite(t[f]) && t[f] >= 0)) return null;
    tokens.push({ ...(TOKEN_ROLES.includes(t.role) ? { role: t.role } : {}), model: modelFamily(t.model), ...Object.fromEntries(NUM_FIELDS.map((f) => [f, t[f]])) });
  }
  if (r.usd !== null && !(Number.isFinite(r.usd) && r.usd >= 0)) return null;
  return record({ date: r.date, source: r.source, session: r.session, title: typeof r.title === "string" ? r.title : null, purpose: typeof r.purpose === "string" ? r.purpose : "", category: r.category, split: r.split, manual: r.manual, tokens, usd: r.usd, prs: r.prs, activeMin: r.activeMin });
}

const sumOf = (records, f) => records.reduce((a, r) => a + r.tokens.reduce((b, t) => b + t[f], 0), 0);

/** The line for the #180 body: «Сесії власника 2026-12-10: 3 сесії (local 2, cloud 1), cache read 4,1 млн, output 12 000, ≈ USD 3,20». */
export function summaryLine(records, label) {
  const n = (src) => records.filter((r) => r.source === src).length;
  const usd = records.every((r) => r.usd !== null) ? `≈ USD ${records.reduce((a, r) => a + r.usd, 0).toFixed(2).replace(".", ",")}` : "≈ USD —";
  return `${COMMENT_TITLE} ${label}: ${records.length} (local ${n("local")}, cloud ${n("cloud")}), cache read ${oneDecimal(sumOf(records, "cacheRead") / 1e6)} млн, output ${grouped(sumOf(records, "output"))}, ${usd}`;
}

/** The text of the comment on #180: the line and the records, one JSON per line in a code block. */
export function commentText(records, label) {
  return `${summaryLine(records, label)}\n\n\`\`\`jsonl\n${records.map((r) => JSON.stringify(r)).join("\n")}\n\`\`\`\n`;
}

/**
 * The bodies of the #180 comments written by `author` (the repo owner), from the JSON of
 * `gh api repos/{owner}/{repo}/issues/180/comments --paginate --slurp` (an array of pages, or one page). Anyone can
 * comment on a public issue: every other comment is ignored. Throws on anything that is not that JSON.
 */
export function ownerCommentBodies(json, author = OWNER_LOGIN) {
  const pages = JSON.parse(json);
  if (!Array.isArray(pages)) throw new Error("not a JSON array of comments");
  return pages
    .flat()
    .filter((c) => c?.user?.login === author && c?.author_association === "OWNER" && typeof c.body === "string")
    .map((c) => c.body);
}

/** Records found in comment texts (oldest first): every line that is a JSON `owner-session` record that passes `cleanRecord`; a later record of the same session and day replaces the earlier one. */
export function recordsInText(text) {
  const out = [];
  for (const line of text.split("\n")) {
    const l = line.trim();
    if (!l.startsWith("{")) continue;
    try {
      const r = cleanRecord(JSON.parse(l));
      if (!r) continue;
      // one session ending twice on one UTC day: the later record carries the latest totals and replaces the earlier one (#1495)
      const at = out.findIndex((o) => recordKey(o) === recordKey(r));
      if (at >= 0) out[at] = r;
      else out.push(r);
    } catch {
      // not a record line
    }
  }
  return out;
}

/**
 * Posts the comment through `gh` (io.gh(args) → text, throws on failure). Returns true when posted; false when `gh` is
 * missing, not logged in or refused — the caller prints the text to paste or queues it.
 */
export function postComment(gh, text) {
  try {
    gh(["api", "-X", "POST", ISSUE_PATH, "-f", `body=${text}`]);
    return true;
  } catch {
    return false;
  }
}

export const TABLE_HEADER = "| Дата | Джерело | Сесія | Назва | Сенс | Input | Cache read | Output | ≈ USD | Категорія |";
const OLD_HEADER = "| Дата | Джерело | Сесія | Назва | Сенс | Input | Cache read | Output | ≈ USD |";
const TABLE_RULE = "| --- | --- | --- | --- | --- | ---: | ---: | ---: | ---: | --- |";
const SOURCE_NAME = { local: "локальна", cloud: "хмарна" };
const usdCell = (rs) => (rs.every((r) => r.usd !== null) ? rs.reduce((a, r) => a + r.usd, 0).toFixed(2).replace(".", ",") : "—");
const sums = (rs) => `${grouped(sumOf(rs, "input") + sumOf(rs, "cacheWrite"))} | ${grouped(sumOf(rs, "cacheRead"))} | ${grouped(sumOf(rs, "output"))} | ${usdCell(rs)}`;
// title and «сенс» as code spans: no Markdown, HTML, links or @mentions render in the public body (redact removes backticks)
const cell = (s) => (s ? `\`${s}\`` : "—");
const MANUAL_MARK = " (вручну)";
/** «Вимоги 60 %, Розробка 30 %, Процеси 10 %» (biggest first); a hand-set one ends with «(вручну)». A record without a split shows its category (a hand-set default too, so it is told from an automatic one). */
export function categoryCell(r) {
  const split = cleanSplit(r.split);
  if (split) return `${Object.entries(split).map(([k, v]) => `${k} ${v} %`).join(", ")}${r.manual ? MANUAL_MARK : ""}`;
  const c = ownerCategory(r.category);
  return `${c}${r.manual && c === DEFAULT_CATEGORY ? MANUAL_MARK : ""}`;
}

/** The text of a «Категорія» cell → { category, split?, manual }: the reverse of `categoryCell`; an old cell is one plain category. */
export function parseCategoryCell(text) {
  let t = String(text ?? "").trim();
  if (t.length > 200) return { category: DEFAULT_CATEGORY }; // no cell of ours is this long
  const manual = t.endsWith(MANUAL_MARK.trim());
  if (manual) t = t.slice(0, -MANUAL_MARK.trim().length).trim();
  if (!t.includes("%")) return { category: ownerCategory(t), ...(manual ? { manual: true } : {}) };
  // linear parse of «<category> <n> %, …» (no backtracking regex over a cell of the public body)
  // (a direction's name can hold «,»: the cut is at «%,»)
  const pairs = t.split(/%,\s*/).map((p) => p.trim()).map((p, i, all) => (i < all.length - 1 ? p : p.endsWith("%") ? p.slice(0, -1).trimEnd() : "")).map((p) => [p.slice(0, p.lastIndexOf(" ")).trim(), p.slice(p.lastIndexOf(" ") + 1)]);
  const split = pairs.every(([k, v]) => k && /^\d{1,3}$/.test(v)) ? cleanSplit(Object.fromEntries(pairs.map(([k, v]) => [k, Number(v)]))) : null;
  return split ? { category: Object.keys(split)[0], split, ...(manual ? { manual: true } : {}) } : { category: DEFAULT_CATEGORY };
}

const rowOf = (r) => `| ${r.date} | ${SOURCE_NAME[r.source]} | ${r.session} | ${cell(r.title)} | ${cell(r.purpose)} | ${sums([r])} | ${categoryCell(r)} |`;
const totalOf = (date, rs) => `| ${date} | разом | ${rs.length} сес. | | | ${sums(rs)} | — |`;
const rowPrefix = (r) => `| ${r.date} | ${SOURCE_NAME[r.source]} | ${r.session} |`;
const numCell = (c) => Number(String(c).replace(/[^\d,]/g, "").replace(",", ".")) || 0;

/** The numbers of a session row of the body table → { date, input, cacheRead, output, usd } (usd null for «—»). */
function parseRow(line) {
  const c = line.split("|").slice(1, -1).map((x) => x.trim());
  return { date: c[0], input: numCell(c[5]), cacheRead: numCell(c[6]), output: numCell(c[7]), usd: /\d/.test(c[8] ?? "") ? numCell(c[8]) : null };
}
const isTotal = (l) => l.split("|")[2]?.trim() === "разом";
const totalLine = (date, rows) => {
  const n = (f) => grouped(rows.reduce((a, r) => a + r[f], 0));
  const usd = rows.every((r) => r.usd !== null) ? rows.reduce((a, r) => a + r.usd, 0).toFixed(2).replace(".", ",") : "—";
  return `| ${date} | разом | ${rows.length} сес. | | | ${n("input")} | ${n("cacheRead")} | ${n("output")} | ${usd} | — |`;
};

/**
 * The «Сесії власника» table of the #180 body (created at the end when missing): one row per session, then one total
 * row per day of the sessions added now. A session (date + id) already in the table is skipped when its row is the same;
 * when the session ended again the same UTC day (or its category changed) its row is replaced in place and that
 * day's total row is rebuilt from the day's rows (#1495) — never a second row of the session. A table with the old
 * header (without «Категорія») gets the column, «Вимоги» in every session row. → { body, added, updated }.
 */
export function addToBodyTable(body, records, explicit = new Set()) {
  let lines = body.split("\n");
  let head = lines.findIndex((l) => l.trim() === TABLE_HEADER || l.trim() === OLD_HEADER);
  let end = head + 2;
  while (head >= 0 && end < lines.length && lines[end].trim().startsWith("|")) end++;
  let upgraded = false;
  if (head >= 0 && lines[head].trim() === OLD_HEADER) {
    upgraded = true;
    lines[head] = TABLE_HEADER;
    lines[head + 1] = TABLE_RULE;
    for (let i = head + 2; i < end; i++) lines[i] = `${lines[i].trimEnd()} ${isTotal(lines[i]) ? "—" : DEFAULT_CATEGORY} |`;
  }
  const have = head < 0 ? [] : lines.slice(head + 2, end);
  const fresh = [];
  const changed = [];
  for (const r0 of records) {
    const old = have.find((l) => !isTotal(l) && l.startsWith(rowPrefix(r0)));
    // a category set by hand stays: the row's category wins over the default of a later record (unless named now)
    const r = old ? keepCategory(r0, parseCategoryCell(old.split("|").at(-2)), explicit.has(r0.session)) : r0;
    if (!old) fresh.push(r);
    else if (old.trim() !== rowOf(r)) changed.push(r);
  }
  if (!fresh.length && !changed.length) return { body: upgraded ? lines.join("\n") : body, added: 0, updated: 0 };
  const touched = new Set(changed.map((r) => r.date));
  const block = head < 0 ? [] : lines.slice(head + 2, end);
  for (const r of changed) block[block.findIndex((l) => !isTotal(l) && l.startsWith(rowPrefix(r)))] = rowOf(r);
  // new sessions: rows, then one total row of those added now; a day with a replaced row gets its total rebuilt instead
  for (const d of [...new Set(fresh.map((r) => r.date))].sort()) {
    const rs = fresh.filter((r) => r.date === d);
    block.push(...rs.map(rowOf));
    if (!touched.has(d)) block.push(totalOf(d, rs));
  }
  for (const d of touched) {
    const dayRows = block.filter((l) => !isTotal(l) && l.split("|")[1]?.trim() === d);
    const rest = block.filter((l) => !(isTotal(l) && l.split("|")[1]?.trim() === d));
    rest.splice(rest.lastIndexOf(dayRows.at(-1)) + 1, 0, totalLine(d, dayRows.map(parseRow)));
    block.splice(0, block.length, ...rest);
  }
  if (head < 0) return { body: `${body.replace(/\n*$/, "")}\n\n### ${COMMENT_TITLE}\n\n${TABLE_HEADER}\n${TABLE_RULE}\n${block.join("\n")}\n`, added: fresh.length, updated: 0 };
  lines.splice(head + 2, end - head - 2, ...block);
  return { body: lines.join("\n"), added: fresh.length, updated: changed.length };
}

/** The numbers of a record as one string: two records of one session and day with the same signature carry the same totals. */
export const signature = (r) => {
  // by model, roles added up: the same session read with and without the role breakdown has the same totals
  const by = new Map();
  for (const t of r.tokens) {
    const m = modelFamily(t.model);
    by.set(m, NUM_FIELDS.map((f, i) => (by.get(m)?.[i] ?? 0) + t[f]));
  }
  return [...by].map(([m, xs]) => [m, ...xs].join(":")).sort().join("|");
};

/** Same totals (tokens and USD): an automatic re-read that changes only the split does not rewrite a committed journal line (#1502). */
export const sameTotals = (a, b) => signature(a) === signature(b) && a.usd === b.usd;

/**
 * `--category <session-id>=<category>[,…]` → { id: category | { split } }. The value is one category of OWNER_CATEGORIES,
 * or a split `Вимоги:60+Розробка:30+Процеси:10` (whole percents adding up to 100, categories of the step split or the
 * old ones; owner decision 2026-12-11). Throws UsageError.
 */
export function parseCategoryOverrides(text) {
  const out = {};
  // a direction's name can hold «,» and «:» (АН-1): the list is cut at a comma that is followed by `<id>=`, a part of a split at its last «:»
  for (const p of String(text ?? "").split(/,(?=[A-Za-z0-9_-]{1,64}=)/).filter(Boolean)) {
    const at = p.indexOf("=");
    const id = p.slice(0, at).trim();
    const kind = p.slice(at + 1).trim();
    if (at < 0 || !OPAQUE_ID.test(id)) throw new UsageError(`--category ${p}: need <session-id>=<category> (id: letters, digits, - and _)`);
    if (kind.includes(":")) {
      const parts = kind.split("+").map((x) => [x.slice(0, x.lastIndexOf(":")), x.slice(x.lastIndexOf(":") + 1)]);
      const split = Object.fromEntries(parts.map(([k, v]) => [k.trim(), Number(v.trim())]));
      if (parts.length !== Object.keys(split).length || !cleanSplit(split)) throw new UsageError(`--category ${id}=${kind}: a split is <category>:<percent>+… of ${SPLIT_KEYS.join(", ")}, whole percents adding up to 100`);
      out[id] = { split: cleanSplit(split) };
      continue;
    }
    if (!OWNER_CATEGORIES.includes(kind)) throw new UsageError(`--category ${id}=${kind}: must be one of ${OWNER_CATEGORIES.join(", ")}, or a split <category>:<percent>+…`);
    out[id] = kind;
  }
  return out;
}

/** The numbers of the PRs of a journal with «Вид роботи: дефект»: the offline tie of a session to a defect (issues with the label `bug` need the network and are not used). */
export const defectPrs = (records) => new Set(records.filter((r) => r.kind === "pr" && r.work === "дефект").map((r) => r.pr));

/** Sets the category (or the split) of the records whose session is in `overrides`; a hand-set value (`manual`) is not replaced by a later automatic record. */
export const withCategory = (records, overrides) =>
  records.map((r) => {
    if (!Object.hasOwn(overrides, r.session)) return r;
    const o = overrides[r.session];
    const { split, ...rest } = r;
    return typeof o === "string" ? { ...rest, category: o, manual: true } : { ...rest, category: Object.keys(o.split)[0], split: o.split, manual: true };
  });

/** A record that was set by hand: marked `manual`, or an old one (no split) with a category other than the default. */
const handSet = (e) => Boolean(e) && (e.manual === true || (!e.split && ownerCategory(e.category) !== DEFAULT_CATEGORY));

/**
 * A record read again for a session already in the journal: it keeps what was set by hand (category or split) unless the
 * owner named one now (`explicit`), so a later hook run does not reset it; the totals are the new ones. Returns the record to store.
 */
export function keepCategory(incoming, existing, explicit = false) {
  if (!existing || explicit || incoming.manual === true || !handSet(existing)) return incoming;
  const { split, manual, ...rest } = incoming;
  return { ...rest, category: ownerCategory(existing.category), ...(cleanSplit(existing.split) ? { split: cleanSplit(existing.split) } : {}), ...(existing.manual === true ? { manual: true } : {}) };
}

/** Same session and day, same totals, same strings: nothing to store. */
export const sameRecord = (a, b) => JSON.stringify(cleanRecord(a)) === JSON.stringify(cleanRecord(b));

const WILLOWSUM_REPO = /(?:^|[/:@\s])minakovval\/willowsum(?:\.git)?(?:$|[/\s?#])/i;
const REPO_KEYS = new Set(["repo", "repository", "repo_full_name", "repo_name", "git_repo", "git_repository", "github_repo", "source_repo", "repo_url", "repository_url"]);
const GROUP_KEYS = new Set(["project", "project_name", "group", "group_name", "workspace", "folder"]);

/**
 * Owner decision 2026-12-11 (docs/decisions/log/2026-12-11-owner-sessions-scope-and-work-kind.md): only Willowsum sessions
 * count. Looks at a saved `get_session` JSON: the title contains «willowsum» (any case), a source repo is
 * minakovval/Willowsum, or a project/group name contains «willowsum». → true (match), false (a title, repo or
 * project is visible and none matches), null (nothing to judge by: the lead's own filter already applied).
 */
export function cloudInScope(json) {
  const s = json?.ccr ?? json;
  const strings = { title: [], repo: [], group: [] };
  // the real `get_session` shape: sources[].git_repository.url and outcomes[].git_repository.git_info.repo (depth 6–7);
  // the saved events are not searched (their text is not the session's metadata)
  const walk = (v, depth, parent = "") => {
    if (!v || typeof v !== "object" || depth > 8) return;
    for (const [k, x] of Object.entries(v)) {
      const key = k.toLowerCase();
      if (key === "events") continue;
      if (typeof x === "string") {
        if (REPO_KEYS.has(key) || (key === "url" && parent === "git_repository")) strings.repo.push(x);
        else if (GROUP_KEYS.has(key)) strings.group.push(x);
        // only the session's own title (the one that is published), not a title nested in its events or outputs
        else if (key === "title" && depth === 0) strings.title.push(x);
      } else if (x && typeof x === "object") walk(x, depth + 1, Array.isArray(v) ? parent : key);
    }
  };
  walk(json, 0);
  if (s !== json) walk(s, 0);
  const seen = [...strings.title, ...strings.repo, ...strings.group].filter((x) => x.trim());
  if (!seen.length) return null;
  return strings.title.some((t) => /willowsum/i.test(t)) || strings.repo.some((x) => WILLOWSUM_REPO.test(x)) || strings.group.some((g) => /willowsum/i.test(g));
}

/** The session rows of the `Сесії власника` table of a #180 body for one UTC day → { count, cacheRead, output, usd } (null when no row). */
export function ownerTotalsFromBody(body, day) {
  const lines = body.split("\n");
  const head = lines.findIndex((l) => l.trim() === TABLE_HEADER || l.trim() === OLD_HEADER);
  if (head < 0) return null;
  const rows = [];
  for (let i = head + 2; i < lines.length && lines[i].trim().startsWith("|"); i++) if (!isTotal(lines[i]) && lines[i].split("|")[1]?.trim() === day) rows.push(parseRow(lines[i]));
  if (!rows.length) return null;
  return { count: rows.length, cacheRead: rows.reduce((a, r) => a + r.cacheRead, 0), output: rows.reduce((a, r) => a + r.output, 0), usd: rows.every((r) => r.usd !== null) ? rows.reduce((a, r) => a + r.usd, 0) : null };
}

/** Sum of several days' totals (`null` entries skipped) → one totals object or null. */
export function mergeOwnerTotals(list) {
  const xs = list.filter(Boolean);
  if (!xs.length) return null;
  return { count: xs.reduce((a, x) => a + x.count, 0), cacheRead: xs.reduce((a, x) => a + x.cacheRead, 0), output: xs.reduce((a, x) => a + x.output, 0), usd: xs.every((x) => x.usd !== null) ? xs.reduce((a, x) => a + x.usd, 0) : null };
}

/** Totals of owner-session records for one UTC day, the same shape as `ownerTotalsFromBody`. */
export function ownerTotals(records, day) {
  const rs = records.filter((r) => r.kind === "owner-session" && r.date === day);
  if (!rs.length) return null;
  return { count: rs.length, cacheRead: sumOf(rs, "cacheRead"), output: sumOf(rs, "output"), usd: rs.every((r) => r.usd !== null) ? rs.reduce((a, r) => a + r.usd, 0) : null };
}

/**
 * The day total (#1496): «Сесії» (the lead + his agents, snapshot difference) plus «Сесії власника». Three parts in one
 * line: `Разом за добу <day>: ведучий + агенти …; Сесії власника …; разом …`. `owner` null → «Сесії власника: немає».
 */
export function dayTotalLine(day, sessions, owner) {
  const mln = (n) => `${oneDecimal(n / 1e6)} млн`;
  const usd = (n) => (n === null ? "—" : n.toFixed(2).replace(".", ","));
  const part = (cacheRead, output, u) => `cache read ${mln(cacheRead)}, output ${grouped(output)}, ≈ USD ${usd(u)}`;
  const o = owner ?? { count: 0, cacheRead: 0, output: 0, usd: 0 };
  const total = part(sessions.cacheRead + o.cacheRead, sessions.output + o.output, o.usd === null ? null : sessions.usd + o.usd);
  return `Разом за добу ${day}: ведучий + агенти ${part(sessions.cacheRead, sessions.output, sessions.usd)}; ${COMMENT_TITLE} ${owner ? `${o.count} сес., ${part(o.cacheRead, o.output, o.usd)}` : "немає"}; разом ${total}`;
}

// Owner decision 2026-12-12 (docs/decisions/log/2026-12-12-owner-sessions-automation.md): a day with no `owner-session`
// record is a gap the lead or the daily scheduled task must close. Accounting began on 2026-12-11.
export const OWNER_ACCOUNTING_START = "2026-12-11";
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const addDay = (d) => new Date(Date.parse(`${d}T00:00:00Z`) + 86400000).toISOString().slice(0, 10);

/** UTC days `from`..`to` (inclusive, both YYYY-MM-DD) with no `owner-session` record in `records`. */
export function ownerGaps(records, { from = OWNER_ACCOUNTING_START, to }) {
  if (!DAY.test(from) || !DAY.test(to ?? "")) throw new UsageError("owner-gaps: --from and --to must be YYYY-MM-DD");
  const have = new Set(records.filter((r) => r.kind === "owner-session").map((r) => r.date));
  const gaps = [];
  for (let d = from; d <= to; d = addDay(d)) if (!have.has(d)) gaps.push(d);
  return gaps;
}

/** The day before `at` (ISO time or date) in UTC: the last day that is complete. */
export const dayBefore = (at) => new Date(Date.parse(`${at.slice(0, 10)}T00:00:00Z`) - 86400000).toISOString().slice(0, 10);

/**
 * A cloud snapshot is cumulative for the session's whole life, so a session that spans several days would be counted in
 * full on each day (the key is date + id). With the journal's earlier records of the same cloud session, the record of
 * `date` keeps only the growth since them: totals minus the sum of those records (never below 0).
 * → { record, drop } — `drop` when nothing grew since the last record.
 */
export function cloudGrowth(r, journal) {
  const prior = journal.filter((x) => x.kind === "owner-session" && x.source === "cloud" && x.session === r.session && x.date < r.date);
  if (!prior.length || r.tokens.length !== 1) return { record: r, drop: false };
  const sum = (f) => prior.reduce((a, x) => a + x.tokens.reduce((b, t) => b + t[f], 0), 0);
  const t = r.tokens[0];
  const cacheRead = Math.max(0, t.cacheRead - sum("cacheRead"));
  const output = Math.max(0, t.output - sum("output"));
  const usd = r.usd === null || prior.some((x) => x.usd === null) ? r.usd : Math.max(0, Math.round((r.usd - prior.reduce((a, x) => a + x.usd, 0)) * 100) / 100);
  if (cacheRead === 0 && output === 0 && !usd) return { record: r, drop: true };
  return { record: { ...r, tokens: [{ ...t, cacheRead, output }], output, usd }, drop: false };
}
