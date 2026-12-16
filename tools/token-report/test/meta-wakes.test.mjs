// Створено: 2026-12-03
// PRC-02 (owner approved review-56 proposals 3 and 17 on 2026-12-03): `batch` from the session's meta files and
// workflow journals instead of a hand-kept ledger; `wakes` — lead turns per PR and per cause.
// Synthetic fixtures only (built in a temp dir); no network (`gh` is a fake).
// Run: node --test 'tools/token-report/**/*.test.mjs'
import assert from "node:assert/strict";
import fs from "node:fs";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { main } from "../lib.mjs";
import { briefOf, modelCode, prInBrief, prInLabel, readAgents, roleOf } from "../meta.mjs";
import { classify, coordOf, githubEvents, leadTurns, NO_PR, wakesTable } from "../wakes.mjs";
import { correctionErrors, leadDayRecord, validCoord } from "../records.mjs";
import { recordsErrors } from "../journal.mjs";
import { OPUS, SONNET, FABLE } from "./ids.mjs";

const fx = (name) => fileURLToPath(new URL(`fixtures/${name}`, import.meta.url));
const read = (name) => fs.readFileSync(fx(name), "utf8");

function run(argv, gh) {
  const out = [];
  const err = [];
  const code = main(argv, {
    stdout: (s) => out.push(s),
    stderr: (s) => err.push(s),
    gh: gh ?? (() => assert.fail("gh must not be called")),
  });
  return { code, out: out.join("\n"), err: err.join("\n") };
}

const fsx = { list: (d) => fs.readdirSync(d), readFile: (p) => fs.readFileSync(p, "utf8"), exists: (p) => fs.existsSync(p) };
const j = (o) => JSON.stringify(o);
const msg = (id, model, ts, cacheRead, output) =>
  j({ type: "assistant", timestamp: ts, message: { id, model, usage: { input_tokens: 1, cache_creation_input_tokens: 10, cache_read_input_tokens: cacheRead, output_tokens: output } } });
const brief = (text, ts) => j({ type: "user", timestamp: ts, message: { role: "user", content: text } });

/**
 * A synthetic session dir: <dir>/lead.jsonl and <dir>/lead/subagents with
 *  a1 «Author PR #301» (sonnet), r1 «review-pr #301» (opus), s1 «Security review PR 301» (opus),
 *  b1 «Author CMP-99» whose brief names only a branch (→ #302 through gh), p1 «Fix tests» with a `pr303-impl/` scratchpad,
 *  old «Author PR #300» (before the window), x1 «find samples» (no PR anywhere), n1 (a branch with no PR yet),
 *  workflow wf_1: w-fix «fix:#304», w-rev «review» (inherits #304 from its sibling).
 */
