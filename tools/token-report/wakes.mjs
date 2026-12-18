// Створено: 2026-12-03
// `wakes`: lead turns per PR and per cause, and the lead's context per turn (PRC-02 b; owner approved review-56
// proposal 17 on 2026-12-03). A turn starts when the lead, idle (its last model call made no tool call), gets a new
// non-tool-result message; messages queued before its first model call belong to the same turn, the first one is
// its cause. Pure functions; the transcript is the lead's own JSONL.
import { linesOf } from "./lib.mjs";
import { prInLabel } from "./meta.mjs";
import { percents } from "./steps.mjs";

/** Causes in the column order of the table. */
export const CAUSES = [
  ["agent", "Звіт агента"],
  ["workflow", "Workflow"],
  ["background", "Фонова команда"],
  ["github", "GitHub"],
  ["merge", "Злиття"],
  ["owner", "Власник"],
  ["platform", "Платформа"],
];

const textOf = (content) =>
  typeof content === "string"
    ? content
    : Array.isArray(content)
      ? content.map((x) => (x?.type === "text" ? x.text : x?.type === "tool_result" ? textOf(x.content) : "")).join("\n")
      : "";

const tag = (t, name) => new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(t)?.[1]?.trim();

/** GitHub events in a notification read: [{ kind, pr, merged }]. */
export function githubEvents(text) {
  const out = [];
  const re = /<event source="github" kind="([^"]+)"[^>]*>([\s\S]*?)<\/event>/g;
  for (let m; (m = re.exec(text)); ) {
    const pr = /"pr"\s*:\s*"[^"#]*#(\d+)"/.exec(m[2]);
    out.push({ kind: m[1], pr: pr ? `#${pr[1]}` : undefined, merged: m[1] === "pull_request.closed" && /"outcome"\s*:\s*"merged"/.test(m[2]) });
  }
  return out;
}

/**
 * The cause and PR of the record that woke the lead. `agentPr(agentId)` → `#N` or undefined.
 * @returns {{ cause: string, pr?: string, agentId?: string, notifications?: boolean }}
 */
export function classify(rec, agentPr = () => undefined) {
  const t = textOf(rec.message?.content);
  const kind = rec.origin?.kind;
  const peer = /<agent-message from="([\w-]+)"/.exec(t);
  if (kind === "peer" || peer) {
    const agentId = rec.origin?.from ?? peer?.[1];
    return { cause: "agent", agentId, pr: agentPr(agentId) };
  }
  if (t.trimStart().startsWith("<task-notification>")) {
    const type = tag(t, "task-type");
    const id = tag(t, "task-id") ?? "";
    const summary = tag(t, "summary") ?? "";
    if (type === "queued-remote-notifications") {
      if (/GitHub/i.test(summary)) return { cause: "github", notifications: true };
      if (/another Claude session/i.test(summary)) return { cause: "agent", notifications: true };
      return { cause: "platform" };
    }
    if (/^Dynamic workflow\b/.test(summary) || /^w[a-z0-9]{8}$/.test(id)) {
      const result = /"pr"\s*:\s*"?(?:[\w.-]+\/[\w.-]+#)?(\d+)/.exec(tag(t, "result") ?? "");
      return { cause: "workflow", pr: prInLabel(summary) ?? (result ? `#${result[1]}` : undefined) };
    }
    if (/^Agent\b/.test(summary) || /^a[0-9a-f]{16}$/.test(id)) {
      const desc = /^Agent "([^"]*)"/.exec(summary)?.[1] ?? "";
      return { cause: "agent", agentId: id, pr: agentPr(id) ?? prInLabel(desc) };
    }
    if (/^Background command\b/.test(summary) || /^b[a-z0-9]{8}$/.test(id)) {
      return { cause: /\/merge\b|\bmerged\b/i.test(summary) ? "merge" : "background", pr: prInLabel(summary) };
    }
    return { cause: "platform" };
  }
  if (kind === "human" || (!kind && !rec.isMeta && !rec.isCompactSummary && !/^\s*(<|\[|Stop hook|This session is being continued)/.test(t))) {
    return { cause: "owner", pr: prInLabel(t) };
  }
  return { cause: "platform" };
}

const isToolResult = (rec) => Array.isArray(rec.message?.content) && rec.message.content.some((x) => x?.type === "tool_result");
const hasToolUse = (rec) => Array.isArray(rec.message?.content) && rec.message.content.some((x) => x?.type === "tool_use");

