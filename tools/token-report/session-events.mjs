// Створено: 2026-12-26
// PRC-02 (owner, 2026-12-26): costs from the session journal (`list_events` pages saved as files): project threads run
// Claude outside the container, so there is no transcript on disk. README.md, «Облік із журналу сесії».
// The journals are data of other sessions: only numbers, the brief's `Роль`/`PR`/`Гілка` lines and the description of an
// agent call are read, and no text of them is written out. Zero dependencies, Node 22.
import { UsageError } from "./lib.mjs";
import { bindingOf, prInBrief, prInLabel, roleOf } from "./meta.mjs";
import { costOf, modelFamily, FAMILIES, RECORD_SCHEMA, UNKNOWN_MODEL } from "./records.mjs";

/** Difference of our priced sum to `total_cost_usd` above which the run fails. */
export const TOLERANCE = 0.02;
const FIELDS = ["input", "w1h", "w5m", "read", "output", "usd"];
const zero = () => ({ input: 0, w1h: 0, w5m: 0, read: 0, output: 0, usd: 0 });
const bump = (map, key, make) => map.get(key) ?? map.set(key, make()).get(key);
const dayOf = (at) => new Date(at).toISOString().slice(0, 10);

/**
 * The events of one saved `list_events` result: JSON `{"ccr":{"data":[…]}}`, maybe with text around it, or a JSON array
 * of `{text}` parts. null when the file is some other tool result.
 */
export function eventsOf(text, path) {
  let body = text;
  if (body.trimStart().startsWith("[")) {
    try {
      body = JSON.parse(body).map((p) => p?.text ?? "").join("");
    } catch {
      return null;
    }
  }
  const from = body.indexOf('{"ccr"');
  if (from < 0) return null;
  let parsed;
  try {
    parsed = JSON.parse(body.slice(from, body.lastIndexOf("}") + 1));
  } catch {
    throw new UsageError(`${path}: not a whole list_events result (cut off?)`);
  }
  return Array.isArray(parsed?.ccr?.data) ? parsed.ccr.data : null;
}

/** Events of all pages by session id: `{ calls, agents, results }`, an event repeated across pages taken once. */
export function sessionsOf(events) {
  const sessions = new Map();
  const seen = new Set();
  for (const e of [...events].sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at))) {
    for (const kind of ["assistant", "result"]) {
      const v = e[kind]?.internal_anthropic_catchall ?? e[kind];
      if (!v?.session_id) continue;
      const uuid = e[kind].uuid ?? v.uuid ?? `${e.created_at} ${kind} ${v.session_id}`;
      if (seen.has(uuid)) continue;
      seen.add(uuid);
      const s = bump(sessions, v.session_id, () => ({ calls: new Map(), agents: new Map(), results: [] }));
      const at = Date.parse(e.created_at);
      if (kind === "result") {
        if (v.modelUsage) s.results.push({ at, v });
        continue;
      }
      const m = v.message;
      for (const b of m?.content ?? []) if (b?.type === "tool_use" && (b.name === "Agent" || b.name === "Task")) s.agents.set(b.id, b.input ?? {});
      // several events share one message id: its usage counts once; `output_tokens` here is a streaming placeholder
      if (m?.id && m.usage && m.model !== "<synthetic>" && !s.calls.has(m.id)) s.calls.set(m.id, { id: m.id, at, model: m.model, parent: v.parent_tool_use_id ?? null, usage: m.usage });
    }
  }
  return sessions;
}

const usageOf = (u) => ({
  input: u?.inputTokens ?? 0,
  w1h: u?.cacheCreationEphemeral1hInputTokens ?? 0,
  w5m: u?.cacheCreationEphemeral5mInputTokens ?? 0,
  read: u?.cacheReadInputTokens ?? 0,
  output: u?.outputTokens ?? 0,
  usd: u?.costUSD ?? 0,
});

/** model → numbers spent in the turn of `r` after the result `prev` (null when it cannot be known). */
function turnDelta(r, prev, fromStart) {
  const now = Object.entries(r.modelUsage).map(([m, u]) => [m, usageOf(u)]);
  const since = r.model_usage_since_last_result;
  if (prev) {
    const before = (m) => usageOf(prev.modelUsage[m]);
    // a new process starts its counters again: a drop, or a turn that alone holds everything counted so far
    const restarted =
      r.total_cost_usd < prev.total_cost_usd - 1e-9 ||
      now.some(([m, u]) => FIELDS.some((f) => u[f] < before(m)[f] - 1e-9)) ||
      (since && prev.total_cost_usd > 0 && now.every(([m, u]) => FIELDS.every((f) => usageOf(since[m])[f] === u[f])));
    return new Map(restarted ? now : now.map(([m, u]) => [m, Object.fromEntries(FIELDS.map((f) => [f, u[f] - before(m)[f]]))]));
  }
  if (since) return new Map(Object.entries(since).map(([m, u]) => [m, usageOf(u)]));
  return fromStart ? new Map(now) : null;
}

