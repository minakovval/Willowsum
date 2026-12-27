// PRC-02 (owner, 2026-12-26): costs from the session journal (`session-events`), research without SP (`research`), 1-hour
// cache writes and Haiku prices, the review-model check. Synthetic events only.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { main } from "../lib.mjs";
import { checkCompleteness, RULE_IDS } from "../completeness.mjs";
import { recordsErrors } from "../journal.mjs";
import { applyCorrections, costOf, leadView, parseRecords, recordKey, renderView } from "../records.mjs";
import { agentOf, eventsOf } from "../session-events.mjs";
import { OPUS, SONNET } from "./ids.mjs";

const ROOT = new URL("../../../", import.meta.url).pathname;
const PRICES = JSON.parse(fs.readFileSync(`${ROOT}tools/token-report/prices.json`, "utf8"));

const SID = "11111111-aaaa-bbbb-cccc-000000000000";
let n = 0;
const assistant = (at, id, { model = OPUS, parent = null, input = 0, w = 0, read = 0, agent, sid = SID } = {}) => ({
  created_at: at,
  assistant: {
    uuid: `u${++n}`,
    internal_anthropic_catchall: {
      session_id: sid,
      parent_tool_use_id: parent,
      message: { id, model, usage: { input_tokens: input, cache_creation_input_tokens: w, cache_read_input_tokens: read, output_tokens: 1 }, content: agent ? [{ type: "tool_use", id: agent.id, name: "Agent", input: agent.input }] : [{ type: "text", text: "secret words" }] },
    },
  },
});
const mu = (model, { input = 0, w1h = 0, w5m = 0, read = 0, output = 0 }) => ({
  inputTokens: input,
  outputTokens: output,
  cacheReadInputTokens: read,
  cacheCreationEphemeral1hInputTokens: w1h,
  cacheCreationEphemeral5mInputTokens: w5m,
  costUSD: costOf({ model: model === OPUS ? "opus" : "sonnet", input, cacheWrite: w1h + w5m, cacheWrite1h: w1h, cacheRead: read, output }, PRICES),
});
/** A result with the cumulative counters `models` and the lead's own turn `usage`. */
const result = (at, models, usage = {}, extra = {}, sid = SID) => {
  const modelUsage = Object.fromEntries(Object.entries(models).map(([m, u]) => [m, mu(m, u)]));
  const total = Object.values(modelUsage).reduce((a, u) => a + u.costUSD, 0);
  return { created_at: at, result: { uuid: `u${++n}`, internal_anthropic_catchall: { session_id: sid, modelUsage, total_cost_usd: total, usage: { input_tokens: usage.input ?? 0, cache_read_input_tokens: usage.read ?? 0, output_tokens: usage.output ?? 0 }, ...extra } } };
};
const page = (...events) => JSON.stringify({ ccr: { data: events } });

const brief = (role, what) => ({ description: "do it", subagent_type: "general-purpose", prompt: `Роль: ${role}\n${what}\nsecret words` });
const pull = (number, merged = "2026-12-27T20:00:00Z", state = "closed") => ({ number, body: "Estimate: 2 SP", state, merged_at: merged, created_at: "2026-12-27T08:00:00Z", head: { ref: `b${number}` } });

function run(files, args, pulls = { 7: pull(7) }, io = {}) {
  const out = [];
  const err = [];
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ws-se-"));
  for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), text);
  const written = {};
  const code = main(["session-events", dir, ...args], {
    stdout: (s) => out.push(s),
    stderr: (s) => err.push(s),
    readFile: (p) => written[p] ?? fs.readFileSync(p, "utf8"),
    writeFile: (p, t) => (written[p] = t),
    exists: (p) => p in written || fs.existsSync(p),
    gh: (a) => {
      const url = a.at(-1);
      const one = /pulls\/(\d+)$/.exec(url);
      if (one && pulls[one[1]]) return JSON.stringify(pulls[one[1]]);
      if (url.includes("head={owner}:")) return JSON.stringify(Object.values(pulls).filter((p) => url.includes(`:${p.head.ref}&`)));
      if (url.includes("/files")) return "[[]]";
      if (url.includes("actions/runs")) return JSON.stringify({ workflow_runs: [], total_count: 0 });
      throw new Error("gh: Not Found (HTTP 404)");
    },
    ...io,
  });
  fs.rmSync(dir, { recursive: true, force: true });
  const records = out.join("\n").split("\n").filter(Boolean).map((l) => JSON.parse(l));
  return { code, records, out: out.join("\n"), err: err.join("\n"), written };
}

