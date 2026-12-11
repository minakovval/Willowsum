// Створено: 2026-12-11
// Owner sessions (owner, 2026-12-11, docs/decisions/log/2026-12-11-owner-sessions-accounting.md): the sessions the owner
// starts outside the lead — local ones (Claude Code transcripts on the owner's computer) and cloud ones (a saved
// `get_session` result). One JSONL record `"kind":"owner-session"` per session and UTC day.
// PRIVACY (owner, 2026-12-11, «назви сесій та загальний сенс витрат зберігався б»; the repo and #180 are PUBLIC): besides
// numbers and the opaque session id a record keeps two short strings — `title` and `purpose` («сенс», built mechanically:
// git branches, #N, requirement IDs) — each passed through `redact` (no e-mails, URLs, keys, absolute paths; capped).
// Nothing else of a transcript (prompts, answers, paths, file contents) is ever stored or printed.
// Pure functions with injected I/O; README.md, «Сесії власника». Zero dependencies, Node 22.
import fs from "node:fs";
import path from "node:path";
import { collectUsage, grouped, oneDecimal, readSnapshot, UsageError } from "./lib.mjs";
import { costOf, modelFamily, RECORD_SCHEMA, recordKey, splitTokens, UNKNOWN_MODEL } from "./records.mjs";