/** Splits `total` by `weights` into whole numbers that add up to it. */
function apportion(total, weights) {
  const sum = weights.reduce((a, b) => a + b, 0);
  let acc = 0;
  let given = 0;
  return weights.map((w) => {
    acc += w;
    const upTo = sum ? Math.round((total * acc) / sum) : 0;
    const part = upTo - given;
    given = upTo;
    return part;
  });
}

/** Who an agent call is: `{ role, pr?, branch? }` by the brief lines first, then the description. */
export function agentOf(input, warn) {
  const prompt = input?.prompt ?? "";
  let bound = {};
  try {
    bound = bindingOf(prompt);
  } catch (e) {
    warn(e.message);
    bound = bindingOf(prompt.replace(/^[ \t>*-]*Роль[ \t]*:.*$/gimu, "")); // an unknown role word keeps the PR
  }
  const guess = bound.pr || bound.branch ? {} : prInBrief(prompt);
  return {
    role: bound.role ?? roleOf({ description: input?.description ?? "", agentType: input?.subagent_type ?? "" }),
    pr: bound.pr ?? prInLabel(input?.description ?? "") ?? guess.pr,
    branch: bound.branch ?? guess.branch,
  };
}

/**
 * One session split into the lead and its agents. Totals per model come from the deltas of `result.modelUsage` (exact);
 * the lead takes the 1-hour writes, its own reads and input and `result.usage` output; the rest goes to the agents of
 * that model by their visible cache tokens. Returns `{ lead: day → family → tokens, shares: [{ agent, model, day, … }],
 * rewrite: day → { writes, repeats }, ours, theirs, turns, uncounted, warnings }`.
 */
