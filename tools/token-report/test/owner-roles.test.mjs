// Створено: 2026-12-11
// PRC-02 (owner, 2026-12-11, docs/decisions/log/2026-12-11-owner-session-roles-pr-link.md): in an owner session a subagent's cost goes to
// the step that started it, its tokens are a role of their own, the PRs it touched are linked (`prs`) — and the link adds no cost to a PR.
// Synthetic transcripts, temp directories, no network. Run: node --test 'tools/token-report/**/*.test.mjs'
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { main } from "../lib.mjs";
import { cleanRecord, localSessionRecords, sessionFiles, signature } from "../owner.mjs";
import { applyCorrections, correctionErrors } from "../records.mjs";
import { spPrice } from "../dashboard.mjs";
import { exitChecklist } from "../exit-poc.mjs";
import { OPUS } from "./ids.mjs";

const PRICES = JSON.parse(fs.readFileSync(new URL("../prices.json", import.meta.url), "utf8"));
const S1 = "11111111-1111-4111-8111-111111111111";
const DAY = "2026-12-10";

const step = (id, at, calls, out, side = false) =>
  JSON.stringify({ type: "assistant", timestamp: at, gitBranch: "claude/x", isSidechain: side, message: { id, model: OPUS, content: calls, usage: { input_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: out } } });
const edit = (i, file) => ({ type: "tool_use", id: `e${i}`, name: "Edit", input: { file_path: file } });
const agentCall = (id, description, extra = {}) => ({ type: "tool_use", id, name: "Agent", input: { description, subagent_type: "general-purpose", prompt: "Do the work", ...extra } });
const result = (toolUseId, agentId) => JSON.stringify({ type: "user", timestamp: `${DAY}T10:30:00Z`, toolUseResult: agentId ? { agentId } : undefined, message: { role: "user", content: [{ type: "tool_result", tool_use_id: toolUseId, content: "done" }] } });

/** A session: A (docs edit, 1000), B (apps edit + Agent call, 1000), a subagent of 2000 (no tool calls of its own). */
function session({ link = true, description = "Review of PR #1509", agentId = "ag1", extraLines = [] } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "roles-"));
  fs.writeFileSync(path.join(dir, `${S1}.jsonl`), [
    step("a", `${DAY}T09:00:00Z`, [edit(1, "/w/Willowsum/docs/requirements/x.md")], 1000),
    step("b", `${DAY}T10:00:00Z`, [edit(2, "/w/Willowsum/apps/web/a.ts"), agentCall("tu1", description)], 1000),
    result("tu1", link ? agentId : undefined),
    ...extraLines,
  ].join("\n"));
  fs.mkdirSync(path.join(dir, S1, "subagents"), { recursive: true });
  fs.writeFileSync(path.join(dir, S1, "subagents", `agent-${agentId}.jsonl`), `${step("s1", `${DAY}T10:10:00Z`, [], 2000, true)}\n`);
  fs.writeFileSync(path.join(dir, S1, "subagents", `agent-${agentId}.meta.json`), JSON.stringify({ description, agentType: "general-purpose" }));
  return dir;
}
const records = (dir, extra = {}) => localSessionRecords(sessionFiles(dir, S1), S1, { date: DAY, prices: PRICES, readFile: (p) => fs.readFileSync(p, "utf8"), ...extra });
const total = (r) => r.tokens.reduce((a, t) => a + t.output, 0);

