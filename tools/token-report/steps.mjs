// Створено: 2026-12-11
// Per-step split of a session's cost into work categories (owner, 2026-12-11,
// docs/decisions/log/2026-12-11-session-step-split.md): «я маю на увазі збирати цю інформацію по кожному кроку».
// A step = one assistant message (one model response) with its tool calls; its weight = its cost from `message.usage`
// (the price table of the tool; token count when a model has no price). The category of a step comes from what it did
// (paths of edits, kind of command) — mechanical rules, no model call, 0 tokens. Prompt text and tool output are never
// read: only tool names, file paths, the first words of a command. Nothing but category shares leaves this module.
// Pure functions; README.md, «Розподіл сесії за кроками». Zero dependencies, Node 22.
import { costOf, UNKNOWN_MODEL } from "./records.mjs";

export const DEV = "Розробка";
export const DEFECTS = "Дефекти";
export const REQS = "Вимоги";
export const PROCESS = "Процеси";
export const LEAD = "Ведучий";
/** The categories a step can take. */
export const STEP_CATEGORIES = [DEV, DEFECTS, REQS, PROCESS, LEAD];

const EDIT_TOOLS = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit"]);

/** The category a repository path belongs to as an EDIT target, or null (a path outside the known areas). */
export function pathCategory(file) {
  if (typeof file !== "string" || !file) return null;
  const parts = file.replace(/\\/g, "/").split("/").filter((p) => p && p !== ".");
  // an absolute path: the repository root is after the last «Willowsum…» folder when there is one
  const root = parts.map((p) => /^willowsum/i.test(p)).lastIndexOf(true);
  const rel = parts.slice(root + 1);
  const [a, b] = rel;
  if (a === "apps" || a === "packages") return DEV;
  if (a === "design" || (a === "docs" && (b === "requirements" || b === "decisions"))) return REQS;
  if (a === ".claude" || a === "AGENTS.md" || a === "tools" || a === ".github") return PROCESS;
  return null;
}

const E2E = /\be2e\b|\bplaywright\b/i;
const RUN_APP = /\b(?:pnpm|npm|yarn|bun)\b[^|;&\n]*\b(?:dev|start|preview|serve)\b/i;
const TEST = /\b(?:vitest|jest|mocha|tsc|typecheck|type-check)\b|\bnode\s+--test\b|\b(?:pnpm|npm|yarn|bun)\b[^|;&\n]*\b(?:test|typecheck|type-check)\b/i;
const COMMIT = /\bgit\s+(?:-C\s+\S+\s+)?commit\b/;

/** What one tool call says about the step: the kinds in `kinds`, and for a Bash call the e2e/app flag. */
function callKinds(call, { branch, lead }) {
  const out = { kinds: [], inspect: false };
  if (EDIT_TOOLS.has(call.name)) {
    const c = pathCategory(call.file);
    if (c) out.kinds.push(c);
    return out;
  }
  if (lead) return out; // the lead's coordination is «Ведучий»; only his own file edits take a file category
  if (call.name === "Skill" && call.skill === "investigate-ci-failure") out.kinds.push(DEFECTS);
  else if (call.name === "Bash" && typeof call.command === "string") {
    const cmd = call.command;
    if (E2E.test(cmd) || RUN_APP.test(cmd)) out.inspect = true;
    else if (TEST.test(cmd)) out.kinds.push(DEV);
    if (COMMIT.test(cmd) && !["main", "master", "HEAD"].includes(branch)) out.kinds.push(DEV);
  }
  return out;
}

/**
 * The kinds of one step (unique, in the order of the list STEP_CATEGORIES) from its tool calls, or [] when it
 * did nothing the rules know (a pure answer, reading, searching). `lead`: a lead session — a step with any tool call
 * and no file edit is «Ведучий» (coordination, even when it names a PR). `defect`: the session is tied to a defect:
 * the «Розробка» of its steps is «Дефекти».
 */