// one turn: the lead (1-hour writes) starts an author agent (5-minute writes) of the same model
const START = assistant("2026-12-27T09:00:00.000Z", "m1", { input: 3, w: 1000, read: 0, agent: { id: "t1", input: brief("автор", "PR: #7") } });
const TURN = [
  START,
  assistant("2026-12-27T09:00:01.000Z", "m1", { input: 3, w: 1000, read: 0 }), // one message, two events
  assistant("2026-12-27T09:10:00.000Z", "a1", { parent: "t1", input: 5, w: 400, read: 600 }),
  assistant("2026-12-27T09:20:00.000Z", "m2", { input: 1, w: 500, read: 1000 }),
  result("2026-12-27T09:30:00.000Z", { [OPUS]: { input: 9, w1h: 1500, w5m: 400, read: 1600, output: 250 } }, { input: 4, read: 1000, output: 50 }),
];
const lead7 = { model: "opus", input: 4, cacheWrite: 1500, cacheRead: 1000, output: 50, cacheWrite1h: 1500 };

test("session-events: the lead by day, the agent's role and PR, exact totals, a message once, no text written out", () => {
  const r = run({ "p.txt": page(...TURN), "other.json": '{"unrelated":1}' }, []);
  assert.equal(r.code, 0, r.err);
  const [lead, pr] = r.records;
  assert.deepEqual(lead, { schema: 2, kind: "thread-lead", date: "2026-12-27", session: "11111111", role: "thread", tokens: [lead7], other: [], rewriteShare: 0 });
  assert.equal(pr.pr, 7);
  assert.deepEqual(pr.tokens.map((t) => [t.role, t.model, t.input, t.cacheWrite, t.cacheRead, t.output]), [["a", "opus", 5, 400, 600, 200]]);
  assert.match(r.err, /difference 0\.00 %/);
  assert.doesNotMatch(r.out + r.err, /secret/);
  assert.deepEqual(recordsErrors(`${r.out}\n`), []);
});

test("session-events: the three file forms, and a cut-off page is an error", () => {
  assert.equal(eventsOf(`note\n${page(START)}`, "p").length, 1);
  assert.equal(eventsOf(JSON.stringify([{ type: "text", text: page(START) }]), "p").length, 1);
  assert.equal(eventsOf("[1, 2]", "p"), null);
  assert.equal(eventsOf("{}", "p"), null);
  assert.throws(() => eventsOf(page(START).slice(0, -5), "p"), /cut off/);
  assert.equal(run({ "o.json": "{}" }, []).code, 1, "no list_events page at all");
});

