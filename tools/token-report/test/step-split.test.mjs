// Створено: 2026-12-11
// Per-step split of a session's cost into categories (owner, 2026-12-11, docs/decisions/log/2026-12-11-session-step-split.md).
// One test per rule of the algorithm. Synthetic transcripts only; no network, no model call.
// Run: node --test 'tools/token-report/**/*.test.mjs'
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { limitWeeks, tokenShares } from "../dashboard-b.mjs";
import { main } from "../lib.mjs";
import { addToBodyTable, cleanRecord, cloudSessionRecord, defectPrs, keepCategory, localSessionRecords, parseCategoryOverrides, recordsInText, withCategory } from "../owner.mjs";
import { renderView } from "../records.mjs";
import { classifySteps, pathCategory, percents, readSteps, splitSession, stepKinds } from "../steps.mjs";
import { OPUS } from "./ids.mjs";

const PRICES = JSON.parse(fs.readFileSync(new URL("../prices.json", import.meta.url), "utf8"));
const MARKER = "PROMPT-MARKER-5b1d";
const SID = "33333333-3333-4333-8333-333333333333";
const DAY = "2026-12-10";
const tool = (name, input, id = `${name}-${Math.random()}`) => ({ type: "tool_use", id, name, input });
const edit = (file) => tool("Edit", { file_path: file, old_string: MARKER, new_string: MARKER });
const bash = (command) => tool("Bash", { command, description: MARKER });
const skill = (name) => tool("Skill", { skill: name });
// one step = one assistant message; `out` is its output tokens (the weight when the usage differs)
let n = 0;
const step = (calls, { out = 1000, branch = "claude/task-x", side = false, at } = {}) => {
  n += 1;
  const time = at ?? `${DAY}T${String(8 + Math.floor(n / 60)).padStart(2, "0")}:${String(n % 60).padStart(2, "0")}:00Z`;
  return JSON.stringify({ type: "assistant", timestamp: time, gitBranch: branch, isSidechain: side, message: { id: `m${n}`, model: OPUS, role: "assistant", content: [{ type: "text", text: MARKER }, ...calls], usage: { input_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: out } } });
};
const recordsOf = (lines, opts = {}) => localSessionRecords(["t.jsonl"], SID, { date: DAY, prices: PRICES, readFile: () => lines.join("\n"), ...opts });
const splitOfLines = (lines, opts) => recordsOf(lines, opts)[0].split;

