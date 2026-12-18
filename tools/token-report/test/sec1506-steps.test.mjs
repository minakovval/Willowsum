// Створено: 2026-12-11
// Security review of PR #1506 (PRC-02, per-step split): append-only journal (#1502), bounded parsing, a stored split
// holds only known categories and whole percents. Synthetic transcripts only; no network.
// Run: node --test 'tools/token-report/**/*.test.mjs'
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { main } from "../lib.mjs";
import { categoryCell, cleanRecord, localSessionRecords, parseCategoryCell } from "../owner.mjs";
import { effectiveSplit, leadDayRecord } from "../records.mjs";
import { readSteps, splitSession, stepKinds } from "../steps.mjs";

const SID = "44444444-4444-4444-8444-444444444444";
const DAY = "2026-12-10";
const line = (i, calls, out = 1000) =>
  JSON.stringify({ type: "assistant", timestamp: `${DAY}T0${i}:00:00Z`, gitBranch: "claude/x", message: { id: `m${i}`, model: "claude-opus-4-1", content: calls, usage: { input_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: out } } });
const edit = (i, file) => ({ type: "tool_use", id: `t${i}`, name: "Edit", input: { file_path: file } });
const PRICES = JSON.parse(fs.readFileSync(new URL("../prices.json", import.meta.url), "utf8"));
const quiet = { stdout: () => {}, stderr: () => {}, gh: () => assert.fail("no network") };

describe("sec1506: journal stays append-only", () => {
  it("re-running owner-day with the same totals does not rewrite a committed line that has no split (fails before the patch)", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sec1506-"));
    const loc = path.join(dir, "proj");
    fs.mkdirSync(loc);
    fs.writeFileSync(path.join(loc, `${SID}.jsonl`), [line(1, [edit(1, "apps/web/a.ts")]), line(2, [edit(2, "docs/requirements/x.md")])].join("\n"));
    const j = path.join(dir, "t.jsonl");
    assert.equal(main(["owner-day", "--date", DAY, "--local", loc, "--jsonl", j], quiet), 0);
    const committed = JSON.parse(fs.readFileSync(j, "utf8"));
    delete committed.split;
    committed.category = "Вимоги";
    const base = `${JSON.stringify(committed)}\n`;
    fs.writeFileSync(j, base);
    assert.equal(main(["owner-day", "--date", DAY, "--local", loc, "--jsonl", j], quiet), 0);
    assert.equal(fs.readFileSync(j, "utf8"), base);
    // naming a split by hand still updates the line, as before
    assert.equal(main(["owner-day", "--date", DAY, "--local", loc, "--jsonl", j, "--category", `${SID}=Розробка:70+Процеси:30`], quiet), 0);
    assert.deepEqual(JSON.parse(fs.readFileSync(j, "utf8")).split, { Розробка: 70, Процеси: 30 });
  });
});

describe("sec1506: a stored or shown split holds only known categories and whole percents", () => {
  it("the lead-day record drops a split that is not whole percents of known categories adding up to 100 (fails before the patch)", () => {
    for (const bad of [{ Процеси: 150 }, { "/home/someone/x": 100 }, { Ведучий: 50 }, { Ведучий: 99.5, Процеси: 0.5 }]) assert.equal(leadDayRecord(DAY, [], bad).split, undefined, JSON.stringify(bad));
    assert.deepEqual(leadDayRecord(DAY, [], { Ведучий: 75, Процеси: 25 }).split, { Ведучий: 75, Процеси: 25 });
  });
  it("a malformed usage field weighs nothing: no share above 100 (fails before the patch)", () => {
    const rec = (i, file, out) => JSON.parse(line(i, [edit(i, file)], out));
    const split = splitSession(readSteps([rec(1, "tools/pr-rules/a.mjs", 3000), rec(2, "apps/web/b.ts", -1000), rec(3, "apps/web/c.ts", "100")]), { mode: "lead" });
    assert.deepEqual(split, { "Перевірки процесу й CI": 100 });
  });
  it("the dashboard and the view ignore a journal split with unknown keys or a wrong sum", () => {
    assert.deepEqual(effectiveSplit({ category: "Вимоги", split: { "x | y": 100 } }), { Вимоги: 100 });
    assert.deepEqual(effectiveSplit({ category: "Вимоги", split: { Розробка: 1000 } }), { Вимоги: 100 });
  });
  it("the #180 cell never shows a split that is not clean, and `manual` is only the value true", () => {
    assert.ok(!categoryCell({ category: "Вимоги", split: { "x | y": 100 } }).includes("x | y"));
    const [r] = localSessionRecords(["t"], SID, { date: DAY, prices: PRICES, readFile: () => line(1, [edit(1, "apps/a.ts")]) });
    assert.equal(cleanRecord({ ...r, manual: "x" }).manual, undefined);
  });
});

describe("sec1506: bounded parsing", () => {
  it("a long «Категорія» cell is parsed in linear time (fails before the patch: cubic backtracking)", () => {
    const t0 = performance.now();
    parseCategoryCell(`a${" ".repeat(1_500)}1x%`);
    parseCategoryCell(`${"Вимоги 1 %, ".repeat(5_000)}`);
    assert.ok(performance.now() - t0 < 500);
    assert.deepEqual(parseCategoryCell("Вимоги 60 %, Розробка 40 % (вручну)"), { category: "Вимоги", split: { Вимоги: 60, Розробка: 40 }, manual: true });
  });
  it("a long one-line command is classified in bounded time", () => {
    const cmd = "npm ".repeat(25_000);
    const t0 = performance.now();
    stepKinds(readSteps([{ message: { id: "x", usage: { output_tokens: 1 }, content: [{ type: "tool_use", name: "Bash", input: { command: cmd } }] } }])[0]);
    assert.ok(performance.now() - t0 < 500);
  });
});