/**
 * The turns of the lead's transcript: [{ at, cause, pr, context, ids }] — context is input + cache write + cache read of
 * the turn's first model call (what the wake cost to read), undefined when the turn has none; ids — the `message.id` of
 * every model call of the turn. `all`: also the turns that started outside --since/--until (their calls may be inside).
 */
export function leadTurns(text, { since, until, agentPr, all = false } = {}) {
  const from = since ? Date.parse(since) : -Infinity;
  const to = until ? Date.parse(until) : Infinity;
  const turns = [];
  let idle = true;
  let cur;
  for (const line of linesOf(text)) {
    if (!line.trim()) continue;
    let rec;
    try {
      rec = JSON.parse(line);
    } catch {
      continue;
    }
    if (rec.isSidechain === true) continue;
    if (rec.type === "user") {
      if (isToolResult(rec)) {
        idle = false;
        // A notification read inside the turn names the PR and tells a merge from other GitHub events.
        if (cur?.notifications) {
          for (const e of githubEvents(textOf(rec.message.content))) {
            cur.pr ??= e.pr;
            if (e.merged && cur.cause === "github") {
              cur.cause = "merge";
              cur.pr = e.pr ?? cur.pr;
            }
          }
        }
        continue;
      }
      if (idle) {
        const at = Date.parse(rec.timestamp ?? "");
        cur = { at, ...classify(rec, agentPr), context: undefined, open: true, ids: new Set() };
        if (!(at >= from && at < to)) cur.outside = true;
        turns.push(cur);
        idle = false;
      }
      continue;
    }
    if (rec.type === "assistant") {
      const u = rec.message?.usage;
      if (cur && u && rec.message?.id) cur.ids.add(rec.message.id);
      if (cur?.open && u) {
        cur.context = (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0);
        cur.open = false;
      }
      idle = !hasToolUse(rec);
    }
  }
  return turns.filter((t) => all || !t.outside).map(({ at, cause, pr, context, ids }) => ({ at, cause, pr, context, ids: [...ids] }));
}

/** The «no PR» key of `coord.pr`. */
export const NO_PR = "—";

/**
 * What the lead's coordination went to (owner, 2026-12-16: «хочу розуміти алокацію витрат ведучого, на що саме
 * прийшли ці ресурси»): the cost of every model call of the day (`cost`: Map message.id → weight, the day's calls only)
 * summed per turn, then per mille by the turn's PR (`#N`, or «—») and by its cause (CAUSES). A call outside every turn
 * (before the first one) is «—» and «platform». → { pr: { key: ‰ }, cause: { key: ‰ } }, each adding up to 1000, or
 * null when the day costs nothing.
 */
export function coordOf(turns, cost) {
  const pr = {}, cause = {}, left = new Map(cost);
  const add = (p, c, w) => ((pr[p] = (pr[p] ?? 0) + w), (cause[c] = (cause[c] ?? 0) + w));
  for (const t of turns) {
    for (const id of t.ids ?? []) {
      if (!left.has(id)) continue;
      add(t.pr ?? NO_PR, t.cause, left.get(id));
      left.delete(id);
    }
  }
  for (const w of left.values()) add(NO_PR, "platform", w);
  const p = percents(pr, 1000), c = percents(cause, 1000);
  return p && c ? { pr: p, cause: c } : null;
}

const thousands = (n) => String(Math.round(n / 1000)).replace(/\B(?=(\d{3})+(?!\d))/g, " ");

/** Rows per PR (PR order, «—» last) and the total line, as markdown table lines with the header. */
export function wakesTable(turns, { label = "Разом" } = {}) {
  const groups = new Map();
  for (const t of turns) {
    const key = t.pr ?? "—";
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(t);
  }
  const order = [...groups.keys()].sort((a, b) => (a === "—") - (b === "—") || Number(a.slice(1)) - Number(b.slice(1)));
  const row = (name, list) => {
    const withCtx = list.filter((t) => t.context !== undefined);
    const avg = withCtx.length ? withCtx.reduce((n, t) => n + t.context, 0) / withCtx.length : 0;
    const counts = CAUSES.map(([c]) => list.filter((t) => t.cause === c).length);
    return `| ${name} | ${list.length} | ${counts.join(" | ")} | ${thousands(avg)} |`;
  };
  return [
    `| PR | Ходів ведучого | ${CAUSES.map(([, h]) => h).join(" | ")} | Сер. контекст ходу, тис. |`,
    `| --- | ${["---", ...CAUSES.map(() => "---"), "---"].join(" | ")} |`,
    ...order.map((k) => row(k, groups.get(k))),
    row(`**${label}**`, turns),
  ];
}