test("session-events: an agent without a brief PR or of a closed PR is agents-other, an open PR waits", () => {
  const closed = run({ "p.txt": page(...TURN) }, [], { 7: pull(7, null) });
  assert.equal(closed.records.length, 1);
  assert.deepEqual(closed.records[0].other.map((t) => [t.cacheWrite, t.cacheRead]), [[400, 600]]);
  const open = run({ "p.txt": page(...TURN) }, [], { 7: pull(7, null, "open") });
  assert.deepEqual([open.records.length, open.records[0].other], [1, []]);
  assert.match(open.err, /#7 is not merged yet/);
  const stale = run({ "p.txt": page(...TURN) }, [], { 7: pull(7, "2026-11-01T10:00:00Z") });
  assert.deepEqual([stale.records.length, stale.records[0].other.length], [1, 1]);
  assert.match(stale.err, /#7: merged before the agent worked/);
  assert.equal(agentOf({ description: "look", prompt: "no brief" }, () => {}).pr, undefined);
  assert.equal(agentOf(brief("хтось", "Гілка: b7"), () => {}).branch, "b7");
});

const TWO = [
  ...TURN,
  assistant("2026-12-28T09:00:00.000Z", "m3", { input: 1, w: 100, read: 600 }), // read fell by 900: all 100 are repeats
  result("2026-12-28T09:30:00.000Z", { [OPUS]: { input: 10, w1h: 1600, w5m: 400, read: 2200, output: 260 } }, { input: 1, read: 600, output: 10 }),
];

test("session-events: --since takes the earlier result as the baseline, without it the turn is said to be left out", () => {
  const r = run({ "p.txt": page(...TWO) }, ["--since", "2026-12-28T00:00:00Z"]);
  assert.deepEqual(r.records.map((x) => [x.date, x.tokens, x.rewriteShare]), [["2026-12-28", [{ model: "opus", input: 1, cacheWrite: 100, cacheRead: 600, output: 10, cacheWrite1h: 100 }], 1]]);
  const none = run({ "p.txt": page(...TWO.slice(-2)) }, ["--since", "2026-12-28T00:00:00Z"]);
  assert.deepEqual(none.records, []);
  assert.match(none.err, /no result before .*not counted/);
});

test("session-events: a restarted process counts from zero; a turn without a result is reported, not counted", () => {
  const again = [
    assistant("2026-12-28T09:00:00.000Z", "m3", { input: 1, w: 100 }),
    result("2026-12-28T09:30:00.000Z", { [OPUS]: { input: 1, w1h: 100, output: 10 } }, { input: 1, output: 10 }),
    assistant("2026-12-28T10:00:00.000Z", "m4", { w: 70, read: 100 }),
  ];
  const r = run({ "p.txt": page(...TURN, ...again) }, [], {});
  assert.deepEqual(r.records.map((x) => x.tokens[0].cacheWrite), [1500, 100], r.err);
  assert.match(r.err, /not counted: 1 calls after the last result \(170 cache tokens\)/);
});

test("session-events: a missing page between two results is said", () => {
  const later = result("2026-12-28T09:30:00.000Z", { [OPUS]: { input: 9, w1h: 5000, w5m: 400, read: 1600, output: 250 } }, {}, { model_usage_since_last_result: { [OPUS]: mu(OPUS, { w1h: 100 }) } });
  assert.match(run({ "p.txt": page(...TURN, later) }, []).err, /results are missing before 2026-12-28/);
});

test("session-events: more than 2 % from total_cost_usd exits 1 and writes nothing; the coordinator has its role", () => {
  const off = structuredClone(TURN);
  off.at(-1).result.internal_anthropic_catchall.modelUsage[OPUS].costUSD *= 1.1;
  const r = run({ "p.txt": page(...off) }, ["--jsonl", "/x/j.jsonl"]);
  assert.equal(r.code, 1);
  assert.match(r.err, /ERROR: more than 2 % apart \(ours \$[\d.]+, total_cost_usd \$[\d.]+\)/);
  assert.deepEqual(r.written, {});
  const ok = run({ "p.txt": page(...TURN) }, ["--coordinator", "11111111", "--jsonl", "/x/j.jsonl"]);
  assert.equal(ok.records[0].role, "coordinator");
  assert.equal(ok.written["/x/j.jsonl"].trim().split("\n").length, 2);
});

test("session-events: --jsonl writes the real file when the CLI gives no writeFile (the run of 2026-12-27 failed here)", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ws-se-out-"));
  const file = path.join(dir, "j.jsonl");
  const r = run({ "p.txt": page(...TURN) }, ["--jsonl", file], undefined, { writeFile: undefined });
  assert.equal(r.code, 0);
  assert.equal(fs.readFileSync(file, "utf8").trim(), r.out);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("session-events: agents of one model share its rest by their visible cache tokens; another model is its own", () => {
  const events = [
    assistant("2026-12-27T09:00:00.000Z", "m1", { w: 10, agent: { id: "t1", input: brief("автор", "PR: #7") } }),
    assistant("2026-12-27T09:00:05.000Z", "m2", { agent: { id: "t2", input: brief("r", "PR: #7") } }),
    assistant("2026-12-27T09:00:06.000Z", "m3", { agent: { id: "t3", input: brief("виправлення", "PR: #7") } }),
    assistant("2026-12-27T09:10:00.000Z", "a1", { parent: "t1", read: 300 }),
    assistant("2026-12-27T09:11:00.000Z", "a2", { parent: "t2", read: 100 }),
    assistant("2026-12-27T09:12:00.000Z", "a3", { parent: "t3", model: SONNET, read: 50 }),
    result("2026-12-27T09:30:00.000Z", { [OPUS]: { w1h: 10, read: 800, output: 40 }, [SONNET]: { w5m: 7, read: 50 } }),
  ];
  const r = run({ "p.txt": page(...events) }, []);
  const pr = r.records.find((x) => x.kind === "pr");
  assert.deepEqual(pr.tokens.map((t) => [t.role, t.model, t.cacheRead, t.output]).sort(), [["a", "opus", 600, 30], ["f", "sonnet", 50, 0], ["r", "opus", 200, 10]]);
});

const tl = (date, tokens = [{ model: "opus", input: 0, cacheWrite: 1_000_000, cacheRead: 0, output: 0, cacheWrite1h: 1_000_000 }], session = "11111111") => ({ schema: 2, kind: "thread-lead", date, session, role: "thread", tokens, other: [], rewriteShare: null });
const research = (title, usd = 29, extra = {}) => ({ schema: 2, kind: "research", date: "2026-12-26", from: "2026-12-19", to: "2026-12-26", title, question: null, capUsd: null, usd, estimated: "after", inSessions: true, ...extra });
const jl = (...rs) => `${rs.map((r) => JSON.stringify(r)).join("\n")}\n`;

test("prices: 1-hour writes cost more, old records keep their price, Haiku has a price", () => {
  const t = { model: "opus", input: 0, cacheWrite: 1_000_000, cacheRead: 0, output: 0 };
  assert.equal(costOf(t, PRICES), PRICES.models.opus.cacheWrite);
  assert.equal(costOf({ ...t, cacheWrite1h: 500_000 }, PRICES), (PRICES.models.opus.cacheWrite + 8) / 2);
  assert.deepEqual([PRICES.models.sonnet.cacheWrite1h, PRICES.models.fable.cacheWrite1h], [4, 16]);
  assert.deepEqual(PRICES.models.haiku, { input: 0.1, cacheWrite: 0.125, cacheWrite1h: 0.2, cacheRead: 0.01, output: 0.5 });
  assert.equal(PRICES.checked, "2026-12-26");
});

test("journal: thread-lead and research pass, with their own keys; a second one of a key does not", () => {
  const good = jl(tl("2026-12-27"), research("Набори виписок", 432), research("Дослідження рушія", 552));
  assert.deepEqual(recordsErrors(good), []);
  assert.equal(recordKey(tl("2026-12-27")), "thread-lead 2026-12-27 11111111");
  assert.equal(recordKey(research("Набори виписок")), "research 2026-12-26 Набори виписок");
  assert.match(recordsErrors(jl(research("А"), research("А"))).join(), /a second record/);
});

test("journal: a wrong field, a title with a link or a session id, and an unknown kind are errors", () => {
  const bad = [
    { ...tl("2026-12-27"), session: "a b" },
    { ...tl("2026-12-27"), role: "author" },
    { ...tl("2026-12-27"), pr: 7 },
    { ...tl("2026-12-27"), rewriteShare: 1.5 },
    tl("2026-12-27", [{ model: "opus", input: 0, cacheWrite: 1, cacheRead: 0, output: 0, cacheWrite1h: 2 }]),
    tl("2026-12-27", []),
    research("Тема", 1, { inSessions: "yes" }),
    research("Тема", 1, { inSessions: undefined }),
    research("див. https://example.com"),
    research("session_01abc"),
    research("Тема", -1),
    research("Тема", 1, { estimated: "later" }),
    research("Тема", 1, { from: "2026-12-27" }),
    research("Тема", 1, { note: "x" }),
    { schema: 2, kind: "mystery", date: "2026-12-26", tokens: [] },
  ];
  for (const r of bad) assert.notDeepEqual(recordsErrors(jl(r)), [], JSON.stringify(r));
  assert.notDeepEqual(recordsErrors(jl({ schema: 2, kind: "mystery" }), undefined, { newFrom: 0 }), []);
});

test("journal: a correction may replace a thread-lead or a research record", () => {
  const next = research("Тема", 31);
  const text = jl(research("Тема", 29), { schema: 2, kind: "correction", target: recordKey(next), rev: 1, reason: "latest-totals", record: next });
  assert.deepEqual(recordsErrors(text), []);
  assert.equal(parseRecords(text)[0].usd, 31);
  const t = tl("2026-12-27");
  assert.equal(applyCorrections([t, { schema: 2, kind: "correction", target: "thread-lead 2026-12-27 11111111", rev: 1, reason: "latest-totals", record: { ...t, rewriteShare: 0.5 } }])[0].rewriteShare, 0.5);
});

test("leadView: research is in no sum; thread-lead becomes the day's lead, except on a day that has a lead-day record", () => {
  const lead = { schema: 2, kind: "lead-day", date: "2026-12-19", tokens: [] };
  const view = leadView([lead, tl("2026-12-19"), tl("2026-12-27"), { ...tl("2026-12-27", [], "22222222"), other: tl("2026-12-27").tokens }, research("Тема")]);
  assert.deepEqual(view.map((r) => [r.kind, r.date, r.tokens.length]), [["lead-day", "2026-12-19", 0], ["lead-day", "2026-12-27", 2]]);
});

test("view: the Markdown view prints both new kinds", () => {
  const text = renderView([tl("2026-12-27"), research("Набори виписок", 432)], PRICES).join("\n");
  assert.match(text, /ведення треду 2026-12-27 11111111 .*8,00/);
  assert.match(text, /дослідження «Набори виписок».*оцінено після роботи.*432,00/);
});

test("АН-8 review-model: a review-pr on Opus is a violation from the rule start; security, confirmation and Sonnet are not", () => {
  assert.ok(RULE_IDS.includes("review-model"));
  assert.equal(JSON.parse(fs.readFileSync(`${ROOT}tools/token-report/completeness.config.json`, "utf8")).rules["review-model"].pr, 2596);
  const epoch = (d) => Date.parse(`${d}T12:00:00Z`) / 1000;
  const rec = (n, role, model) => ({ schema: 2, kind: "pr", pr: n, tokens: [{ role, model, input: 1, cacheWrite: 0, cacheRead: 0, output: 0 }] });
  const r = checkCompleteness({
    today: "2026-12-30",
    config: { rules: { "review-model": { pr: 2596 } }, lagDays: 2 },
    merged: [{ number: 2000, epoch: epoch("2026-12-25"), title: "a" }, { number: 2596, epoch: epoch("2026-12-27"), title: "b" }, ...[1, 2, 3, 4].map((n) => ({ number: n, epoch: epoch("2026-12-28"), title: "c" }))],
    records: [rec(2000, "r", "opus"), rec(1, "r", "opus"), rec(2, "r", "sonnet"), rec(3, "s", "opus"), rec(4, "c", "opus")],
    registerText: "",
    prices: PRICES,
    rulesChars: 0,
  });
  assert.deepEqual(r.violations.filter((v) => v.check === "review-model").map((v) => v.subject), ["#1"]);
});

test("journal: a model in `other` is a family name too", () => {
  const t = tl("2026-12-27");
  assert.match(recordsErrors(jl({ ...t, other: [{ ...t.tokens[0], model: "free text" }] })).join(), /not a family name/);
});

test("completeness: thread-lead records satisfy the daily lead record", () => {
  const r = checkCompleteness({ today: "2026-12-29", config: { rules: { "lead-day": { pr: 1 } }, lagDays: 2 }, merged: [{ number: 1, epoch: Date.parse("2026-12-27T12:00:00Z") / 1000, title: "a" }], records: [tl("2026-12-27")], registerText: "", prices: PRICES, rulesChars: 0 });
  assert.deepEqual(r.violations.filter((v) => v.subject === "lead-day 2026-12-27"), []);
});