export function accountSession(s, { since, until, prices }) {
  const warnings = [];
  const inWindow = (at) => !(at < since) && !(at >= until);
  const calls = [...s.calls.values()];
  const lead = new Map(); // day → model → numbers
  const rest = new Map(); // model → day → numbers
  const weights = new Map(); // model → `tool_use id|day` → visible numbers
  const put = (map, a, b, numbers) => {
    const t = bump(bump(map, a, () => new Map()), b, zero);
    for (const f of FIELDS) t[f] += numbers[f] ?? 0;
  };
  let prev = null;
  let turns = 0;
  let theirs = 0;
  let last = -Infinity;
  for (const { at, v } of s.results) {
    const before = prev;
    prev = { ...v, at };
    last = at;
    const delta = turnDelta(v, before, since === undefined);
    if (!delta) {
      if (inWindow(at)) warnings.push(`no result before ${new Date(at).toISOString()} in the files: that turn is not counted (fetch the page before it)`);
      continue;
    }
    const own1 = v.model_usage_since_last_result;
    // the delta also holds turns whose results are not in the files: the totals stay exact, the lead/agents split does not
    if (before && own1 && inWindow(at) && [...delta].some(([m, d]) => d.usd - usageOf(own1[m]).usd > 0.01)) warnings.push(`results are missing before ${new Date(at).toISOString()} (fetch all pages): that lead/agents split is rough`);
    if (!before && since === undefined && v.model_usage_since_last_result && v.total_cost_usd - [...delta.values()].reduce((a, d) => a + d.usd, 0) > 0.01) warnings.push("the files do not reach the start of the session: earlier turns are not counted");
    const begun = !before && v.begun_message_ids ? new Set(v.begun_message_ids) : null;
    const mine = calls.filter((c) => c.at <= at && (!before || c.at > before.at) && (!begun || c.parent !== null || begun.has(c.id)));
    const day = dayOf(at);
    turns++;
    const own = new Map(); // model → the lead's visible input and reads
    for (const c of mine) {
      if (c.parent === null) {
        const o = bump(own, c.model, zero);
        o.input += c.usage.input_tokens ?? 0;
        o.read += c.usage.cache_read_input_tokens ?? 0;
      } else {
        put(weights, c.model, `${c.parent}|${day}`, { input: c.usage.input_tokens ?? 0, w5m: c.usage.cache_creation_input_tokens ?? 0, read: c.usage.cache_read_input_tokens ?? 0 });
      }
    }
    // `result.usage` is the lead's own turn: it also holds the calls of pages that were not fetched
    const main = [...own].sort((a, b) => b[1].read - a[1].read)[0]?.[0] ?? [...delta].sort((a, b) => b[1].w1h - a[1].w1h)[0]?.[0];
    if (main && v.usage) {
      const o = bump(own, main, zero);
      o.output = v.usage.output_tokens ?? 0;
      if (own.size === 1) {
        o.input = Math.max(o.input, v.usage.input_tokens ?? 0);
        o.read = Math.max(o.read, v.usage.cache_read_input_tokens ?? 0);
      }
    }
    for (const [model, d] of delta) {
      theirs += d.usd;
      const o = own.get(model) ?? zero();
      const l = { w1h: d.w1h, w5m: 0, input: Math.min(o.input, d.input), read: Math.min(o.read, d.read), output: Math.min(o.output, d.output) };
      put(lead, day, model, l);
      put(rest, model, day, { w1h: 0, w5m: d.w5m, input: d.input - l.input, read: d.read - l.read, output: d.output - l.output });
    }
  }

  const shares = [];
  for (const [model, days] of rest) {
    const list = [...(weights.get(model) ?? [])];
    // no agent of this model was seen (compaction, a side model): the lead's own overhead
    if (!list.some(([, w]) => w.input + w.w5m + w.read > 0)) {
      for (const [day, n] of days) put(lead, day, model, n);
      continue;
    }
    const total = zero();
    for (const n of days.values()) for (const f of FIELDS) total[f] += n[f];
    const by = (f) => list.map(([, w]) => w[f]);
    const cache = list.map(([, w]) => w.read + w.w5m + w.input);
    const split = Object.fromEntries(["input", "w5m", "read", "output"].map((f) => {
      const own = f === "output" ? cache : by(f);
      return [f, apportion(total[f], own.some((x) => x > 0) ? own : cache)];
    }));
    list.forEach(([key], i) => {
      const [agent, day] = key.split("|");
      shares.push({ agent, model, day, input: split.input[i], w1h: 0, w5m: split.w5m[i], read: split.read[i], output: split.output[i] });
    });
  }

  // cache writes of the lead that repeat cached content: the read fell below the previous request's cached total
  const rewrite = new Map();
  let cached = null;
  for (const c of calls.filter((x) => x.parent === null)) {
    const write = c.usage.cache_creation_input_tokens ?? 0;
    const read = c.usage.cache_read_input_tokens ?? 0;
    const fall = cached === null ? 0 : cached - read;
    cached = read + write;
    const r = bump(rewrite, dayOf(c.at), () => ({ writes: 0, repeats: 0 }));
    r.writes += write;
    if (fall > 0) r.repeats += Math.min(write, fall);
  }

  const price = (model, n) => costOf({ model: modelFamily(model), input: n.input, cacheWrite: n.w1h + n.w5m, cacheWrite1h: n.w1h, cacheRead: n.read, output: n.output }, prices) ?? 0;
  const ours = [...[...lead.values()].flatMap((m) => [...m]), ...shares.map((x) => [x.model, x])].reduce((a, [model, n]) => a + price(model, n), 0);
  const tail = calls.filter((c) => c.at > last && inWindow(c.at));
  const uncounted = { calls: tail.length, tokens: tail.reduce((a, c) => a + (c.usage.cache_read_input_tokens ?? 0) + (c.usage.cache_creation_input_tokens ?? 0), 0) };
  return { lead, shares, rewrite, ours, theirs, turns, uncounted, price, warnings };
}

/** `tokens` of a record: model families summed. */
function familyTokens(entries) {
  const out = new Map();
  for (const [exact, n] of entries) {
    const family = modelFamily(exact);
    const model = FAMILIES.includes(family) ? family : UNKNOWN_MODEL;
    const t = bump(out, model, () => ({ model, input: 0, cacheWrite: 0, cacheRead: 0, output: 0, cacheWrite1h: 0 }));
    t.input += n.input;
    t.cacheWrite += n.w1h + n.w5m;
    t.cacheRead += n.read;
    t.output += n.output;
    t.cacheWrite1h += n.w1h;
  }
  return [...out.values()].filter((t) => t.input + t.cacheWrite + t.cacheRead + t.output > 0).sort((a, b) => a.model.localeCompare(b.model));
}

const usd = (x) => `$${x.toFixed(2)}`;