describe("owner session: subagent cost in the per-step split (a)", () => {
  it("the subagent's cost goes to the step that started it, with that step's category", () => {
    const [r] = records(session());
    // A 1000 → Вимоги; B 1000 + its subagent 2000 → «Інтерфейс (екрани продукту)»: 25 / 75 (without the link the subagent would take the nearest step's kinds)
    assert.deepEqual(r.split, { "Інтерфейс (екрани продукту)": 75, "Вимоги (лише коли більше нічого немає)": 25 });
  });

  it("a subagent started from another subagent counts for the step of the session that started the first one", () => {
    const dir = session();
    const f = path.join(dir, S1, "subagents", "agent-ag1.jsonl");
    fs.writeFileSync(f, [step("s1", `${DAY}T10:10:00Z`, [agentCall("tu2", "inner")], 1000, true), result("tu2", "ag2")].join("\n"));
    fs.writeFileSync(path.join(dir, S1, "subagents", "agent-ag2.jsonl"), `${step("s2", `${DAY}T10:20:00Z`, [], 1000, true)}\n`);
    const [r] = records(dir);
    assert.deepEqual(r.split, { "Інтерфейс (екрани продукту)": 75, "Вимоги (лише коли більше нічого немає)": 25 });
    assert.equal(total(r), 3000 + 1000);
  });

  it("a subagent no step is known to have started stays a step of its own: the totals do not change", () => {
    const dir = session({ link: false, description: "Something else" });
    fs.writeFileSync(path.join(dir, S1, "subagents", "agent-ag1.meta.json"), JSON.stringify({ description: "no match" }));
    const [r] = records(dir);
    assert.equal(total(r), 4000);
    assert.ok(r.split);
  });

  it("a result without the agent id still links the agent by its description", () => {
    const [r] = records(session({ link: false }));
    assert.deepEqual(r.split, { "Інтерфейс (екрани продукту)": 75, "Вимоги (лише коли більше нічого немає)": 25 });
  });
});

describe("owner session: subagent roles apart from the owner (b)", () => {
  it("the subagent's tokens are a role of their own; the sum of the roles is the old total, money is computed once", () => {
    const dir = session();
    const [r] = records(dir);
    assert.deepEqual(r.tokens.map((t) => [t.role, t.model, t.output]).sort(), [["O", "opus", 2000], ["r", "opus", 2000]].sort());
    assert.equal(total(r), 4000);
    // the same session without the role breakdown (the subagent's file read as the owner's): the same USD and the same signature
    const flat = records(dir).map((x) => ({ ...x, tokens: x.tokens.map(({ role, ...t }) => t) }));
    assert.equal(r.usd, Math.round(((4000 * PRICES.models.opus.output) / 1e6) * 100) / 100);
    assert.equal(signature(r), signature(flat[0]));
    assert.equal(r.usd, flat[0].usd);
  });

  it("the role comes from the description or the type of the agent, as batch does for PR agents (fix, security, confirm, author)", () => {
    for (const [description, role] of [["Fix the threads of PR #5", "f"], ["Security review", "s"], ["Confirm the fix", "c"], ["Explore the repo", "a"]]) {
      const [r] = records(session({ description }));
      assert.deepEqual([...new Set(r.tokens.filter((t) => t.role !== "O").map((t) => t.role))], [role], description);
    }
  });

  it("a session without subagents keeps the old shape: rows without `role`", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "roles-"));
    fs.writeFileSync(path.join(dir, `${S1}.jsonl`), `${step("a", `${DAY}T09:00:00Z`, [], 1000)}\n`);
    const [r] = records(dir);
    assert.deepEqual(r.tokens, [{ model: "opus", input: 0, cacheWrite: 0, cacheRead: 0, output: 1000 }]);
    assert.equal(r.prs, undefined);
  });

  it("an old record (no role, no prs) is still readable; role and prs are kept and validated", () => {
    const old = { schema: 2, kind: "owner-session", date: DAY, source: "local", session: S1, title: null, purpose: "", category: "Вимоги", tokens: [{ model: "opus", input: 0, cacheWrite: 0, cacheRead: 0, output: 5 }], output: 5, usd: 0 };
    assert.ok(cleanRecord(old));
    const next = cleanRecord({ ...old, tokens: [{ role: "r", ...old.tokens[0] }], prs: [9, 3, 3] });
    assert.deepEqual([next.tokens[0].role, next.prs], ["r", [3, 9]]);
    assert.equal(cleanRecord({ ...old, tokens: [{ role: "zzz", ...old.tokens[0] }], prs: ["x"] }).prs, undefined);
    assert.equal(cleanRecord({ ...old, tokens: [{ role: "zzz", ...old.tokens[0] }] }).tokens[0].role, undefined);
    const line = { schema: 2, kind: "correction", target: `owner-session ${DAY} ${S1}`, rev: 1, reason: "retro-step-split", record: next };
    assert.deepEqual(correctionErrors(line), []);
    assert.ok(correctionErrors({ ...line, record: { ...next, prs: [0] } }).length);
    assert.ok(correctionErrors({ ...line, record: { ...next, tokens: [{ ...next.tokens[0], role: "x" }] } }).length);
  });
});