function session() {
  const dir = fs.mkdtempSync(`${process.env.TMPDIR ?? "/tmp"}/trm-`);
  const sub = `${dir}/lead/subagents`;
  fs.mkdirSync(`${sub}/workflows/wf_1`, { recursive: true });
  const agent = (d, id, meta, lines) => {
    fs.writeFileSync(`${d}/agent-${id}.meta.json`, j(meta));
    if (lines) fs.writeFileSync(`${d}/agent-${id}.jsonl`, lines.join("\n"));
  };
  const T = (h, m = 0) => `2026-01-02T${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:00Z`;
  agent(sub, "a1", { agentType: "pr-author", description: "Author PR #301", model: "sonnet", finished: true }, [
    brief("implement", T(10)),
    msg("m-a1", SONNET, T(10), 2_000_000, 1000),
    msg("m-a1b", SONNET, T(10, 20), 1_000_000, 1000),
  ]);
  agent(sub, "r1", { agentType: "pr-reviewer", description: "review-pr #301", model: "opus", finished: true }, [
    brief("review", T(11)),
    msg("m-r1", OPUS, T(11, 10), 1_000_000, 2000),
  ]);
  agent(sub, "s1", { agentType: "pr-reviewer", description: "Security review PR 301", model: "opus", finished: true }, [
    brief("security", T(11)),
    msg("m-s1", OPUS, T(11, 5), 500_000, 500),
  ]);
  agent(sub, "b1", { agentType: "pr-author", description: "Author CMP-99", model: "sonnet", finished: true }, [
    brief("Build CMP-99. Branch claude/x-cmp99, slot 3.", T(12)),
    msg("m-b1", SONNET, T(12, 30), 1_000_000, 1000),
  ]);
  agent(sub, "p1", { agentType: "pr-author", description: "Fix tests", model: "fable", finished: false }, [
    brief("Scratchpad /tmp/s/pr303-impl/. Also compare with PR #250.", T(13)),
    msg("m-p1", FABLE, T(13, 1), 1_000_000, 1000),
  ]);
  agent(sub, "old", { agentType: "pr-author", description: "Author PR #300", model: "sonnet", finished: true }, [
    brief("old", "2026-01-01T08:00:00Z"),
    msg("m-old", SONNET, "2026-01-01T08:10:00Z", 1_000_000, 1000),
  ]);
  agent(sub, "x1", { agentType: "general-purpose", description: "find samples", model: "sonnet", finished: true }, [
    brief("search the web", T(14)),
    msg("m-x1", SONNET, T(14, 1), 1_000_000, 1000),
  ]);
  agent(sub, "n1", { agentType: "pr-author", description: "Author CMP-98", model: "sonnet", finished: true }, [
    brief("Build CMP-98. Branch claude/x-nopr.", T(14, 30)),
    msg("m-n1", SONNET, T(14, 31), 1_000_000, 1000),
  ]);
  const wf = `${sub}/workflows/wf_1`;
  fs.writeFileSync(
    `${wf}/journal.jsonl`,
    [
      j({ type: "launched" }),
      j({ type: "started", key: "k1", agentId: "wfix", label: "fix:#304", phase: "Fix" }),
      j({ type: "started", key: "k2", agentId: "wrev", label: "review", phase: "Review" }),
      j({ type: "result", key: "k1", agentId: "wfix", result: { head: "abc", verdict: "pushed" } }),
    ].join("\n"),
  );
  agent(wf, "wfix", { agentType: "pr-author", description: "fix:#304", workflowPhase: "Fix", model: "sonnet", inWorkflowRun: true }, [
    brief("fix", T(15)),
    msg("m-wf", SONNET, T(15, 6), 1_000_000, 1000),
  ]);
  agent(wf, "wrev", { agentType: "pr-reviewer", description: "review", workflowPhase: "Review", model: "opus", inWorkflowRun: true }, [
    brief("review", T(15, 10)),
    msg("m-wr", OPUS, T(15, 12), 1_000_000, 1000),
  ]);
  fs.writeFileSync(`${dir}/body.md`, read("body180.md"));
  return { dir, sub };
}

const runs = read("runs.json");
/** Fake `gh`: the branch claude/x-cmp99 is PR #302; every branch has the fixture's CI runs (10 min). */
const gh = (calls = []) => (args) => {
  calls.push(args[1]);
  if (args[1].includes("/pulls?head=")) return args[1].includes("cmp99") ? j([{ number: 302 }]) : "[]";
  if (args[1].includes("/pulls?state=all")) return j([{ number: 301, head: { ref: "b301" } }]);
  if (args[1].endsWith("/pulls/304")) return j({ number: 304, head: { ref: "wf-304" } });
  return runs;
};