/**
 * The records of the pages of several sessions. `facts(prKey | branch)` gives a PR's GitHub facts
 * `{ number, state: "merged" | "closed" | "open", mergedAt }`. Returns `{ threads: [thread-lead record], prs: Map(number →
 * { facts, calls }), report: [line], failed }`; a PR record is built by the caller from `calls` (role, model, at, usage).
 */
export function sessionRecords(events, { since, until, coordinators = [], prices, facts }) {
  const threads = [];
  const prs = new Map();
  const report = [];
  let failed = false;
  const from = since === undefined ? -Infinity : since;
  const to = until === undefined ? Infinity : until;
  for (const [id, s] of sessionsOf(events)) {
    const session = id.slice(0, 8);
    const say = (line) => report.push(`session ${session}: ${line}`);
    const a = accountSession(s, { since, until: to, prices });
    for (const w of new Set(a.warnings)) say(w);
    const inDay = (day) => Date.parse(`${day}T23:59:59.999Z`) >= from && Date.parse(`${day}T00:00:00Z`) < to;
    const other = new Map(); // day → [[model, numbers]]
    const roles = new Map(); // role or «other» → usd
    const agents = new Map([...s.agents].map(([key, input]) => [key, agentOf(input, say)]));
    for (const x of a.shares) {
      const agent = agents.get(x.agent);
      if (!agent) say(`an agent's call is not in the files: its tokens are counted as agents-other (${x.day})`);
      const key = agent?.pr ?? agent?.branch;
      const f = key ? facts(key) : null;
      if (key && !f) say(`${key}: no pull request found: counted as agents-other`);
      // a number guessed from a description («PR 2 of 3») can name an old PR: work after the merge day is not its cost
      const stale = f?.state === "merged" && Date.parse(`${x.day}T00:00:00Z`) > Date.parse(f.mergedAt) + 86_400_000;
      if (stale) say(`#${f.number}: merged before the agent worked (${x.day}): counted as agents-other`);
      const counted = f && f.state !== "closed" && !stale;
      const role = counted ? agent.role : "other";
      roles.set(role, (roles.get(role) ?? 0) + a.price(x.model, x));
      if (!counted) {
        if (inDay(x.day)) bump(other, x.day, () => []).push([x.model, x]);
        continue;
      }
      if (f.state === "open") {
        say(`PR #${f.number} is not merged yet: its agents are counted by a later run with these pages`);
        continue;
      }
      const at = Date.parse(f.mergedAt);
      if (at < from || at >= to) continue;
      bump(prs, f.number, () => ({ facts: f, calls: [] })).calls.push({ role: agent.role, model: x.model, at: Date.parse(`${x.day}T00:00:00Z`), usage: { input_tokens: x.input, cache_creation_input_tokens: x.w5m, cache_read_input_tokens: x.read, output_tokens: x.output } });
    }
    const coordinator = coordinators.some((c) => id.startsWith(c));
    const days = new Set([...a.lead.keys()].filter(inDay).concat([...other.keys()]));
    for (const date of [...days].sort()) {
      const tokens = familyTokens(a.lead.get(date) ?? []);
      const others = familyTokens(other.get(date) ?? []);
      if (!tokens.length && !others.length) continue;
      const r = a.rewrite.get(date);
      threads.push({ schema: RECORD_SCHEMA, kind: "thread-lead", date, session, role: coordinator ? "coordinator" : "thread", tokens, other: others, rewriteShare: r?.writes ? Math.round((r.repeats / r.writes) * 1000) / 1000 : null });
    }
    const leadUsd = [...a.lead.values()].flatMap((m) => [...m]).reduce((n, [model, t]) => n + a.price(model, t), 0);
    const off = a.theirs > 0 ? Math.abs(a.ours - a.theirs) / a.theirs : 0;
    say(`${a.turns} turns, ours ${usd(a.ours)}, total_cost_usd ${usd(a.theirs)}, difference ${(off * 100).toFixed(2)} %; lead ${usd(leadUsd)}; agents ${[...roles].sort().map(([k, v]) => `${k} ${usd(v)}`).join(", ") || "—"}`);
    if (a.uncounted.calls) say(`not counted: ${a.uncounted.calls} calls after the last result (${a.uncounted.tokens} cache tokens), their turn has no result yet`);
    if (off > TOLERANCE) {
      failed = true;
      say(`ERROR: more than ${TOLERANCE * 100} % apart (ours ${usd(a.ours)}, total_cost_usd ${usd(a.theirs)}): check prices.json`);
    }
  }
  return { threads, prs, report, failed };
}