describe("step split: the category of one step", () => {
  it("«Розробка»: edits in apps/ or packages/ (code or tests), test and typecheck runs, a commit on a task branch", () => {
    for (const file of ["/work/Willowsum/apps/web/src/a.ts", "/work/Willowsum/packages/ui/src/b.test.tsx", "packages/api/x.ts"]) assert.deepEqual(splitOfLines([step([edit(file)])]), { Розробка: 100 }, file);
    for (const cmd of ["pnpm --filter web test", "pnpm -r typecheck", "npx vitest run", "tsc --noEmit", "node --test tools/x"]) assert.deepEqual(splitOfLines([step([bash(cmd)])]), { Розробка: 100 }, cmd);
    assert.deepEqual(splitOfLines([step([bash('git commit -m "x"')], { branch: "claude/task-x" })]), { Розробка: 100 });
    // a commit on main is not a task-branch commit: nothing known → the session default
    assert.deepEqual(splitOfLines([step([bash('git commit -m "x"')], { branch: "main" })]), { Вимоги: 100 });
  });
  it("«Вимоги»: edits in docs/requirements, design/, docs/decisions; running e2e or the app without code edits", () => {
    for (const file of ["/w/Willowsum/docs/requirements/bud/BUD-03.md", "design/board.md", "docs/decisions/log/x.md"]) assert.equal(stepKinds(readSteps([JSON.parse(step([edit(file)]))])[0]).join(), "Вимоги", file);
    for (const cmd of ["pnpm test:e2e", "npx playwright test", "pnpm dev", "pnpm --filter web start"]) assert.equal(stepKinds(readSteps([JSON.parse(step([bash(cmd)]))])[0]).join(), "Вимоги", cmd);
    // e2e together with a code edit in the same step is not an inspection
    assert.equal(stepKinds(readSteps([JSON.parse(step([edit("apps/web/a.ts"), bash("pnpm test:e2e")]))])[0]).join(), "Розробка");
  });
  it("«Процеси»: edits in .claude/, AGENTS.md, tools/, .github/", () => {
    for (const file of [".claude/skills/x/SKILL.md", "/w/Willowsum/AGENTS.md", "tools/token-report/lib.mjs", ".github/workflows/ci.yml"]) assert.deepEqual(splitOfLines([step([edit(file)])]), { Процеси: 100 }, file);
    assert.equal(pathCategory("docs/plans/wave-1.md"), null, "docs outside requirements and decisions is no category");
  });
  it("«Дефекти»: a session tied to a defect PR of the journal (offline), or a step that runs investigate-ci-failure", () => {
    const lines = [step([bash("gh api repos/o/r/pulls/777")]), step([edit("apps/web/a.ts")]), step([edit("docs/requirements/x.md")])];
    assert.deepEqual(splitOfLines(lines, { defects: new Set([777]) }), { Дефекти: 67, Вимоги: 33 });
    assert.deepEqual(splitOfLines(lines, { defects: new Set([1]) }), { Розробка: 67, Вимоги: 33 }, "a PR that the journal does not know as a defect: no tie");
    assert.deepEqual(splitOfLines([step([skill("investigate-ci-failure")])]), { Дефекти: 100 });
    assert.deepEqual([...defectPrs([{ kind: "pr", pr: 5, work: "дефект" }, { kind: "pr", pr: 6, work: "робота" }, { kind: "lead-day" }])], [5]);
  });
  it("several kinds in one step: the step's cost is split evenly among them", () => {
    assert.deepEqual(splitOfLines([step([edit("apps/web/a.ts"), edit("docs/requirements/x.md"), edit("tools/y.mjs")])]), { Розробка: 34, Вимоги: 33, Процеси: 33 });
    assert.deepEqual(splitOfLines([step([edit("apps/web/a.ts"), edit("tools/y.mjs")])]), { Розробка: 50, Процеси: 50 });
  });
  it("the weight of a step is its cost from the usage: a bigger step counts more, USD by the price table", () => {
    assert.deepEqual(splitOfLines([step([edit("apps/web/a.ts")], { out: 3000 }), step([edit("tools/y.mjs")], { out: 1000 })]), { Розробка: 75, Процеси: 25 });
    // cache read is cheaper than output: the cost, not the token count, decides
    const cheap = JSON.parse(step([edit("apps/a.ts")]));
    cheap.message.usage = { input_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 1_000_000, output_tokens: 0 };
    const dear = JSON.parse(step([edit("tools/y.mjs")], { out: 100_000 }));
    const sp = splitOfLines([JSON.stringify(cheap), JSON.stringify(dear)]);
    assert.ok(sp.Процеси > sp.Розробка, JSON.stringify(sp));
  });
  it("percents add up to 100 and leave out an empty category", () => {
    assert.deepEqual(percents({ a: 1, b: 1, c: 1 }), { a: 34, b: 33, c: 33 });
    assert.equal(percents({ a: 0 }), null);
  });
});

