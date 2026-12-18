// Створено: 2026-12-11
// Subagents of an owner session (owner, 2026-12-11, docs/decisions/log/2026-12-11-owner-session-roles-pr-link.md,
// «додавай обидва, і давай зберігати звʼязок з пр, але не додавати це в вартість пр»):
//  (a) the cost of a subagent goes to the step that started it (the Agent/Task call), in that step's category;
//  (b) its tokens are a role of their own (a, f, r, s, c — `roleOf` of meta.mjs, the same rule as `batch` for PR agents);
//  (c) the PR numbers the session touched are kept as `prs` — a link only: PR cost aggregation reads `pr` records, never this.
// Pure functions over injected `readFile`; only tool names, descriptions, briefs' PR numbers and branch names are read, nothing is stored as text.
import { textOf } from "./lib.mjs";
import { briefOf, prInBrief, prInLabel, roleOf } from "./meta.mjs";
import { parseLines, readSteps, SUBAGENT_TOOLS } from "./steps.mjs";

/** Role of the owner's own calls in a token row (a row without `role` is the owner's too: old records). */
export const OWNER_ROLE = "O";
/** The roles of a token row of an owner-session record: the owner's own and the ledger roles of subagents. */
export const TOKEN_ROLES = [OWNER_ROLE, "a", "f", "r", "s", "c", "y"];
export const PRS_MAX = 10;
const AGENT_FILE = /(?:^|[/\\])agent-([\w-]{1,80})\.jsonl$/;
const dayOf = (at) => (Number.isFinite(at) ? new Date(at).toISOString().slice(0, 10) : null);
const prNumber = (s) => (/^#(\d{1,6})$/.test(s ?? "") ? Number(s.slice(1)) : undefined);

/** A valid `prs` of a record: whole positive numbers, unique, ascending, at most PRS_MAX; else undefined. */
export function cleanPrs(v) {
  if (!Array.isArray(v) || !v.length) return undefined;
  const xs = [...new Set(v)];
  if (!xs.every((n) => Number.isInteger(n) && n > 0 && n <= 999999)) return undefined;
  return xs.sort((a, b) => a - b).slice(0, PRS_MAX);
}

/**
 * Reads the transcripts of one session (`files[0]` is the session's own; the others are its subagents' logs).
 * `headOf(branch)` → PR number or undefined (a lookup of a head branch; may be lazy). → {
 *   steps: the steps to classify (the session's own and those of subagents that no step is known to have started),
 *   attach: Map step id → steps of the subagents it started,
 *   roleOfFile: Map file → role letter of the subagent whose log it is,
 *   prsByDay: Map day → PR numbers }.
 */
export function readOwnerSession(files, { readFile, headOf = () => undefined, warn = () => {} }) {
  const links = new Map();
  const known = new Set();
  const parts = []; // { file, agentId, meta, text, steps }
  files.forEach((file, i) => {
    let text;
    try {
      text = readFile(file);
    } catch {
      return;
    }
    const agentId = i === 0 ? null : AGENT_FILE.exec(file)?.[1] ?? null;
    let meta = {};
    if (agentId) {
      try {
        meta = JSON.parse(textOf(readFile(file.replace(/\.jsonl$/, ".meta.json"))));
      } catch {
        meta = {};
      }
    }
    let steps = [];
    try {
      steps = readSteps(parseLines(text), { links }).filter((s) => !known.has(s.id)); // a message in two files counts once, as in the usage
    } catch {
      warn("one transcript file skipped (not JSON lines)");
    }
    steps.forEach((s) => known.add(s.id));
    parts.push({ file, agentId, meta: meta && typeof meta === "object" ? meta : {}, text, steps });
  });
  const byAgent = new Map(parts.filter((p) => p.agentId).map((p) => [p.agentId, p]));
  // which step started which agent: the tool result names the agent; a result without it matches the agent by its description
  const parentOf = new Map(); // agentId → { part, step, call }
  const free = () => [...byAgent.values()].filter((a) => !parentOf.has(a.agentId));
  for (const part of parts) {
    for (const step of part.steps) {
      for (const call of step.calls.filter((c) => SUBAGENT_TOOLS.has(c.name))) {
        let id = links.get(call.id);
        if (!id || !byAgent.has(id) || parentOf.has(id)) {
          const same = free().filter((a) => call.description && a.meta.description === call.description);
          id = same.length === 1 ? same[0].agentId : undefined;
        }
        if (id && byAgent.has(id) && id !== part.agentId) parentOf.set(id, { part, step, call });
      }
    }
  }
  const rootOf = (agentId) => {
    let at = agentId;
    for (let depth = 0; depth < 10 && at; depth++) {
      const p = parentOf.get(at);
      if (!p) return undefined;
      if (!p.part.agentId) return p.step; // started from the session's own file: the root step
      at = p.part.agentId;
    }
    return undefined;
  };
  const steps = [];
  const attach = new Map();
  const roleOfFile = new Map();
  for (const part of parts) {
    if (part.agentId) {
      const p = parentOf.get(part.agentId);
      const role = roleOf({ description: part.meta.description || p?.call.description || "", agentType: part.meta.agentType || p?.call.subagentType || "" });
      roleOfFile.set(part.file, role);
      const root = rootOf(part.agentId);
      if (root) {
        attach.set(root.id, [...(attach.get(root.id) ?? []), ...part.steps]);
        continue;
      }
    }
    steps.push(...part.steps);
  }
  // the PRs of the day: `pulls/N` in a command, the head branch of a step, the PR or branch an agent's label or brief names
  const prsByDay = new Map();
  const put = (day, pr) => {
    if (!day || !Number.isInteger(pr)) return;
    if (!prsByDay.has(day)) prsByDay.set(day, new Set());
    prsByDay.get(day).add(pr);
  };
  const putRef = (day, ref) => {
    put(day, ref?.pr ? prNumber(ref.pr) : ref?.branch ? headOf(ref.branch) : undefined);
  };
  for (const part of parts) {
    const first = dayOf(part.steps.map((s) => s.at).find(Number.isFinite));
    for (const s of part.steps) {
      const day = dayOf(s.at);
      for (const n of s.pulls) put(day, n);
      if (s.branch && !["main", "master", "HEAD"].includes(s.branch)) put(day, headOf(s.branch));
      for (const c of s.calls.filter((x) => SUBAGENT_TOOLS.has(x.name))) {
        put(day, prNumber(prInLabel(c.description)));
        putRef(day, prInBrief(c.prompt));
      }
    }
    if (part.agentId) {
      const description = part.meta.description ?? "";
      const pr = prNumber(prInLabel(description));
      if (pr) put(first, pr);
      else putRef(first, prInBrief(briefOf(part.text).slice(0, 20000)));
    }
  }
  return { steps, attach, roleOfFile, prsByDay: new Map([...prsByDay].map(([d, set]) => [d, cleanPrs([...set])]).filter(([, v]) => v)) };
}
