// Створено: 2026-12-18
// PRC-02, A11 (АН-13, Q-076): archive of agent transcripts of a merged PR in a LOCAL clone of the private archive
// repository. No network, never pushes (the lead does: README.md). Pure functions over an injected `fs`-free core
// plus thin file helpers. Limits come from the config, never from literals here.
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { scrubTranscript } from "./scrub.mjs";

const DAY = /^\d{4}-\d{2}-\d{2}$/;
export const isDay = (v) => typeof v === "string" && DAY.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`));
const DAY_MS = 86_400_000;

/** Validate the config: archiveDir (path of the clone), maxPartBytes and retentionDays (positive integers). */
export function checkConfig(c) {
  const errs = [];
  if (!c || typeof c !== "object") return ["config: not an object"];
  if (typeof c.archiveDir !== "string" || !c.archiveDir) errs.push("config.archiveDir: path of the local clone of the private archive");
  for (const k of ["maxPartBytes", "retentionDays"]) if (!Number.isInteger(c[k]) || c[k] <= 0) errs.push(`config.${k}: positive integer`);
  return errs;
}

/** Sum token usage of a transcript (message.usage), once per message id. Numbers only. */
export function usageOf(text) {
  const t = { input: 0, cacheWrite: 0, cacheRead: 0, output: 0 };
  const seen = new Set();
  for (const row of text.split("\n")) {
    if (!row.trim()) continue;
    let o;
    try {
      o = JSON.parse(row);
    } catch {
      return null;
    }
    const u = o?.message?.usage;
    if (!u) continue;
    const id = o.message.id ?? o.requestId;
    if (id) {
      if (seen.has(id)) continue;
      seen.add(id);
    }
    t.input += u.input_tokens ?? 0;
    t.cacheWrite += u.cache_creation_input_tokens ?? 0;
    t.cacheRead += u.cache_read_input_tokens ?? 0;
    t.output += u.output_tokens ?? 0;
  }
  return t;
}

/**
 * Split scrubbed lines into gzip parts each at most `max` bytes COMPRESSED: greedy chunks by raw size, then a chunk
 * whose gzip is too big is halved. One line that alone does not fit is an error (returned, not thrown).
 */
export function splitParts(lines, max) {
  const parts = [];
  const gz = (ls) => zlib.gzipSync(Buffer.from(`${ls.join("\n")}\n`), { level: 9 });
  const add = (ls) => {
    const buf = gz(ls);
    if (buf.length <= max) return parts.push({ buf, lines: ls.length }), true;
    if (ls.length === 1) return false;
    const mid = Math.ceil(ls.length / 2);
    return add(ls.slice(0, mid)) && add(ls.slice(mid));
  };
  let chunk = [];
  let size = 0;
  const flush = () => {
    if (!chunk.length) return true;
    const ok = add(chunk);
    chunk = [];
    size = 0;
    return ok;
  };
  for (const l of lines) {
    const n = Buffer.byteLength(l) + 1;
    if (chunk.length && size + n > max) if (!flush()) return { ok: false, error: "a single line does not fit in one part" };
    chunk.push(l);
    size += n;
  }
  return flush() ? { ok: true, parts } : { ok: false, error: "a single line does not fit in one part" };
}

const indexPath = (dir, pr) => path.join(dir, "index", `pr-${pr}.json`);
const readIndex = (dir, pr) => {
  try {
    return JSON.parse(fs.readFileSync(indexPath(dir, pr), "utf8"));
  } catch (e) {
    if (e.code === "ENOENT") return null;
    throw e;
  }
};

/**
 * Archive one merged PR. `runs`: [{ role, log, ms?, verdict? }]. `role` s (security review) is never archived: its
 * numbers (tokens, duration, verdict) go into the index only. A run that cannot be read or scrubbed is reported and
 * not archived; the index then lists it with `archived: false`. Returns { index, errors }.
 */
export function archivePr({ config, pr, merged, runs }) {
  const errors = [];
  const dir = config.archiveDir;
  if (!Number.isInteger(pr) || pr <= 0) return { errors: ["pr: positive integer"] };
  if (!isDay(merged)) return { errors: ["merged: YYYY-MM-DD"] };
  const old = readIndex(dir, pr);
  const written = [];
  const entries = [];
  const counter = {};
  for (const r of runs) {
    const n = (counter[r.role] = (counter[r.role] ?? 0) + 1);
    const id = `${r.role}${n}`;
    const entry = { id, role: r.role };
    if (r.ms !== undefined) entry.ms = r.ms;
    if (r.verdict !== undefined) entry.verdict = r.verdict;
    let text;
    try {
      text = fs.readFileSync(r.log, "utf8");
    } catch (e) {
      errors.push(`${id}: cannot read the log (${e.code ?? e.message})`);
      entries.push({ ...entry, archived: false, error: "unreadable" });
      continue;
    }
    const tokens = usageOf(text);
    if (!tokens) {
      errors.push(`${id}: log is not JSONL, not archived`);
      entries.push({ ...entry, archived: false, error: "parse" });
      continue;
    }
    entry.tokens = tokens;
    if (r.role === "s") {
      entries.push({ ...entry, archived: false, skipped: "security-review" });
      continue;
    }
    const s = scrubTranscript(text);
    if (!s.ok) {
      errors.push(`${id}: ${s.error}, not archived`);
      entries.push({ ...entry, archived: false, error: "scrub" });
      continue;
    }
    const sp = splitParts(s.lines, config.maxPartBytes);
    if (!sp.ok) {
      errors.push(`${id}: ${sp.error}, not archived`);
      entries.push({ ...entry, archived: false, error: "size" });
      continue;
    }
    const names = sp.parts.map((p, i) => {
      const rel = path.join("parts", merged, `pr-${pr}-${id}-p${i + 1}.jsonl.gz`);
      written.push({ rel, buf: p.buf });
      return rel;
    });
    entries.push({ ...entry, archived: true, parts: names, redactions: s.counts });
  }
  if (old) for (const e of old.runs ?? []) for (const p of e.parts ?? []) fs.rmSync(path.join(dir, p), { force: true });
  for (const w of written) {
    fs.mkdirSync(path.dirname(path.join(dir, w.rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, w.rel), w.buf);
  }
  const index = { schema: 1, pr, merged, runs: entries };
  fs.mkdirSync(path.dirname(indexPath(dir, pr)), { recursive: true });
  fs.writeFileSync(indexPath(dir, pr), `${JSON.stringify(index, null, 2)}\n`);
  return { index, errors };
}

/** Delete parts dated (the merge day in the path) more than `retentionDays` before `today`; the index keeps numbers. */
export function prune({ config, today }) {
  const dir = config.archiveDir;
  const removed = [];
  const root = path.join(dir, "parts");
  if (!fs.existsSync(root)) return { removed };
  const limit = Date.parse(`${today}T00:00:00Z`) - config.retentionDays * DAY_MS;
  for (const day of fs.readdirSync(root)) {
    if (!isDay(day) || Date.parse(`${day}T00:00:00Z`) >= limit) continue;
    for (const f of fs.readdirSync(path.join(root, day))) {
      fs.rmSync(path.join(root, day, f));
      removed.push(path.join("parts", day, f));
    }
    fs.rmdirSync(path.join(root, day));
  }
  for (const f of fs.existsSync(path.join(dir, "index")) ? fs.readdirSync(path.join(dir, "index")) : []) {
    const p = path.join(dir, "index", f);
    const ix = JSON.parse(fs.readFileSync(p, "utf8"));
    let changed = false;
    for (const e of ix.runs) {
      if (e.parts?.some((x) => removed.includes(x))) {
        e.pruned = true;
        changed = true;
      }
    }
    if (changed) fs.writeFileSync(p, `${JSON.stringify(ix, null, 2)}\n`);
  }
  return { removed };
}

/**
 * The PRs merged on `day` (numbers given by the caller, from the GitHub facts) without a complete archive entry:
 * no index file, or a run that failed (`error`). Pluggable: the A7 daily check can call this.
 */
export function check({ config, day, prs }) {
  const missing = [];
  for (const pr of prs) {
    const ix = readIndex(config.archiveDir, pr);
    if (!ix) missing.push({ pr, why: "no index" });
    else if (ix.runs.some((e) => e.error)) missing.push({ pr, why: `failed runs: ${ix.runs.filter((e) => e.error).map((e) => e.id).join(",")}` });
  }
  return { day, missing };
}