describe("owner session: the link to a PR (c)", () => {
  it("the PRs the session touched: a command's pulls/N, the brief and label of an agent, a head branch", () => {
    const dir = session({ description: "Review of PR #1509", extraLines: [step("c", `${DAY}T11:00:00Z`, [{ type: "tool_use", id: "c1", name: "Bash", input: { command: "gh api repos/o/r/pulls/1488 --jq .state" } }], 10)] });
    const [r] = records(dir, { headOf: (b) => (b === "claude/x" ? 77 : undefined) });
    assert.deepEqual(r.prs, [77, 1488, 1509]);
  });

  it("a PR named only in the issue text (#N of an issue) is not a link", () => {
    const dir = session({ description: "Explore", extraLines: [step("c", `${DAY}T11:00:00Z`, [{ type: "tool_use", id: "c1", name: "Bash", input: { command: "gh api repos/o/r/issues/1505" } }], 10)] });
    assert.equal(records(dir)[0].prs, undefined);
  });

  it("the link adds no cost to the PR: PR aggregation reads `pr` records only (spPrice, exit checklist)", () => {
    const prRec = (n) => ({ schema: 2, kind: "pr", pr: n, at: `2026-11-${String(1 + (n % 28)).padStart(2, "0")}T10:00:00Z`, type: "backend", work: "робота", process: "1", plan: "poc-wave-2.md №1", sp: { sp: 3, p10: 100, p50: 200, p90: 300 }, diff: null, items: [], rounds: 1, ci: 1, tokens: [{ role: "a", model: "opus", input: 0, cacheWrite: 0, cacheRead: 0, output: 1000 }], days: [] });
    const prs = Array.from({ length: 25 }, (_, i) => prRec(1000 + i));
    const [owner] = records(session({ description: "Review of PR #1003" }));
    assert.ok(owner.prs.includes(1003));
    const opts = { classOf: () => "backend", prices: PRICES };
    assert.deepEqual(spPrice([...prs, owner], opts), spPrice(prs, opts));
    const heavy = { ...owner, tokens: [{ model: "opus", input: 0, cacheWrite: 0, cacheRead: 0, output: 9e9 }], prs: [1003] };
    assert.deepEqual(spPrice([...prs, heavy], opts), spPrice(prs, opts));
    assert.deepEqual(exitChecklist({ coverage: null, records: [...prs, heavy], tags: null }), exitChecklist({ coverage: null, records: prs, tags: null }));
  });
});

