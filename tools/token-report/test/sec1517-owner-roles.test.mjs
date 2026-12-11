// Створено: 2026-12-11
// Security review of #1517 (PRC-02, owner-session roles and PR link): tests that kill the surviving mutants of the
// attribution, the retro comparison and the PR-aggregation filter, and the retro idempotency defect (links by head
// branch must not depend on whether `gh` answers). Synthetic transcripts, temp directories, no network.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { main } from "../lib.mjs";
import { localSessionRecords, sessionFiles } from "../owner.mjs";
import { readOwnerSession } from "../owner-agents.mjs";
import { applyCorrections, correctionErrors } from "../records.mjs";
import { defects, issueList } from "../dashboard-blocks.mjs";
import { OPUS } from "./ids.mjs";

const PRICES = JSON.parse(fs.readFileSync(new URL("../prices.json", import.meta.url), "utf8"));
const S1 = "22222222-2222-4222-8222-222222222222";
const DAY = "2026-12-10";
const usage = (out) => ({ input_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: out });
const step = (id, at, calls, out, branch = "claude/x") => JSON.stringify({ type: "assistant", timestamp: at, gitBranch: branch, message: { id, model: OPUS, content: calls, usage: usage(out) } });
const edit = (i, file) => ({ type: "tool_use", id: `e${i}`, name: "Edit", input: { file_path: file } });
const agentCall = (id, description) => ({ type: "tool_use", id, name: "Agent", input: { description, subagent_type: "general-purpose", prompt: "Do the work" } });
const result = (toolUseId, agentId) => JSON.stringify({ type: "user", timestamp: `${DAY}T10:30:00Z`, toolUseResult: agentId ? { agentId } : undefined, message: { role: "user", content: [{ type: "tool_result", tool_use_id: toolUseId, content: "done" }] } });

/** A session dir: `main` lines, and agents { id: { lines, description } } under <id>/subagents. */
function sessionDir(mainLines, agents = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sec1517-"));
  fs.writeFileSync(path.join(dir, `${S1}.jsonl`), mainLines.join("\n"));
  fs.mkdirSync(path.join(dir, S1, "subagents"), { recursive: true });
  for (const [id, a] of Object.entries(agents)) {
    fs.writeFileSync(path.join(dir, S1, "subagents", `agent-${id}.jsonl`), `${a.lines.join("\n")}\n`);
    fs.writeFileSync(path.join(dir, S1, "subagents", `agent-${id}.meta.json`), JSON.stringify({ description: a.description, agentType: "general-purpose" }));
  }
  return dir;
}
const read = (dir) => readOwnerSession(sessionFiles(dir, S1), { readFile: (p) => fs.readFileSync(p, "utf8") });
const attached = (r, stepId) => (r.attach.get(stepId) ?? []).map((s) => s.id).sort();

describe("sec #1517: attribution of a subagent to the step that started it", () => {
  it("two agents with the same description and no agent id in the results are linked to neither call (ambiguous)", () => {
    const dir = sessionDir(
      [step("a", `${DAY}T09:00:00Z`, [edit(1, "/w/docs/requirements/x.md"), agentCall("tu1", "Review")], 1000), result("tu1"), step("b", `${DAY}T10:00:00Z`, [edit(2, "/w/apps/web/a.ts"), agentCall("tu2", "Review")], 1000), result("tu2")],
      { ag1: { lines: [step("s1", `${DAY}T09:10:00Z`, [], 1000)], description: "Review" }, ag2: { lines: [step("s2", `${DAY}T10:10:00Z`, [], 1000)], description: "Review" } },
    );
    const r = read(dir);
    assert.equal(r.attach.size, 0);
    assert.deepEqual(r.steps.map((s) => s.id).sort(), ["a", "b", "s1", "s2"]);
  });

  it("the agent id of the tool result links the agent even when the descriptions differ", () => {
    const dir = sessionDir([step("b", `${DAY}T10:00:00Z`, [agentCall("tu1", "Review of PR #5")], 1000), result("tu1", "ag1")], { ag1: { lines: [step("s1", `${DAY}T10:10:00Z`, [], 1000)], description: "something else" } });
    assert.deepEqual(attached(read(dir), "b"), ["s1"]);
  });

  it("a nested agent goes to the session's root step, not to the step nearest in time", () => {
    const dir = sessionDir(
      [step("a", `${DAY}T09:00:00Z`, [edit(1, "/w/docs/requirements/x.md")], 1000), step("b", `${DAY}T10:00:00Z`, [agentCall("tu1", "outer")], 1000), result("tu1", "ag1")],
      { ag1: { lines: [step("s1", `${DAY}T10:10:00Z`, [agentCall("tu2", "inner")], 1000), result("tu2", "ag2")], description: "outer" }, ag2: { lines: [step("s2", `${DAY}T09:00:30Z`, [], 1000)], description: "inner" } },
    );
    const r = read(dir);
    assert.deepEqual(attached(r, "b"), ["s1", "s2"]);
    assert.deepEqual(r.steps.map((s) => s.id).sort(), ["a", "b"]);
  });
});