export function stepKinds(step, { lead = false, defect = false } = {}) {
  const kinds = new Set();
  let inspect = false;
  for (const call of step.calls) {
    const r = callKinds(call, { branch: step.branch, lead });
    r.kinds.forEach((k) => kinds.add(k));
    inspect ||= r.inspect;
  }
  // running e2e or the app counts as «Вимоги» only when the step has no code edit
  if (inspect && !kinds.has(DEV)) kinds.add(REQS);
  if (lead && !kinds.size && step.calls.length) kinds.add(LEAD);
  if (defect && kinds.has(DEV)) {
    kinds.delete(DEV);
    kinds.add(DEFECTS);
  }
  return STEP_CATEGORIES.filter((k) => kinds.has(k));
}

// only the head of a command is looked at: its kind and the PR numbers it names (bounded regex work on a long heredoc line)
const COMMAND_MAX = 2000;
const blocks = (content) => (Array.isArray(content) ? content : []);

/** The numbers the session names as `pulls/N`, `issues/N` or `#N` in its shell commands: a tie to a PR or issue. Not stored. */
function refsOf(command) {
  const out = [];
  for (const m of String(command).matchAll(/(?:pulls|issues)\/(\d{1,6})\b|(?<![\w&/])#(\d{1,6})\b/g)) out.push(Number(m[1] ?? m[2]));
  return out;
}

/** The tools that start a subagent. */
export const SUBAGENT_TOOLS = new Set(["Agent", "Task"]);

/** PR numbers a command names as `pulls/N` (a PR, not an issue): the tie of an owner session to a PR. Not stored as text. */
function pullsOf(command) {
  return [...String(command).matchAll(/\bpulls\/(\d{1,6})\b/g)].map((m) => Number(m[1]));
}

/** A `tool_result` block of a user record → `links.set(tool_use_id, agentId)` when the result names the agent it started. */
function agentLink(b, result, links) {
  if (b?.type !== "tool_result" || typeof b.tool_use_id !== "string") return;
  const text = typeof b.content === "string" ? b.content : blocks(b.content).map((x) => (typeof x?.text === "string" ? x.text : "")).join(" ");
  const id = [result?.agentId, /\bagentId:\s*([\w-]{1,80})/.exec(text.slice(0, 4000))?.[1]].find((v) => typeof v === "string" && /^[\w-]{1,80}$/.test(v));
  if (id) links.set(b.tool_use_id, id);
}

/**
 * The steps of a transcript or of a cloud session's events: `records` is an array of transcript-shaped records
 * (`message.id`, `message.usage`, `message.content` with `tool_use` blocks, `timestamp`, `gitBranch`). One step per
 * `message.id` (a streamed message is several records: the tool calls are merged, the last usage wins). A record
 * without `usage` is not a step. Only the tool name, the file path, the command and the skill name are kept.
 * @returns {{ id: string, at: number, model: string, usage: object, advisors: object[], branch: string, calls: object[], refs: number[] }[]}
 */
export function readSteps(records, { skipSidechain = false, into = new Map(), tag = "", links } = {}) {
  let anonymous = 0;
  for (const rec of records) {
    // a tool result of an Agent/Task call carries the id of the subagent it started: tool_use id → agent id (owner, 2026-12-11)
    if (links && rec?.type === "user") for (const b of blocks(rec.message?.content)) agentLink(b, rec.toolUseResult, links);
    const usage = rec?.message?.usage;
    if (!usage || typeof usage !== "object") continue;
    if (skipSidechain && rec.isSidechain === true) continue;
    const id = `${tag}${rec.message.id ?? `#${anonymous++}`}`;
    const step = into.get(id) ?? { id, at: NaN, model: UNKNOWN_MODEL, usage, advisors: [], branch: "", calls: [], refs: [], pulls: [], seen: new Set() };
    step.usage = usage;
    step.model = rec.message.model || step.model;
    step.advisors = (Array.isArray(usage.iterations) ? usage.iterations : []).filter((it) => it?.type === "advisor_message").map((it) => ({ model: it.model || UNKNOWN_MODEL, usage: it }));
    const at = rec.timestamp ? Date.parse(rec.timestamp) : NaN;
    if (Number.isFinite(at)) step.at = at;
    if (typeof rec.gitBranch === "string") step.branch = rec.gitBranch;
    for (const b of blocks(rec.message.content)) {
      if (b?.type !== "tool_use") continue;
      const key = b.id ?? `${b.name}:${JSON.stringify(b.input ?? {}).length}`;
      if (step.seen.has(key)) continue;
      step.seen.add(key);
      const inp = b.input && typeof b.input === "object" ? b.input : {};
      const call = { name: String(b.name ?? ""), file: typeof inp.file_path === "string" ? inp.file_path : typeof inp.notebook_path === "string" ? inp.notebook_path : undefined, command: typeof inp.command === "string" ? inp.command.slice(0, COMMAND_MAX) : undefined, skill: typeof inp.skill === "string" ? inp.skill : undefined };
      // a Read of the skill file is the same as starting it
      if (call.name === "Read" && /(^|\/)skills\/investigate-ci-failure\//.test(call.file ?? "")) call.name = "Skill", call.skill = "investigate-ci-failure";
      if (SUBAGENT_TOOLS.has(call.name)) Object.assign(call, { id: typeof b.id === "string" ? b.id : undefined, description: typeof inp.description === "string" ? inp.description.slice(0, 300) : "", subagentType: typeof inp.subagent_type === "string" ? inp.subagent_type.slice(0, 80) : "", prompt: typeof inp.prompt === "string" ? inp.prompt.slice(0, 4000) : "" });
      step.calls.push(call);
      if (call.command) {
        step.refs.push(...refsOf(call.command));
        step.pulls.push(...pullsOf(call.command));
      }
    }
    into.set(id, step);
  }
  return [...into.values()].map(({ seen, ...s }) => s);
}

/** Transcript text (JSON lines; a line that is not JSON is skipped) → records. */
export function parseLines(text) {
  const out = [];
  for (const line of typeof text === "string" ? text.split("\n") : text) {
    if (!line.trim().startsWith("{")) continue;
    try {
      out.push(JSON.parse(line));
    } catch {
      // not a record line
    }
  }
  return out;
}

const count = (x) => (Number.isFinite(x) && x >= 0 ? x : 0); // a malformed usage field weighs nothing
const tokensOf = (model, u) => ({ model, input: count(u.input_tokens), cacheWrite: count(u.cache_creation_input_tokens), cacheRead: count(u.cache_read_input_tokens), output: count(u.output_tokens) });
const tokenCount = (t) => t.input + t.cacheWrite + t.cacheRead + t.output;

/** The cost of a step: USD by the price table (advisor calls included); null when a model has no price. And its token count. */
export function stepWeight(step, prices) {
  const parts = [tokensOf(step.model, step.usage), ...step.advisors.map((a) => tokensOf(a.model, a.usage))];
  const costs = parts.map((t) => (prices ? costOf(t, prices) : null));
  return { usd: costs.some((c) => c === null) ? null : costs.reduce((a, b) => a + b, 0), tokens: parts.reduce((a, t) => a + tokenCount(t), 0) };
}

/**
 * Gives every step its kinds. A step without kinds takes those of the nearest classified step of the session — the
 * previous one first, else the next one; a session without any classified step gets `fallback`. A step with several
 * kinds splits its cost evenly (the caller does it). → the same steps with `kinds` (array, never empty).
 */
export function classifySteps(steps, { lead = false, defect = false, fallback }) {
  const ordered = steps.map((s, i) => ({ s, i })).sort((a, b) => (Number.isFinite(a.s.at) ? a.s.at : Infinity) - (Number.isFinite(b.s.at) ? b.s.at : Infinity) || a.i - b.i).map((x) => x.s);
  const own = ordered.map((s) => stepKinds(s, { lead, defect }));
  return ordered.map((s, i) => {
    let kinds = own[i];
    if (!kinds.length) {
      for (let j = i - 1; j >= 0 && !kinds.length; j--) kinds = own[j];
      for (let j = i + 1; j < ordered.length && !kinds.length; j++) kinds = own[j];
    }
    return { ...s, kinds: kinds.length ? kinds : [fallback] };
  });
}

/** Whole percents of `shares` ({key: weight ≥ 0}) that add up to 100 (largest remainder); keys with 0 % are left out. Null when the weights are all 0. `scale` 1000: per mille. */
export function percents(shares, scale = 100) {
  const total = Object.values(shares).reduce((a, b) => a + b, 0);
  if (!(total > 0)) return null;
  const raw = Object.entries(shares).map(([k, v], i) => ({ k, i, floor: Math.floor((v / total) * scale), rem: ((v / total) * scale) % 1 }));
  let left = scale - raw.reduce((a, r) => a + r.floor, 0);
  for (const r of [...raw].sort((a, b) => b.rem - a.rem || a.i - b.i)) if (left > 0) (r.floor++, left--);
  return Object.fromEntries(raw.filter((r) => r.floor > 0).sort((a, b) => b.floor - a.floor || a.i - b.i).map((r) => [r.k, r.floor]));
}

/**
 * The split of classified steps: { category: whole percent } of their cost (several kinds in a step: even parts). Null
 * for no steps or no cost. The weight is USD when every step has a price, else the token count.
 */
export function splitOf(steps, prices) {
  if (!steps.length) return null;
  const w = steps.map((s) => stepWeight(s, prices));
  const byUsd = w.every((x) => x.usd !== null);
  const sum = {};
  steps.forEach((s, i) => {
    const part = (byUsd ? w[i].usd : w[i].tokens) / s.kinds.length;
    for (const k of s.kinds) sum[k] = (sum[k] ?? 0) + part;
  });
  return percents(sum);
}

/** Does the session tie to a defect: it names a PR or issue number of `defects` (a Set of numbers: PRs with «Вид роботи: дефект» from the journal), or runs investigate-ci-failure? Offline only. */
export const tiedToDefect = (steps, defects) => steps.some((s) => s.refs.some((n) => defects?.has(n)));

/** The split of a whole session at once (a cloud snapshot is one record for all its events). */
export function splitSession(steps, { mode = "owner", prices, defects }) {
  const lead = mode === "lead";
  return splitOf(classifySteps(steps, { lead, defect: !lead && tiedToDefect(steps, defects), fallback: lead ? LEAD : REQS }), prices);
}

/**
 * One call for a session: the transcripts' records → the steps of each UTC day with the split of the day.
 * `mode`: `owner` (default category «Вимоги») or `lead` (default «Ведучий»). → Map day → { category: percent }.
 */
export function splitByDay(steps, { mode = "owner", prices, defects, attach }) {
  const lead = mode === "lead";
  const defect = !lead && tiedToDefect([...steps, ...[...(attach?.values() ?? [])].flat()], defects);
  const classified = classifySteps(steps, { lead, defect, fallback: lead ? LEAD : REQS });
  // `attach`: step id → the steps of the subagents it started (owner, 2026-12-11): each one weighs by its own cost, on its own day,
  // in the category of the step that started it; it is not classified by its own calls
  const own = [...classified];
  for (const s of own) for (const a of attach?.get(s.id) ?? []) classified.push({ ...a, kinds: s.kinds });
  const days = new Map();
  for (const s of classified) {
    if (!Number.isFinite(s.at)) continue;
    const day = new Date(s.at).toISOString().slice(0, 10);
    if (!days.has(day)) days.set(day, []);
    days.get(day).push(s);
  }
  return new Map([...days].map(([day, ss]) => [day, splitOf(ss, prices)]));
}