// ---------------------------------------------------------------- retro
const run = (args, gh = () => assert.fail("no network")) => {
  const out = [];
  const err = [];
  const code = main(args, { stdout: (s) => out.push(s), stderr: (s) => err.push(s), gh });
  return { code, out: out.join("\n"), err: err.join("\n") };
};
const lines = (f) => fs.readFileSync(f, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
function retroSetup(dir0) {
  const root = path.join(dir0, "..", `projects-${path.basename(dir0)}`);
  const proj = path.join(root, "-home-user-Willowsum");
  fs.mkdirSync(proj, { recursive: true });
  fs.cpSync(dir0, proj, { recursive: true });
  return { root, proj, j: path.join(root, "token-report.jsonl") };
}
const flat = (extra = {}) => {
  const [r] = records(session());
  const { prs, ...rest } = r;
  return { ...rest, tokens: [{ model: "opus", input: 0, cacheWrite: 0, cacheRead: 0, output: 4000 }], split: undefined, ...extra };
};

describe("retro: roles and the PR link of existing owner records", () => {
  it("appends one correction with roles, the link and the same totals; the second run appends nothing; the journal lines stay as they were", () => {
    const t = retroSetup(session());
    const old = flat();
    delete old.split;
    fs.writeFileSync(t.j, `${JSON.stringify(old)}\n`);
    const before = fs.readFileSync(t.j, "utf8");
    assert.equal(run(["retro", "--projects", t.root, "--jsonl", t.j]).code, 0);
    const rows = lines(t.j);
    assert.equal(rows.length, 2);
    assert.ok(fs.readFileSync(t.j, "utf8").startsWith(before));
    const [eff] = applyCorrections(rows);
    assert.equal(eff.tokens.reduce((a, x) => a + x.output, 0), 4000);
    assert.equal(eff.usd, old.usd);
    assert.deepEqual(eff.tokens.map((x) => x.role).sort(), ["O", "r"]);
    assert.deepEqual(eff.prs, [1509]);
    assert.deepEqual(eff.split, { "Інтерфейс (екрани продукту)": 75, "Вимоги (лише коли більше нічого немає)": 25 });
    const again = run(["retro", "--projects", t.root, "--jsonl", t.j]);
    assert.equal(lines(t.j).length, 2);
    assert.match(again.err, /nothing to append/);
  });

  it("a record without transcripts stays unchanged", () => {
    const t = retroSetup(session());
    const lone = { ...flat(), session: "99999999-9999-4999-8999-999999999999", date: "2026-12-01" };
    fs.writeFileSync(t.j, `${JSON.stringify(lone)}\n`);
    const r = run(["retro", "--projects", t.root, "--jsonl", t.j]);
    assert.equal(r.code, 0);
    assert.ok(!lines(t.j).some((x) => x.kind === "correction" && x.target.includes("9999")));
    assert.match(r.out, /немає журналу: збережено/);
  });

  it("a hand-set (manual) record is not touched", () => {
    const t = retroSetup(session());
    fs.writeFileSync(t.j, `${JSON.stringify(flat({ manual: true, category: "дефект" }))}\n`);
    const r = run(["retro", "--projects", t.root, "--jsonl", t.j]);
    assert.equal(lines(t.j).length, 1);
    assert.match(r.out, /вручну: без змін/);
  });

  it("a withdrawn record is not brought back, and a dry run writes nothing", () => {
    const t = retroSetup(session());
    const old = flat();
    const target = `owner-session ${DAY} ${S1}`;
    fs.writeFileSync(t.j, `${JSON.stringify(old)}\n${JSON.stringify({ schema: 2, kind: "correction", target, rev: 1, reason: "retro-step-split", record: null })}\n`);
    const before = fs.readFileSync(t.j, "utf8");
    const r = run(["retro", "--projects", t.root, "--jsonl", t.j]);
    assert.equal(fs.readFileSync(t.j, "utf8"), before);
    assert.match(r.out, /знято: без змін/);
    assert.deepEqual(applyCorrections(lines(t.j)), []);
    const t2 = retroSetup(session());
    fs.writeFileSync(t2.j, `${JSON.stringify(flat())}\n`);
    const b2 = fs.readFileSync(t2.j, "utf8");
    run(["retro", "--projects", t2.root, "--jsonl", t2.j, "--dry-run"]);
    assert.equal(fs.readFileSync(t2.j, "utf8"), b2);
  });

  it("totals corrected by retro earlier are not replaced by stale numbers: the new record carries the transcript's totals once", () => {
    const t = retroSetup(session());
    const target = `owner-session ${DAY} ${S1}`;
    const first = { ...flat(), split: { Вимоги: 100 } };
    fs.writeFileSync(t.j, `${JSON.stringify(flat())}\n${JSON.stringify({ schema: 2, kind: "correction", target, rev: 1, reason: "retro-step-split", record: first })}\n`);
    run(["retro", "--projects", t.root, "--jsonl", t.j]);
    const rows = lines(t.j);
    assert.equal(rows.at(-1).rev, 2);
    const [eff] = applyCorrections(rows);
    assert.equal(eff.tokens.reduce((a, x) => a + x.output, 0), 4000);
  });
});