export const ISSUE_PATH = "repos/minakovval/Willowsum/issues/180/comments";
export const COMMENT_TITLE = "Сесії власника";
/** The only GitHub login whose sessions the hook posts and whose #180 comments `owner-import` trusts (the repo is public). */
export const OWNER_LOGIN = "minakovval";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const OPAQUE_ID = /^[A-Za-z0-9_-]{1,64}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const NUM_FIELDS = ["input", "cacheWrite", "cacheRead", "output"];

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
  for (const line of text.split("\n")) {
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

const round = (x, d) => Math.round(x * 10 ** d) / 10 ** d;

function record({ date, source, session, title = null, purpose = "", tokens, usd }) {
  return { schema: RECORD_SCHEMA, kind: "owner-session", date, source, session, title: title ? redact(title, TITLE_MAX) || null : null, purpose: redact(purpose, PURPOSE_MAX), tokens, output: tokens.reduce((a, t) => a + t.output, 0), usd };
}

/**
 * Records of one local session, one per UTC day of its model calls (each message.id once; all the session's files
 * together). `date` limits it to that day; `prices` gives the USD (null when a model has no price).
 * Nothing is read from a file but numbers, model names and times.
 */
export function localSessionRecords(files, id, { date, prices, readFile = (p) => fs.readFileSync(p, "utf8"), warn = () => {} }) {
  const seen = new Map();
  let meta = { title: null, purpose: "" };
  for (const f of files) {
    let text;
    try {
      text = readFile(f);
    } catch {
      continue; // a missing subagents file: the session's own is checked below
    }
    if (f === files[0]) meta = sessionMeta(text);
    try {
      collectUsage(text, { path: "transcript", seen, skipSidechain: false });
    } catch {
      warn(`session ${id}: one transcript file skipped (no usage or not JSON lines)`);
    }
  }
  const byDay = new Map();
  for (const c of seen.values()) {
    if (!Number.isFinite(c.at)) continue;
    const day = new Date(c.at).toISOString().slice(0, 10);
    if (date && day !== date) continue;
    if (!byDay.has(day)) byDay.set(day, []);
    byDay.get(day).push({ ...c, role: "O" });
  }
  return [...byDay].sort((a, b) => a[0].localeCompare(b[0])).map(([day, calls]) => {
    const tokens = splitTokens(calls).tokens.map(({ role, ...t }) => t);
    const costs = tokens.map((t) => costOf(t, prices));
    const usd = costs.some((x) => x === null) ? null : round(costs.reduce((a, b) => a + b, 0), 2);
    return record({ date: day, source: "local", session: id, ...meta, tokens, usd });
  });
}

/** The record of a saved `get_session` result of a cloud session: cache read, output and cost from its snapshot. */
export function cloudSessionRecord(json, file, date) {
  const snap = readSnapshot(json, file);
  const s = json?.ccr ?? json;
  const id = [json?.session_id, json?.id, s?.session_id, s?.id].find((v) => typeof v === "string" && OPAQUE_ID.test(v));
  if (!id) throw new UsageError(`${file}: no session id (\`id\` or \`session_id\`, letters, digits, - and _ only)`);
  const tokens = [{ model: UNKNOWN_MODEL, input: 0, cacheWrite: 0, cacheRead: snap.cacheRead, output: snap.output }];
  const title = [s?.title, json?.title].find((v) => typeof v === "string" && v.trim()) ?? null;
  const meta = s?.external_metadata ?? {};
  const branch = [meta.branch, meta.git_branch, s?.branch].find((v) => typeof v === "string");
  return record({ date, source: "cloud", session: id, title, purpose: purposeOf({ branches: branch ? [branch] : [], texts: [title ?? ""] }), tokens, usd: round(snap.usd, 2) });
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
    tokens.push({ model: modelFamily(t.model), ...Object.fromEntries(NUM_FIELDS.map((f) => [f, t[f]])) });
  }
  if (r.usd !== null && !(Number.isFinite(r.usd) && r.usd >= 0)) return null;
  return record({ date: r.date, source: r.source, session: r.session, title: typeof r.title === "string" ? r.title : null, purpose: typeof r.purpose === "string" ? r.purpose : "", tokens, usd: r.usd });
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

/** Records found in comment texts: every line that is a JSON `owner-session` record that passes `cleanRecord`. */
export function recordsInText(text) {
  const out = [];
  for (const line of text.split("\n")) {
    const l = line.trim();
    if (!l.startsWith("{")) continue;
    try {
      const r = cleanRecord(JSON.parse(l));
      if (r && !out.some((o) => recordKey(o) === recordKey(r))) out.push(r);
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

export const TABLE_HEADER = "| Дата | Джерело | Сесія | Назва | Сенс | Input | Cache read | Output | ≈ USD |";
const TABLE_RULE = "| --- | --- | --- | --- | --- | ---: | ---: | ---: | ---: |";
const SOURCE_NAME = { local: "локальна", cloud: "хмарна" };
const usdCell = (rs) => (rs.every((r) => r.usd !== null) ? rs.reduce((a, r) => a + r.usd, 0).toFixed(2).replace(".", ",") : "—");
const sums = (rs) => `${grouped(sumOf(rs, "input") + sumOf(rs, "cacheWrite"))} | ${grouped(sumOf(rs, "cacheRead"))} | ${grouped(sumOf(rs, "output"))} | ${usdCell(rs)}`;
// title and «сенс» as code spans: no Markdown, HTML, links or @mentions render in the public body (redact removes backticks)
const cell = (s) => (s ? `\`${s}\`` : "—");
const rowOf = (r) => `| ${r.date} | ${SOURCE_NAME[r.source]} | ${r.session} | ${cell(r.title)} | ${cell(r.purpose)} | ${sums([r])} |`;
const totalOf = (date, rs) => `| ${date} | разом | ${rs.length} сес. | | | ${sums(rs)} |`;

/**
 * The «Сесії власника» table of the #180 body (created at the end when missing): one row per session, then one total
 * row per day of the sessions added now. A row is added, never rewritten: a session (date + id) already in the table is
 * skipped. → { body, added } (added = session rows).
 */
export function addToBodyTable(body, records) {
  const lines = body.split("\n");
  const head = lines.findIndex((l) => l.trim() === TABLE_HEADER);
  let end = head + 2;
  while (head >= 0 && end < lines.length && lines[end].trim().startsWith("|")) end++;
  const have = head < 0 ? [] : lines.slice(head + 2, end);
  const fresh = records.filter((r) => !have.some((l) => l.startsWith(`| ${r.date} | ${SOURCE_NAME[r.source]} | ${r.session} |`)));
  const days = [...new Set(fresh.map((r) => r.date))].sort();
  const rows = days.flatMap((d) => {
    const rs = fresh.filter((r) => r.date === d);
    return [...rs.map(rowOf), totalOf(d, rs)];
  });
  if (!fresh.length) return { body, added: 0 };
  if (head < 0) return { body: `${body.replace(/\n*$/, "")}\n\n### ${COMMENT_TITLE}\n\n${TABLE_HEADER}\n${TABLE_RULE}\n${rows.join("\n")}\n`, added: fresh.length };
  lines.splice(end, 0, ...rows);
  return { body: lines.join("\n"), added: fresh.length };
}