describe("step split: steps with no kind", () => {
  const dev = () => step([edit("apps/web/a.ts")]);
  const req = () => step([edit("docs/requirements/x.md")]);
  const none = () => step([tool("Read", { file_path: "x.md" })]);
  it("take the category of the nearest classified step before them", () => {
    assert.deepEqual(splitOfLines([dev(), none(), none(), req()]), { Розробка: 75, Вимоги: 25 });
  });
  it("take the next one when there is none before", () => {
    assert.deepEqual(splitOfLines([none(), none(), req(), dev()]), { Вимоги: 75, Розробка: 25 });
  });
  it("a session with none classified is «Вимоги» (owner) — and «Ведучий» for the lead", () => {
    assert.deepEqual(splitOfLines([none(), none()]), { Вимоги: 100 });
    const st = readSteps([JSON.parse(none())]);
    assert.deepEqual(splitSession(st, { mode: "owner", prices: PRICES }), { Вимоги: 100 });
    assert.deepEqual(splitSession(st, { mode: "lead", prices: PRICES }), { Ведучий: 100 });
  });
  it("the order is by time, not by file order", () => {
    const early = step([edit("apps/web/a.ts")], { at: `${DAY}T01:00:00Z` });
    const late = step([edit("tools/y.mjs")], { at: `${DAY}T23:00:00Z` });
    const mid = step([tool("Grep", { pattern: "x" })], { at: `${DAY}T02:00:00Z` });
    assert.deepEqual(splitOfLines([late, mid, early]), { Розробка: 67, Процеси: 33 });
  });
  it("a message streamed over several records is one step: calls merged, the last usage once", () => {
    const a = JSON.parse(step([edit("apps/web/a.ts")]));
    const b = JSON.parse(step([edit("tools/y.mjs")]));
    b.message.id = a.message.id;
    assert.equal(readSteps([a, b]).length, 1);
    assert.deepEqual(splitOfLines([JSON.stringify(a), JSON.stringify(b)]), { Розробка: 50, Процеси: 50 });
  });
});

describe("step split: the lead", () => {
  const leadSplit = (lines) => splitSession(readSteps(lines.map((l) => JSON.parse(l)), { skipSidechain: true }), { mode: "lead", prices: PRICES });
  it("all coordination is «Ведучий», even a step that names a PR (agent start, review, merge, CI, #179/#180, messages)", () => {
    const lines = [
      step([tool("Agent", { description: "review PR #1501", prompt: `PR #1501 ${MARKER}` })]),
      step([bash("gh api repos/minakovval/Willowsum/pulls/1501/reviews")]),
      step([bash("node tools/pr-rules/automerge.mjs 1501")]),
      step([bash("gh api repos/minakovval/Willowsum/commits/abc/check-runs")]),
      step([bash("gh api -X PATCH repos/minakovval/Willowsum/issues/180 -F body=@b.md")]),
      step([tool("SendMessage", { to: "agent", message: "go" })]),
      step([bash("pnpm test"), bash('git commit -m "x"')]),
    ];
    assert.deepEqual(leadSplit(lines), { Ведучий: 100 });
  });
  it("only the lead's own file edits take the file category", () => {
    const lines = [step([bash("gh api repos/o/r/pulls/9")]), step([edit(".claude/skills/pr-pipeline/SKILL.md")]), step([tool("Agent", { prompt: "x" })]), step([bash("gh api x")])];
    assert.deepEqual(leadSplit(lines), { Ведучий: 75, Процеси: 25 });
  });
  it("the lead-day record gets the split (lead-day command) and the dashboard puts «Ведучий» in overhead, the rest by category", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "split-"));
    fs.writeFileSync(`${dir}/lead.jsonl`, [step([bash("gh api x")]), step([edit("docs/requirements/a.md")])].join("\n"));
    const out = [];
    assert.equal(main(["lead-day", `${dir}/lead.jsonl`, "--date", DAY], { stdout: (s) => out.push(s), stderr: () => {}, gh: () => assert.fail("no gh") }), 0);
    const rec = JSON.parse(out[0]);
    assert.deepEqual(rec.split, { Ведучий: 50, Вимоги: 50 });
    const weeks = limitWeeks([{ date: DAY, resetAt: "2026-12-13T10:00:00Z", at: `${DAY}T10:00:00Z`, weeklyUsedPct: 1, projectTokens: 1 }]);
    const s = tokenShares([{ ...rec, tokens: [{ model: "opus", input: 0, cacheWrite: 0, cacheRead: 0, output: 1000 }] }], weeks).weeks[0];
    assert.deepEqual([s.overhead, s.requirements, s.lead, s.total], [500, 500, 1000, 1000]);
  });
});