// ---------------------------------------------------------------- retro
const run = (root, j, gh) => main(["retro", "--projects", root, "--jsonl", j], { stdout: () => {}, stderr: () => {}, gh });
const lines = (f) => fs.readFileSync(f, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
function project(mainLines, agents) {
  const src = sessionDir(mainLines, agents);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sec1517-projects-"));
  const proj = path.join(root, "-home-user-Willowsum");
  fs.mkdirSync(proj, { recursive: true });
  fs.cpSync(src, proj, { recursive: true });
  const fresh = localSessionRecords(sessionFiles(proj, S1), S1, { date: DAY, prices: PRICES, readFile: (p) => fs.readFileSync(p, "utf8"), headOf: () => undefined });
  return { root, j: path.join(root, "token-report.jsonl"), fresh: fresh[0] };
}
const noGh = () => {
  throw new Error("no gh");
};

describe("sec #1517: retro compares roles and links", () => {
  it("a record with the same totals but no PR link gets one correction that adds the link", () => {
    const t = project([step("a", `${DAY}T09:00:00Z`, [{ type: "tool_use", id: "c1", name: "Bash", input: { command: "gh api repos/o/r/pulls/1488" } }], 1000)]);
    assert.deepEqual(t.fresh.prs, [1488]);
    const { prs, ...old } = t.fresh;
    fs.writeFileSync(t.j, `${JSON.stringify(old)}\n`);
    run(t.root, t.j, noGh);
    const rows = lines(t.j);
    assert.equal(rows.length, 2);
    assert.deepEqual(applyCorrections(rows)[0].prs, [1488]);
  });

  it("a record whose rows carry a wrong role gets one correction with the transcript's roles", () => {
    const t = project([step("b", `${DAY}T10:00:00Z`, [agentCall("tu1", "Review of PR #5")], 1000), result("tu1", "ag1")], { ag1: { lines: [step("s1", `${DAY}T10:10:00Z`, [], 1000)], description: "Review of PR #5" } });
    assert.deepEqual(t.fresh.tokens.map((x) => x.role).sort(), ["O", "r"]);
    const wrong = { ...t.fresh, tokens: t.fresh.tokens.map((x) => (x.role === "r" ? { ...x, role: "a" } : x)) };
    fs.writeFileSync(t.j, `${JSON.stringify(wrong)}\n`);
    run(t.root, t.j, noGh);
    const rows = lines(t.j);
    assert.equal(rows.length, 2);
    assert.deepEqual(applyCorrections(rows)[0].tokens.map((x) => x.role).sort(), ["O", "r"]);
  });

  // Defect on head 1294741b (fails there, passes with sec1517-retro-links.patch): the link by head branch comes from one
  // `gh api …/pulls` listing; a later run where gh is missing, logged out or the PR fell out of the latest 100 appended a
  // correction that dropped the link — the second run was not idempotent and the journal churned with the network.
  it("a later retro run without gh keeps the PR link found earlier and appends nothing", () => {
    const t = project([step("a", `${DAY}T09:00:00Z`, [], 1000)]);
    fs.writeFileSync(t.j, "");
    run(t.root, t.j, () => JSON.stringify([{ number: 77, head: { ref: "claude/x" } }]));
    const first = lines(t.j);
    assert.deepEqual(applyCorrections(first)[0].prs, [77]);
    run(t.root, t.j, noGh);
    assert.equal(lines(t.j).length, first.length);
    assert.deepEqual(applyCorrections(lines(t.j))[0].prs, [77]);
  });
});

describe("sec #1517: the PR link stays out of PR aggregation", () => {
  it("a correction of a lead day cannot carry `prs`", () => {
    const rec = { schema: 2, kind: "lead-day", date: DAY, tokens: [{ model: "opus", input: 0, cacheWrite: 0, cacheRead: 0, output: 1 }], prs: [5] };
    assert.ok(correctionErrors({ schema: 2, kind: "correction", target: `lead-day ${DAY}`, rev: 1, reason: "retro-step-split", record: rec }).some((e) => e.startsWith("record.prs")));
  });

  it("an owner session linked to a defect PR adds nothing to the defect share's PR tokens", () => {
    const issues = issueList([[{ number: 9, title: "bug", state: "closed", labels: [{ name: "bug" }], body: "", created_at: "2026-12-01T00:00:00Z" }]]);
    const pulls = [{ number: 5, body: "Fixes #9" }];
    const pr = { schema: 2, kind: "pr", pr: 5, tokens: [{ role: "a", model: "opus", input: 0, cacheWrite: 0, cacheRead: 0, output: 100 }] };
    const owner = { schema: 2, kind: "owner-session", date: DAY, session: S1, prs: [5], tokens: [{ role: "f", model: "opus", input: 0, cacheWrite: 0, cacheRead: 0, output: 900 }] };
    const d = defects({ issues, pulls, records: [pr, owner], releases: null, asOf: DAY });
    assert.equal(d.share.tokens, 100);
    assert.deepEqual(d.share.prs, [5]);
  });
});