describe("PRC-02 a: agents from the meta files and workflow journals", () => {
  it("criterion «PR from the description or label»: PR #N, PR N, #N and a pr<N>- prefix; a bare ID is not a PR", () => {
    assert.equal(prInLabel("Author PR #301"), "#301");
    assert.equal(prInLabel("Security review PR 301"), "#301");
    assert.equal(prInLabel("review-pr #855"), "#855");
    assert.equal(prInLabel("fix:#904"), "#904");
    assert.equal(prInLabel("pr612-impl"), "#612");
    assert.equal(prInLabel("BUD-21 FR 32 MCC author"), undefined);
  });

  it("#1182: a hand-off brief («Hand-off PR 3») is not PR #3 — no key, neither from a label nor from a brief", () => {
    assert.equal(prInLabel("Hand-off PR 3"), undefined);
    assert.equal(prInLabel("handoff of PR #3"), undefined);
    assert.deepEqual(prInBrief("Hand-off PR 3: summary of the session"), {});
    assert.deepEqual(prInBrief("Hand-off PR #3\nBranch claude/x-cmp99"), {});
    assert.equal(prInLabel("review PR 3"), "#3", "other wording still gives the key");
    assert.equal(prInLabel("передача PR 3"), undefined);
    assert.equal(prInLabel("Передача PR 3"), undefined);
    assert.deepEqual(prInBrief("Review PR #12. Write a hand-off note."), { pr: "#12" });
    assert.equal(prInLabel("Fix PR #7 after hand-off from author"), "#7");
    assert.deepEqual(prInBrief("## 8. PR and hand-off\nFix PR #7"), { pr: "#7" });
    assert.equal(prInLabel("Hand-off PR 3 and review PR 5"), "#5");
  });

  it("criterion «PR from the brief»: a pr<N>- scratchpad first, then «PR #N», then the branch", () => {
    assert.deepEqual(prInBrief("see PR #250; scratchpad /tmp/s/pr303-impl/"), { pr: "#303" });
    assert.deepEqual(prInBrief("fix PR #250 now"), { pr: "#250" });
    assert.deepEqual(prInBrief("Branch claude/x-cmp99, slot 3"), { branch: "claude/x-cmp99" });
    assert.deepEqual(prInBrief("branch from main and go"), {}, "a plain word after «branch» is not a branch name");
    const log = [brief("part one"), brief("Branch claude/y-two"), msg("m", OPUS, "2026-01-01T00:00:00Z", 1, 1), brief("Branch claude/late")].join("\n");
    assert.match(briefOf(log), /claude\/y-two/);
    assert.doesNotMatch(briefOf(log), /late/, "only the messages before the first model call are the brief");
  });

  it("criterion «role and model»: label/phase, then the description, then the agent type; model alias → S/O/F", () => {
    assert.equal(roleOf({ label: "confirm:#904", phase: "Confirm" }), "c");
    assert.equal(roleOf({ label: "work:#903", phase: "Work" }), "f");
    assert.equal(roleOf({ label: "security", phase: "Review" }), "s");
    assert.equal(roleOf({ description: "Confirm PR 762 sync", agentType: "pr-reviewer" }), "c");
    assert.equal(roleOf({ description: "Fix #832 traceability CI", agentType: "pr-author" }), "f");
    assert.equal(roleOf({ description: "Review PR 821", agentType: "pr-reviewer" }), "r");
    assert.equal(roleOf({ description: "BUD-21 FR 32 MCC author", agentType: "pr-author" }), "a");
    assert.equal(roleOf({ description: "PR 9", agentType: "pr-reviewer" }), "r");
    assert.deepEqual(["sonnet", "opus", "fable", OPUS, "haiku"].map(modelCode), ["S", "O", "F", "O", "H"]);
  });

  it("criterion «meta files and journals»: every agent with its PR, role, model and log; a workflow sibling lends its PR", () => {
    const { sub } = session();
    const byId = Object.fromEntries(readAgents(sub, fsx).map((a) => [a.agentId, a]));
    assert.deepEqual(
      Object.fromEntries(Object.entries(byId).map(([id, a]) => [id, [a.pr ?? a.branch ?? "-", a.role, a.model]])),
      {
        a1: ["#301", "a", "S"],
        r1: ["#301", "r", "O"],
        s1: ["#301", "s", "O"],
        b1: ["claude/x-cmp99", "a", "S"],
        p1: ["#303", "f", "F"],
        old: ["#300", "a", "S"],
        x1: ["-", "a", "S"],
        n1: ["claude/x-nopr", "a", "S"],
        wfix: ["#304", "f", "S"],
        wrev: ["#304", "r", "O"],
      },
    );
    assert.equal(byId.p1.finished, false);
    assert.match(byId.wrev.log, /workflows\/wf_1\/agent-wrev\.jsonl$/);
  });

  it("criterion «batch without a ledger»: rows for the PRs of the window only; branch → PR through gh; unnamed agents warned", () => {
    const { dir, sub } = session();
    const calls = [];
    const r = run(["batch", "--subagents", sub, "--body", `${dir}/body.md`, "--since", "2026-01-02T00:00:00Z", "--types", "#303=процес", "--branches", "#303=b303"], gh(calls));
    assert.equal(r.code, 0, r.err);
    const rows = r.out.split("\n").filter((l) => l.startsWith("| #"));
    assert.deepEqual(rows.map((l) => l.split(" | ")[0]), ["| #301", "| #302", "| #303", "| #304"], "#300 is outside the window");
    // #301: a 3,0 + r 1,0 + s 0,5 = 4,5 млн; author 20 min; reviews 10 + 5 min (brief → last call); CI 10
    assert.match(rows[0], /^\| #301 \| код \| 1 \| 4,5 \| .* \| 20,0 \| 15,0 \| 10 \| a:S r:O s:O; ролі: a 3,0 \/ r 1,0 \/ s 0,5 млн; моделі: sonnet 3,0 млн/);
    assert.match(rows[1], /^\| #302 \| код \| 1 \| 1,0 \| /);
    assert.match(rows[2], /^\| #303 \| процес \| 2 \| 1,0 \| .*f:F/);
    assert.match(rows[3], /^\| #304 \| код \| 2 \| 2,0 \| .*f:S r:O/);
    assert.ok(calls.some((c) => c.includes("pulls?head={owner}:claude%2Fx-cmp99")), "the branch is looked up");
    assert.ok(calls.some((c) => c.includes("actions/runs?branch=claude%2Fx-cmp99")), "CI of #302 comes from its branch");
    assert.ok(calls.some((c) => c.includes("actions/runs?branch=b301")), "CI of #301: its branch from the PR listing");
    assert.ok(calls.some((c) => c.includes("actions/runs?branch=wf-304")), "CI of #304: its branch from GET pulls/304");
    assert.match(r.err, /agent x1 «find samples»: no PR/);
    assert.match(r.err, /agent n1: no pull request has its branch claude\/x-nopr yet — not counted/, "a branch without a PR is a warning, not an error");
    assert.ok(calls.some((c) => c.startsWith("repos/{owner}/{repo}/pulls?state=all")), "one listing of the latest PRs first");
    assert.match(r.err, /agent p1 «Fix tests» \(#303\) has not finished/);
    assert.match(fs.readFileSync(`${dir}/body.md`, "utf8"), /\n\| #304 \| код /);
  });

  it("criterion «no backfill»: without --since, --start or --prs batch refuses instead of adding the whole history", () => {
    const { dir, sub } = session();
    const r = run(["batch", "--subagents", sub, "--body", `${dir}/body.md`], gh());
    assert.equal(r.code, 1);
    assert.match(r.err, /needs --since/);
    assert.equal(fs.readFileSync(`${dir}/body.md`, "utf8"), read("body180.md"));
  });

  it("criterion «subagents from --lead»: the directory next to the lead transcript; the «Сесії» window from the snapshots", () => {
    const { dir } = session();
    fs.writeFileSync(`${dir}/lead.jsonl`, msg("l1", OPUS, "2026-01-02T10:00:00Z", 100, 1));
    const snap = (n, at, cr) => fs.writeFileSync(`${dir}/${n}.json`, j({ at, usage: { cache_read_tokens: cr, output_tokens: 10, cost_usd: 1 } }));
    snap("s", "2026-01-02T09:00:00Z", 0);
    snap("e", "2026-01-02T12:00:00Z", 9_000_000);
    const r = run(
      ["batch", "--lead", `${dir}/lead.jsonl`, "--body", `${dir}/body.md`, "--start", `${dir}/s.json`, "--end", `${dir}/e.json`, "--segment", "ведучий 7", "--branches", "#301=b301", "--dry-run"],
      gh(),
    );
    assert.equal(r.code, 0, r.err);
    const rows = r.out.split("\n").filter((l) => l.startsWith("| #"));
    assert.deepEqual(rows.map((l) => l.split(" | ")[0]), ["| #301"], "agents started in [09:00, 12:00) only: b1 starts at 12:00");
    assert.match(r.out, /\| ведучий 7 \| .* \| 1 PR \(#301\)/);
  });

  it("criterion «--ledger stays an optional override»: a line replaces the meta entry of its agentId and adds a lead confirmation", () => {
    const { dir, sub } = session();
    fs.writeFileSync(`${dir}/ledger.tsv`, ["#301\tf\tO\tr1\tтест", "#301\tc\tL", ""].join("\n"));
    const r = run(["batch", "--subagents", sub, "--ledger", `${dir}/ledger.tsv`, "--body", `${dir}/body.md`, "--prs", "#301", "--branches", "#301=b301", "--dry-run"], gh());
    assert.equal(r.code, 0, r.err);
    assert.match(r.out, /^\| #301 \| код \| 2 \| 4,5 \| .*a:S f:O s:O c:L r2: тест/);
  });
});

describe("PRC-02 b: wakes — lead turns per PR and per cause", () => {
  const T = (m, s = 0) => `2026-01-02T10:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}Z`;
  const user = (ts, content, extra = {}) => j({ type: "user", timestamp: ts, message: { role: "user", content }, ...extra });
  const result = (ts, text) => j({ type: "user", timestamp: ts, message: { role: "user", content: [{ type: "tool_result", tool_use_id: "t", content: text }] } });
  const lead = (ts, ctx, toolUse = false) =>
    j({
      type: "assistant",
      timestamp: ts,
      message: {
        id: `l-${ts}`,
        content: toolUse ? [{ type: "tool_use", id: "t", name: "X", input: {} }] : [{ type: "text", text: "ok" }],
        usage: { input_tokens: 0, cache_creation_input_tokens: ctx / 2, cache_read_input_tokens: ctx / 2, output_tokens: 1 },
      },
    });
  const note = (id, summary, more = "") => `<task-notification>\n<task-id>${id}</task-id>\n<status>completed</status>\n<summary>${summary}</summary>${more}\n</task-notification>`;
  const ghEvent = (kind, body) => `--- Notification 1 of 1 --- <wake reason="external-event"><event source="github" kind="${kind}" from="system">${body}</event></wake>`;
  const transcript = () =>
    [
      user(T(0), "старт", { origin: { kind: "human" } }), // owner, no PR
      lead(T(0, 5), 100_000, true),
      result(T(0, 6), "done"),
      user(T(0, 7), note("a00000000000000a1", 'Agent "late" finished')), // injected mid-turn: not a turn
      lead(T(0, 8), 120_000),
      user(T(1), "Another Claude session sent a message:\n<agent-message from=\"a1\">report</agent-message>", { origin: { kind: "peer", from: "a1" }, isMeta: true }),
      user(T(1, 1), note("bq1w2e3r4", 'Background command "Wait for CI on PR 302" completed (exit code 0)')), // queued: same turn
      lead(T(1, 2), 200_000),
      user(T(2), note("wq1w2e3r4", 'Dynamic workflow "fix and confirm" completed', '<result>{"f":{"pr":304,"head":"x"}}</result>'), { origin: { kind: "task-notification" } }),
      lead(T(2, 1), 300_000),
      user(T(3), note("bq1w2e3r5", 'Background command "Wait for CI on PR 302" completed (exit code 0)')),
      lead(T(3, 1), 200_000),
      user(T(4), "<task-notification>\n<task-type>queued-remote-notifications</task-type>\n<status>pending</status>\n<summary>1 unread notification (GitHub activity on a subscribed PR: 1)</summary>\n</task-notification>"),
      lead(T(4, 1), 100_000, true),
      result(T(4, 2), ghEvent("check_run.completed", '{"check":"web","pr":"o/r#301"}')),
      lead(T(4, 3), 110_000),
      user(T(5), "<task-notification>\n<task-type>queued-remote-notifications</task-type>\n<status>pending</status>\n<summary>1 unread notification (GitHub activity on a subscribed PR: 1)</summary>\n</task-notification>"),
      lead(T(5, 1), 100_000, true),
      result(T(5, 2), ghEvent("pull_request.closed", '{"outcome":"merged","pr":"o/r#301"}')),
      lead(T(5, 3), 100_000),
      user(T(6), "Stop hook feedback:\nanswer in Ukrainian", { isMeta: true }),
      lead(T(6, 1), 100_000),
      user(T(7), note("a00000000000000b2", 'Agent "review-pr #305" finished')),
      lead(T(7, 1), 100_000),
      j({ type: "user", isSidechain: true, timestamp: T(8), message: { content: "agent side" } }),
      user(T(9), "що з #301?", { origin: { kind: "human" } }),
      lead(T(9, 1), 100_000),
    ].join("\n");

  it("criterion «causes»: agent report, workflow result, background command, GitHub event, merge, owner message, platform reminder", () => {
    const turns = leadTurns(transcript(), { agentPr: (id) => ({ a1: "#301" })[id] });
    assert.deepEqual(
      turns.map((t) => [t.cause, t.pr ?? "—", t.context]),
      [
        ["owner", "—", 100_000],
        ["agent", "#301", 200_000],
        ["workflow", "#304", 300_000],
        ["background", "#302", 200_000],
        ["github", "#301", 100_000],
        ["merge", "#301", 100_000],
        ["platform", "—", 100_000],
        ["agent", "#305", 100_000],
        ["owner", "#301", 100_000],
      ],
    );
  });

  it("criterion «one row per PR and a total line»: counts per cause and the average context of the first call of a turn", () => {
    const turns = leadTurns(transcript(), { agentPr: (id) => ({ a1: "#301" })[id] });
    const table = wakesTable(turns);
    assert.match(table[0], /^\| PR \| Ходів ведучого \| Звіт агента \| Workflow \| Фонова команда \| GitHub \| Злиття \| Власник \| Платформа \| Сер\. контекст ходу, тис\. \|$/);
    assert.deepEqual(table.slice(2), [
      "| #301 | 4 | 1 | 0 | 0 | 1 | 1 | 1 | 0 | 125 |",
      "| #302 | 1 | 0 | 0 | 1 | 0 | 0 | 0 | 0 | 200 |",
      "| #304 | 1 | 0 | 1 | 0 | 0 | 0 | 0 | 0 | 300 |",
      "| #305 | 1 | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 100 |",
      "| — | 2 | 0 | 0 | 0 | 0 | 0 | 1 | 1 | 100 |",
      "| **Разом** | 9 | 2 | 1 | 1 | 1 | 1 | 2 | 1 | 144 |",
    ]);
  });

  it("criterion «--since/--until»: only turns that start inside the window", () => {
    const turns = leadTurns(transcript(), { since: T(2), until: T(6) });
    assert.deepEqual(turns.map((t) => t.cause), ["workflow", "background", "github", "merge"]);
  });

  it("criterion «coord»: every turn keeps the ids of its model calls; the day's cost goes per mille to the turn's PR and cause", () => {
    const turns = leadTurns(transcript(), { agentPr: (id) => ({ a1: "#301" })[id] });
    assert.deepEqual(turns[0].ids, [`l-${T(0, 5)}`, `l-${T(0, 8)}`], "a turn owns every call until the lead is idle again");
    const cost = new Map(turns.flatMap((t) => t.ids).map((id) => [id, 1]));
    cost.set("not-in-a-turn", 1);
    const c = coordOf(turns, cost);
    // 12 calls + 1 outside a turn: #301 6, «—» 4 (the owner's start 2, the reminder, the stray call), #302, #304, #305 1 each → of 13
    assert.deepEqual(c.pr, { "#301": 461, [NO_PR]: 308, "#302": 77, "#304": 77, "#305": 77 });
    assert.equal(Object.values(c.cause).reduce((a, b) => a + b, 0), 1000);
    assert.ok(c.cause.platform > 0 && c.cause.owner > 0 && c.cause.github > 0);
    assert.equal(coordOf(turns, new Map()), null, "a day without cost has no coord");
    assert.ok(validCoord(c));
  });

  it("criterion «coord is public data»: only #N or «—», known causes, whole per mille adding up to 1000", () => {
    const good = { pr: { "#1": 600, "—": 400 }, cause: { agent: 1000 } };
    assert.ok(validCoord(good));
    for (const bad of [
      { pr: { "#1": 600, "—": 300 }, cause: { agent: 1000 } },
      { pr: { "PR 1": 1000 }, cause: { agent: 1000 } },
      { pr: { "#1": 1000 }, cause: { "секрет": 1000 } },
      { pr: { "#1": 999.5, "—": 0.5 }, cause: { agent: 1000 } },
      { ...good, note: "x" },
      { pr: good.pr },
    ])
      assert.equal(validCoord(bad), false, JSON.stringify(bad));
    const day = (coord) => leadDayRecord("2026-12-16", [{ model: "opus", at: 0, usage: { input_tokens: 1, output_tokens: 1 } }], null, coord);
    assert.deepEqual(day(good).coord, good);
    assert.equal(day({ pr: { x: 1000 }, cause: {} }).coord, undefined, "an invalid coord is not stored");
    const corr = (record) => ({ kind: "correction", target: "lead-day 2026-12-16", rev: 1, reason: "retro-step-split", record });
    assert.deepEqual(correctionErrors(corr(day(good))), []);
    assert.match(correctionErrors(corr({ ...day(null), coord: { pr: { x: 1000 } } })).join(), /record\.coord/);
    const line = (coord) => JSON.stringify({ ...day(null), coord });
    assert.deepEqual(recordsErrors(line(good)), []);
    assert.match(recordsErrors(line({ pr: { "#1": 10 }, cause: { agent: 1000 } })).join(), /coord is lead-day only/);
  });

  it("CLI lead-day: the record carries coord, the PRs of agent reports read from the subagents dir", () => {
    const { dir } = session();
    fs.writeFileSync(`${dir}/lead.jsonl`, transcript());
    const r = run(["lead-day", `${dir}/lead.jsonl`, "--date", "2026-01-02"]);
    assert.equal(r.code, 0, r.err);
    const rec = JSON.parse(r.out);
    assert.ok(validCoord(rec.coord));
    assert.ok(rec.coord.pr["#301"] > rec.coord.pr["#305"], "#301 has the agent report (a1 → #301) and the GitHub events");
    assert.equal(run(["lead-day", `${dir}/lead.jsonl`, "--date", "2026-01-02", "--subagents", `${dir}/nope`]).code, 1);
  });

  it("CLI wakes: reads the PRs of agent reports from the subagents dir next to the transcript", () => {
    const { dir } = session();
    fs.writeFileSync(`${dir}/lead.jsonl`, transcript());
    const r = run(["wakes", `${dir}/lead.jsonl`, "--since", T(1), "--until", T(2)]);
    assert.equal(r.code, 0, r.err);
    assert.match(r.out, /\n\| #301 \| 1 \| 1 \| 0 \| 0 \| 0 \| 0 \| 0 \| 0 \| 200 \|\n/);
    assert.match(r.out, /\| \*\*Разом 2026-01-02T10:01:00Z – 2026-01-02T10:02:00Z\*\* \| 1 \|/);
    const none = run(["wakes", `${dir}/lead.jsonl`, "--since", "2030-01-01T00:00:00Z"]);
    assert.equal(none.code, 0);
    assert.match(none.err, /no lead turns/);
    assert.equal(run(["wakes"]).code, 1);
  });

  it("classify and githubEvents read the platform's notification formats", () => {
    assert.equal(classify({ message: { content: "<task-notification>\n<status>stopped</status>\n<summary>The container was restarted</summary>\n</task-notification>" } }).cause, "platform");
    assert.equal(classify({ isCompactSummary: true, message: { content: "This session is being continued from a previous conversation" } }).cause, "platform");
    assert.equal(classify({ message: { content: note("bq1w2e3r6", 'Background command "gh api -X PUT repos/o/r/pulls/301/merge" completed (exit code 0)') } }).cause, "merge");
    assert.deepEqual(githubEvents(ghEvent("pull_request.closed", '{"outcome":"closed","pr":"o/r#9"}')), [{ kind: "pull_request.closed", pr: "#9", merged: false }]);
  });
});

describe("PRC-02 a: a number that is not a PR (review-pr #910)", () => {
  it("criterion «batch without a ledger»: an issue number in a description («Migrate #180 …») is a warning, the other PRs still get rows", () => {
    const { dir, sub } = session();
    fs.writeFileSync(`${sub}/agent-i1.meta.json`, j({ agentType: "general-purpose", description: "Migrate #180 and batch rows", model: "sonnet", finished: true }));
    fs.writeFileSync(`${sub}/agent-i1.jsonl`, [brief("migrate", "2026-01-02T16:00:00Z"), msg("m-i1", SONNET, "2026-01-02T16:01:00Z", 1000, 10)].join("\n"));
    const fake = gh();
    const r = run(["batch", "--subagents", sub, "--body", `${dir}/body.md`, "--since", "2026-01-02T00:00:00Z", "--types", "#303=процес", "--branches", "#303=b303"], (args) => {
      if (args[1].endsWith("/pulls/180")) throw new Error("HTTP 404: Not Found");
      return fake(args);
    });
    assert.equal(r.code, 0, r.err);
    assert.deepEqual(r.out.split("\n").filter((l) => l.startsWith("| #")).map((l) => l.split(" | ")[0]), ["| #301", "| #302", "| #303", "| #304"]);
    assert.match(r.err, /warning: #180: GitHub has no pull request with this number/);
  });
});