describe("step split: the record, #180 and the override", () => {
  const lines = () => [step([edit("docs/requirements/x.md")], { out: 6000 }), step([edit("apps/web/a.ts")], { out: 3000 }), step([edit("tools/y.mjs")], { out: 1000 })];
  it("the record keeps the shares; `category` is the biggest; the #180 row shows «Вимоги 60 %, Розробка 30 %, Процеси 10 %»", () => {
    const [r] = recordsOf(lines());
    assert.deepEqual(r.split, { Вимоги: 60, Розробка: 30, Процеси: 10 });
    assert.equal(r.category, "Вимоги");
    const row = addToBodyTable("x\n", [r]).body.split("\n").find((l) => l.includes(`| ${SID} |`));
    assert.match(row, /\| Вимоги 60 %, Розробка 30 %, Процеси 10 % \|$/);
    assert.match(renderView([r], PRICES).join("\n"), /Вимоги 60 %, Розробка 30 %, Процеси 10 %/);
    assert.deepEqual(cleanRecord(r).split, r.split, "survives the comment round trip");
    assert.deepEqual(recordsInText(JSON.stringify(r))[0].split, r.split);
  });
  it("a split that does not add up to 100 or names an unknown category is dropped on reading", () => {
    const [r] = recordsOf(lines());
    assert.equal(cleanRecord({ ...r, split: { Вимоги: 50 } }).split, undefined);
    assert.equal(cleanRecord({ ...r, split: { "хакнуто | x": 100 } }).split, undefined);
    assert.equal(cleanRecord({ ...r, split: { Вимоги: 99.5, Розробка: 0.5 } }).split, undefined);
  });
  it("no prompt text, tool output, command, path or branch is stored: the record, the comment and the row hold only numbers and categories", () => {
    const [r] = recordsOf([step([edit(`/home/${MARKER}/Willowsum/apps/${MARKER}.ts`), bash(`echo ${MARKER}`)], { branch: "claude/task-x" })]);
    assert.ok(!JSON.stringify(r).includes(MARKER), JSON.stringify(r));
    assert.ok(!addToBodyTable("x\n", [r]).body.includes(MARKER));
  });
  it("the dashboard sums the cost of a session by its shares", () => {
    const [r] = recordsOf(lines());
    const weeks = limitWeeks([{ date: DAY, resetAt: "2026-12-13T10:00:00Z", at: `${DAY}T10:00:00Z`, weeklyUsedPct: 1, projectTokens: 1 }]);
    const s = tokenShares([{ ...r, tokens: [{ model: "opus", input: 0, cacheWrite: 0, cacheRead: 0, output: 1000 }] }], weeks).weeks[0];
    assert.deepEqual([s.requirements, s.work, s.overhead, s.owner, s.total], [600, 300, 100, 1000, 1000]);
  });
  it("a hand-set override (one category or a split) wins and survives a re-import of the automatic record", () => {
    const auto = recordsOf(lines())[0];
    assert.deepEqual(parseCategoryOverrides(`${SID}=Вимоги:50+Розробка:50,s2=дефект`), { [SID]: { split: { Вимоги: 50, Розробка: 50 } }, s2: "дефект" });
    const [hand] = withCategory([auto], parseCategoryOverrides(`${SID}=Вимоги:50+Розробка:50`));
    assert.deepEqual([hand.split, hand.manual, hand.category], [{ Вимоги: 50, Розробка: 50 }, true, "Вимоги"]);
    // journal: the automatic record read again (new totals) does not take the hand-set split
    const again = { ...auto, tokens: [{ ...auto.tokens[0], output: 99_999 }] };
    const kept = keepCategory(cleanRecord(again), cleanRecord(hand));
    assert.deepEqual([kept.split, kept.manual, kept.tokens[0].output], [{ Вимоги: 50, Розробка: 50 }, true, 99_999]);
    assert.deepEqual(keepCategory(cleanRecord(again), cleanRecord(hand), true).split, again.split, "naming a category now wins");
    // a hand-set single «Вимоги» is not the default: an automatic record does not replace it either
    const [plain] = withCategory([auto], { [SID]: "Вимоги" });
    assert.equal(keepCategory(cleanRecord(again), cleanRecord(plain)).split, undefined);
    // #180 table
    const body = addToBodyTable("x\n", [cleanRecord(hand)]).body;
    assert.match(body, /Вимоги 50 %, Розробка 50 % \(вручну\) \|/);
    const re = addToBodyTable(body, [cleanRecord(again)]);
    assert.match(re.body, /Вимоги 50 %, Розробка 50 % \(вручну\) \|/);
    assert.equal(re.body.split("\n").filter((l) => l.includes(`| ${SID} |`) && !l.includes("разом")).length, 1);
    const plainBody = addToBodyTable("x\n", [cleanRecord(plain)]).body;
    assert.match(addToBodyTable(plainBody, [cleanRecord(again)]).body, /\| Вимоги \(вручну\) \|/);
  });
  it("owner-import --category with a split, then a re-import of the automatic comment, keeps the split", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "split-"));
    const j = path.join(dir, "t.jsonl");
    const c = path.join(dir, "c.json");
    const [auto] = recordsOf(lines());
    fs.writeFileSync(c, JSON.stringify([[{ user: { login: "minakovval" }, author_association: "OWNER", body: JSON.stringify(auto) }]]));
    const run = (extra) => main(["owner-import", "--comments", c, "--jsonl", j, ...extra], { stdout: () => {}, stderr: () => {}, gh: () => assert.fail("no gh") });
    assert.equal(run([]), 0);
    assert.deepEqual(JSON.parse(fs.readFileSync(j, "utf8")).split, auto.split);
    assert.equal(run(["--category", `${SID}=Розробка:70+Процеси:30`]), 0);
    assert.deepEqual(JSON.parse(fs.readFileSync(j, "utf8")).split, { Розробка: 70, Процеси: 30 });
    assert.equal(run([]), 0);
    const kept = JSON.parse(fs.readFileSync(j, "utf8"));
    assert.deepEqual([kept.split, kept.manual], [{ Розробка: 70, Процеси: 30 }, true]);
    assert.equal(fs.readFileSync(j, "utf8").trim().split("\n").length, 1);
  });
  it("a split that is malformed is refused", () => {
    for (const bad of ["a=Вимоги:60+Розробка:30", "a=Вимоги:60+Вимоги:40", "a=Вимоги:x+Розробка:100", "a=Хакнуто:100"]) assert.throws(() => parseCategoryOverrides(bad), /split|must be one of|--category/, bad);
  });
});

describe("step split: cloud sessions", () => {
  const snap = { id: "cloud-1", title: "Willowsum x", updated_at: `${DAY}T12:00:00Z`, ccr: undefined };
  const json = (events) => ({ ...snap, usage: { cache_read_tokens: 10, output_tokens: 10, cost_usd: 1.5 }, ...(events ? { events } : {}) });
  it("per-step usage from the assistant events; no events → no split (one category)", () => {
    const events = [step([edit("apps/web/a.ts")], { out: 1000 }), step([edit("tools/y.mjs")], { out: 3000 })].map((l) => JSON.parse(l));
    const r = cloudSessionRecord(json(events), "f", DAY, { prices: PRICES });
    assert.deepEqual(r.split, { Процеси: 75, Розробка: 25 });
    assert.equal(r.usd, 1.5);
    assert.equal(r.category, "Процеси");
    const bare = cloudSessionRecord(json(), "f", DAY, { prices: PRICES });
    assert.equal(bare.split, undefined);
    assert.equal(bare.category, "Вимоги");
    assert.ok(!JSON.stringify(r).includes(MARKER));
  });
});
