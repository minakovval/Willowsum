#!/usr/bin/env node
// Створено: 2026-12-11
// SessionEnd hook (owner, 2026-12-11, docs/decisions/log/2026-12-11-owner-sessions-accounting.md): when a LOCAL Claude Code
// session of the owner ends, its token numbers (all its UTC days, numbers and the opaque session id only) go to #180 as one
// comment through `gh api`; without a working `gh` they wait in a queue file that the next run posts and clears.
// It never fails the session: exit 0 always, errors only to stderr, no output on stdout. It does nothing in a cloud
// session (CLAUDE_CODE_REMOTE) and for a subagent transcript. Not for sessions the lead started: those are in the
// lead's own accounting (`lead-day`, `batch`).
// Env (tests): WILLOWSUM_GH (gh binary), WILLOWSUM_OWNER_QUEUE (queue file; `<file>.sent` keeps the posted keys).
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { cleanRecord, commentText, defectPrs, localSessionRecords, OWNER_LOGIN, postComment, recordsInText, sessionFiles, signature } from "../owner.mjs";
import { parseRecords, recordKey } from "../records.mjs";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const GH_TIMEOUT_MS = 12_000; // two calls (login, post) within the 30 s hook timeout

/** The hook's stdin JSON → { transcript, id } or null. Only `transcript_path` and `session_id` are read. */
export function parseInput(text) {
  let j;
  try {
    j = JSON.parse(text);
  } catch {
    return null;
  }
  const transcript = j?.transcript_path;
  if (typeof transcript !== "string" || !transcript.endsWith(".jsonl")) return null;
  const base = path.basename(transcript, ".jsonl");
  const id = UUID.test(base) ? base : UUID.test(j?.session_id ?? "") ? j.session_id : null;
  if (!id) return null;
  if (j.agent_id || j.agent_type || transcript.split(path.sep).includes("subagents") || transcript.includes("/subagents/")) return { skip: "subagent" };
  return { transcript, id };
}

const readLines = (file) => {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return "";
  }
};

/**
 * @param {string} stdin the hook's JSON
 * @param {{ env: object, gh: (args: string[]) => string, prices: object, stderr: (s: string) => void }} ctx
 * @returns {string} what happened: `remote`, `subagent`, `bad-input`, `not-owner`, `no-calls`, `posted`, `queued`
 */
export function handle(stdin, { env, gh, prices, stderr, defects }) {
  if (env.CLAUDE_CODE_REMOTE) return "remote";
  const input = parseInput(stdin);
  if (!input) return "bad-input";
  if (input.skip) return input.skip;
  // The settings file is public: anyone who clones the repo runs this hook. Only the owner's own gh login posts;
  // another login does nothing at all (no queue). Unknown login (no gh, offline): queue locally, the check repeats before posting.
  let login = null;
  try {
    login = String(gh(["api", "user", "--jq", ".login"])).trim();
  } catch {
    login = null;
  }
  if (login !== null && login !== OWNER_LOGIN) return "not-owner";
  const queue = env.WILLOWSUM_OWNER_QUEUE || path.join(os.homedir(), ".claude", "willowsum-owner-sessions.jsonl");
  const sent = `${queue}.sent`;
  // `<key>\t<signature>` per line: the totals as they were posted. A session that ends again the same UTC day has other
  // totals → its record is posted again and replaces the day's row downstream (#1495). An old line (key only) is taken as sent once and gets its signature now.
  const sentSig = new Map(readLines(sent).split("\n").filter(Boolean).map((l) => l.split("\t")));
  const dir = path.dirname(input.transcript);
  const fresh = localSessionRecords(sessionFiles(dir, input.id), input.id, { prices, defects, warn: stderr });
  // the queue first (older), then this session; one record per session and day, posted again when its totals change
  const pending = new Map();
  const upgrade = [];
  for (const r of [...recordsInText(readLines(queue)), ...fresh]) {
    // an old line (key only, no signature) counts as sent once: its signature is stored below, no repost of every old session
    if (sentSig.has(recordKey(r)) && sentSig.get(recordKey(r)) === undefined) {
      sentSig.set(recordKey(r), signature(r));
      upgrade.push(`${recordKey(r)}\t${signature(r)}\n`);
      pending.delete(recordKey(r));
    } else if (sentSig.get(recordKey(r)) === signature(r)) pending.delete(recordKey(r));
    else pending.set(recordKey(r), r);
  }
  const records = [...pending.values()];
  if (upgrade.length) fs.appendFileSync(sent, upgrade.join(""));
  if (!records.length) return "no-calls";
  const days = [...new Set(records.map((r) => r.date))].sort();
  if (login === OWNER_LOGIN && postComment(gh, commentText(records, days.length === 1 ? days[0] : `${days[0]} … ${days.at(-1)}`))) {
    fs.mkdirSync(path.dirname(sent), { recursive: true });
    fs.appendFileSync(sent, records.map((r) => `${recordKey(r)}\t${signature(r)}\n`).join(""));
    fs.rmSync(queue, { force: true });
    return "posted";
  }
  fs.mkdirSync(path.dirname(queue), { recursive: true });
  fs.writeFileSync(queue, `${records.map((r) => JSON.stringify(cleanRecord(r))).join("\n")}\n`, { mode: 0o600 });
  return "queued";
}

function cli() {
  const stderr = (s) => process.stderr.write(`owner-session-end: ${s}\n`);
  try {
    if (process.env.CLAUDE_CODE_REMOTE) return;
    const stdin = fs.readFileSync(0, "utf8");
    const prices = JSON.parse(fs.readFileSync(new URL("../prices.json", import.meta.url), "utf8"));
    const gh = (args) => execFileSync(process.env.WILLOWSUM_GH || "gh", args, { encoding: "utf8", timeout: GH_TIMEOUT_MS, stdio: ["ignore", "pipe", "pipe"] });
    // offline tie of a session to a defect: PRs of the repository journal with «Вид роботи: дефект» (no network; none → no tie)
    let defects = new Set();
    try {
      defects = defectPrs(parseRecords(fs.readFileSync(path.join(process.env.CLAUDE_PROJECT_DIR || process.cwd(), "docs", "metrics", "token-report.jsonl"), "utf8")));
    } catch {
      // no journal here
    }
    const result = handle(stdin, { env: process.env, gh, prices, stderr, defects });
    if (result === "queued") stderr("gh unavailable; the numbers wait in the queue file");
  } catch (e) {
    stderr(`failed softly (${e?.code ?? e?.name ?? "error"})`);
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  cli();
  process.exitCode = 0;
}
