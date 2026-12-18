// Створено: 2026-12-03
// The agent ledger without a hand-kept file (PRC-02 a; owner approved review-56 proposal 3 on 2026-12-03): PR, role,
// model and agentId of every agent run come from the session's `subagents/agent-*.meta.json`, the workflow journals
// `subagents/workflows/*/journal.jsonl` and the agent's own log. Pure functions over an injected file system.
import { linesOf, textOf, UsageError } from "./lib.mjs";

/** Model alias of `meta.model` → the ledger code of the note: the family's first letter (S, O, F, H; #1028: no second list of families). */
export const modelCode = (model) => {
  if (!model) return undefined;
  const fam = /^claude-([a-z]+)-/.exec(model)?.[1] ?? model.replace(/\[.*$/, "").toLowerCase();
  return fam.charAt(0).toUpperCase();
};

/** Role letter (a, f, r, s, c, y) from a workflow label/phase or a description; agentType as the last resort. */
export function roleOf({ label = "", phase = "", description = "", agentType = "" }) {
  const head = `${label.split(":")[0]} ${phase}`.toLowerCase();
  const byWord = (t) =>
    /secur|безпек/.test(t) ? "s"
    : /confirm|підтвердж/.test(t) ? "c"
    : /review|рецензі/.test(t) ? "r"
    : /\bfix|виправ|\bwork\b/.test(t) ? "f"
    : /\bsync|синхрон/.test(t) ? "y"
    : /author|автор/.test(t) ? "a"
    : undefined;
  return byWord(head) ?? byWord(description.toLowerCase()) ?? (agentType === "pr-reviewer" ? "r" : "a");
}

/** A hand-off brief («Hand-off PR 3», «handoff of PR #3») only mentions a PR: that agent has no PR key (#1182). */
const HAND_OFF = /(?<![\p{L}\d_])(?:hand[\s-]?offs?|передач[аиіу])(?:\s+(?:of|for|з|до))?\s+PR\s*#?\d+/iu;

/**
 * A PR number named in a description or a workflow label: «PR #612», «PR 612», «#612», a scratchpad prefix
 * «pr612-». Returns `#612` or undefined.
 */
export function prInLabel(text = "") {
  text = text.replace(HAND_OFF, " "); // only the «hand-off PR N» phrase is dropped, other keys stay
  const m = /\bPR\s*#?(\d+)\b|(?:^|[\s:(])#(\d+)\b|\bpr(\d+)-/i.exec(text);
  return m ? `#${m[1] ?? m[2] ?? m[3]}` : undefined;
}

/**
 * The PR or branch an agent's brief names, stricter than a label (a brief cites other PRs too): a scratchpad
 * prefix «pr612-», then «PR #612», then «Branch <name>». Returns { pr } or { branch } or {}.
 */
export function prInBrief(text = "") {
  if (HAND_OFF.test(text.trimStart().split("\n", 1)[0])) return {}; // the brief's title is a hand-off: no key, no branch
  text = text.replace(HAND_OFF, " ");
  const prefix = /(?:^|[\s/`'"(])pr(\d+)-[a-z]/i.exec(text);
  if (prefix) return { pr: `#${prefix[1]}` };
  const named = /\bPR #(\d+)\b/.exec(text);
  if (named) return { pr: `#${named[1]}` };
  const branch = /\b[Bb]ranch[:\s]+`?([A-Za-z0-9][\w.-]*[/-][\w./-]*\w)`?/.exec(text);
  return branch ? { branch: branch[1] } : {};
}

/** Role words of the brief line `Роль:` (АН-5) → the ledger letter; the letters themselves are accepted. y = sync: not a round. */
export const BRIEF_ROLES = {
  автор: "a", author: "a", a: "a",
  виправлення: "f", fix: "f", f: "f",
  рецензія: "r", review: "r", r: "r",
  безпека: "s", security: "s", s: "s",
  підтвердження: "c", confirm: "c", c: "c",
  синхронізація: "y", sync: "y", y: "y",
};

/**
 * АН-5: the explicit binding of an agent run in its brief — a line `Роль: <роль>` and a line `PR: #N` (an author
 * before the PR exists: `Гілка: <назва>`). Returns { role?, pr?, branch? }; an unknown role word is an error.
 */
export function bindingOf(brief = "") {
  const out = {};
  const line = (key) => new RegExp(`^[ \\t>*-]*${key}[ \\t]*:[ \\t]*\`?([^\\s\`]+)`, "imu").exec(brief)?.[1];
  const role = line("Роль");
  if (role !== undefined) {
    out.role = BRIEF_ROLES[role.toLowerCase()];
    if (!out.role) throw new UsageError(`brief line «Роль: ${role}»: role must be one of ${Object.keys(BRIEF_ROLES).filter((k) => k.length > 1).join(", ")}`);
  }
  const pr = line("PR");
  if (pr !== undefined && /^#\d+$/.test(pr)) out.pr = pr;
  const branch = line("Гілка");
  if (branch !== undefined) out.branch = branch;
  return out;
}

/** The brief of an agent log: the text of its user messages before its first model call, joined. */
export function briefOf(logText) {
  const parts = [];
  for (const line of linesOf(logText)) {
    if (!line.trim()) continue;
    let rec;
    try {
      rec = JSON.parse(line);
    } catch {
      continue;
    }
    if (rec.type === "assistant") break;
    if (rec.type !== "user") continue;
    const c = rec.message?.content;
    if (typeof c === "string") parts.push(c);
    else if (Array.isArray(c)) parts.push(...c.filter((x) => x?.type === "text").map((x) => x.text));
  }
  return parts.join("\n");
}

/** The workflow journal: agentId → { label, phase, pr } (pr from its `result` record: `"pr": 612`). */
export function parseJournal(text, path = "journal.jsonl") {
  const out = new Map();
  text.split("\n").forEach((line, i) => {
    if (!line.trim()) return;
    let rec;
    try {
      rec = JSON.parse(line);
    } catch {
      throw new UsageError(`${path}:${i + 1}: not a JSON line`);
    }
    if (!rec.agentId) return;
    const cur = out.get(rec.agentId) ?? {};
    if (rec.type === "started") Object.assign(cur, { label: rec.label ?? "", phase: rec.phase ?? "" });
    if (rec.type === "result") {
      const m = /"pr"\s*:\s*"?(?:[\w.-]+\/[\w.-]+#)?(\d+)/.exec(JSON.stringify(rec.result ?? ""));
      if (m) cur.resultPr = `#${m[1]}`;
    }
    out.set(rec.agentId, cur);
  });
  return out;
}

/**
 * Every agent run of a session from its `subagents` directory. `fsx`: { list(dir) → names, readFile(path), exists(path) }.
 * Returns [{ agentId, pr?, branch?, role, model, log, description, workflow?, finished }] — `pr` undefined when
 * neither the label, the journal result, the brief nor a workflow sibling names one.
 */
export function readAgents(subagentsDir, fsx) {
  const dir = subagentsDir.replace(/\/$/, "");
  if (!fsx.exists(dir)) throw new UsageError(`${dir}: no such subagents directory`);
  const agents = [];
  const scan = (d, workflow) => {
    const journalPath = `${d}/journal.jsonl`;
    const journal = workflow && fsx.exists(journalPath) ? parseJournal(fsx.readFile(journalPath), journalPath) : new Map();
    for (const name of fsx.list(d).sort()) {
      const m = /^agent-([\w-]+)\.meta\.json$/.exec(name);
      if (!m) continue;
      const agentId = m[1];
      let meta;
      try {
        meta = JSON.parse(textOf(fsx.readFile(`${d}/${name}`)));
      } catch {
        throw new UsageError(`${d}/${name}: not JSON`);
      }
      const j = journal.get(agentId) ?? {};
      const label = j.label ?? "";
      const description = meta.description ?? "";
      const log = `${d}/agent-${agentId}.jsonl`;
      const hasLog = fsx.exists(log);
      const brief = hasLog ? briefOf((fsx.readLog ?? fsx.readFile)(log)) : "";
      const bound = bindingOf(brief); // АН-5: the lines of the brief win over every guess
      let pr = bound.pr ?? (bound.branch ? undefined : prInLabel(label) ?? prInLabel(description) ?? j.resultPr);
      let branch = bound.pr ? undefined : bound.branch;
      if (!pr && !branch && hasLog) ({ pr, branch } = prInBrief(brief));
      agents.push({
        agentId,
        pr,
        branch,
        role: bound.role ?? roleOf({ label, phase: j.phase ?? meta.workflowPhase ?? "", description, agentType: meta.agentType }),
        model: modelCode(meta.model) ?? "?",
        log: hasLog ? log : undefined,
        description: label || description,
        workflow,
        finished: meta.finished === true || meta.inWorkflowRun === true,
      });
    }
  };
  scan(dir, undefined);
  const wfDir = `${dir}/workflows`;
  if (fsx.exists(wfDir)) for (const wf of fsx.list(wfDir).sort()) scan(`${wfDir}/${wf}`, wf);
  // A workflow agent without a PR of its own («review», «security») takes the PR of its siblings when they name one.
  const byWf = new Map();
  for (const a of agents) if (a.workflow && a.pr) byWf.set(a.workflow, (byWf.get(a.workflow) ?? new Set()).add(a.pr));
  for (const a of agents) {
    const prs = a.workflow && !a.pr && !a.branch ? byWf.get(a.workflow) : undefined;
    if (prs?.size === 1) a.pr = [...prs][0];
  }
  return agents;
}

/** The first `timestamp` of a JSONL log (ms), or NaN. */
export function logStart(text) {
  for (const line of linesOf(text)) {
    if (!line.trim()) continue;
    try {
      const t = Date.parse(JSON.parse(line).timestamp ?? "");
      if (Number.isFinite(t)) return t;
    } catch {
      // a broken line is reported by collectUsage
    }
  }
  return NaN;
}
