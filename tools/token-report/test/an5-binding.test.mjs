// Створено: 2026-12-17
// Мікрорелиз dev-analytics, A4 (АН-5): запуск агента однозначно прив'язаний до PR і ролі — рядки брифу `Роль:`, `PR: #N`,
// `Гілка:` (автор до PR); окрема роль синхронізації (`y`); запуск без прив'язки — помилка, а не попередження;
// `rounds` рахує лише виправлення (синхронізація не коло).
// Synthetic session in a temp dir; `gh` is a fake. Run: node --test 'tools/token-report/**/*.test.mjs'
import assert from "node:assert/strict";
import fs from "node:fs";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { main } from "../lib.mjs";
import { bindingOf, readAgents, roleOf } from "../meta.mjs";
import { SONNET } from "./ids.mjs";

const j = (o) => JSON.stringify(o);
const fsx = { list: (d) => fs.readdirSync(d), readFile: (p) => fs.readFileSync(p, "utf8"), exists: (p) => fs.existsSync(p) };
const T = (m) => `2026-01-02T10:${String(m).padStart(2, "0")}:00Z`;
const body = fs.readFileSync(fileURLToPath(new URL("fixtures/body180.md", import.meta.url)), "utf8");
const runs = fs.readFileSync(fileURLToPath(new URL("fixtures/runs.json", import.meta.url)), "utf8");

/** A session whose agents are `[id, description, briefText]`; every agent has one call in the window. */
function session(agents) {
  const dir = fs.mkdtempSync(`${process.env.TMPDIR ?? "/tmp"}/an5-`);
  const sub = `${dir}/lead/subagents`;
  fs.mkdirSync(sub, { recursive: true });
  agents.forEach(([id, description, text], i) => {
    fs.writeFileSync(`${sub}/agent-${id}.meta.json`, j({ agentType: "general-purpose", description, model: "sonnet", finished: true }));
    const call = { type: "assistant", timestamp: T(i), message: { id: `m-${id}`, model: SONNET, usage: { input_tokens: 1, cache_creation_input_tokens: 1, cache_read_input_tokens: 1_000_000, output_tokens: 1 } } };
    fs.writeFileSync(`${sub}/agent-${id}.jsonl`, [j({ type: "user", timestamp: T(i), message: { role: "user", content: text } }), j(call)].join("\n"));
  });
  fs.writeFileSync(`${dir}/body.md`, body);
  return { dir, sub };
}

function batch(dir, sub, extra = []) {
  const out = [];
  const err = [];
  const code = main(["batch", "--subagents", sub, "--body", `${dir}/body.md`, "--since", "2026-01-02T00:00:00Z", "--dry-run", ...extra], {
    stdout: (s) => out.push(s),
    stderr: (s) => err.push(s),
    gh: () => runs,
  });
  return { code, out: out.join("\n"), err: err.join("\n") };
}

describe("АН-5: запуск прив'язаний до PR і ролі", () => {
  it("criterion «рядки брифу»: `Роль:` і `PR: #N` / `Гілка:` читаються; невідома роль — помилка", () => {
    assert.deepEqual(bindingOf("Роль: виправлення\nPR: #512\n"), { role: "f", pr: "#512" });
    assert.deepEqual(bindingOf("- Роль: `author`\n- Гілка: `claude/x-a4`"), { role: "a", branch: "claude/x-a4" });
    assert.deepEqual(bindingOf("a PR: #5 inside a sentence"), {}, "the line must start with the key");
    assert.throws(() => bindingOf("Роль: мрія"), /role must be one of/);
  });

  it("criterion «рядки брифу переважають»: опис «Fix #1» і рядки брифу — перемагають рядки; гілка автора до PR", () => {
    const { sub } = session([
      ["b1", "Fix #1 something", "Роль: рецензія\nPR: #512\nsee PR #250"],
      ["b2", "Author CMP-99", "Роль: автор\nГілка: claude/x-cmp99"],
    ]);
    const by = Object.fromEntries(readAgents(sub, fsx).map((a) => [a.agentId, a]));
    assert.deepEqual([by.b1.pr, by.b1.role], ["#512", "r"]);
    assert.deepEqual([by.b2.pr, by.b2.branch, by.b2.role], [undefined, "claude/x-cmp99", "a"]);
  });

  it("criterion «окрема роль синхронізації»: Роль: синхронізація → y; опис «sync» → y; «Fix … sync» лишається виправленням", () => {
    assert.equal(roleOf({ description: "Sync PR 7 with main" }), "y");
    assert.equal(roleOf({ description: "Fix #7 and sync" }), "f");
    const { sub } = session([["s1", "x", "Роль: синхронізація\nPR: #7"]]);
    assert.equal(readAgents(sub, fsx)[0].role, "y");
  });

  it("criterion «запуск без прив'язки — помилка»: агент вікна без PR у брифі зупиняє batch (код 2, без запису в тіло)", () => {
    const { dir, sub } = session([
      ["a1", "Author", "Роль: автор\nPR: #301"],
      ["x1", "find samples", "search the web"],
    ]);
    const r = batch(dir, sub, ["--branches", "#301=b301"]);
    assert.notEqual(r.code, 0);
    assert.match(r.err, /agent x1 «find samples»: the brief has no «PR: #N»/);
    assert.doesNotMatch(r.err, /^warning: agent x1/m, "an error, not a warning");
  });

  it("criterion «запуск без прив'язки, названий у --ledger»: рядок ledger за agentId знімає помилку", () => {
    const { dir, sub } = session([
      ["a1", "Author", "Роль: автор\nPR: #301"],
      ["x1", "find samples", "search the web"],
    ]);
    fs.writeFileSync(`${dir}/ledger.tsv`, "#301\ta\tS\tx1\n");
    const r = batch(dir, sub, ["--branches", "#301=b301", "--ledger", `${dir}/ledger.tsv`]);
    assert.equal(r.code, 0, r.err);
  });

  it("criterion «rounds рахує лише виправлення»: автор + синхронізація = коло 1; автор + виправлення = коло 2", () => {
    const sync = session([
      ["a1", "Author", "Роль: автор\nPR: #301"],
      ["y1", "Sync", "Роль: синхронізація\nPR: #301"],
    ]);
    const r1 = batch(sync.dir, sync.sub, ["--branches", "#301=b301"]);
    assert.equal(r1.code, 0, r1.err);
    const row1 = r1.out.split("\n").find((l) => l.startsWith("| #301"));
    assert.match(row1, /^\| #301 \| код \| 1 \|/);
    assert.match(row1, /y:S/);
    const fix = session([
      ["a1", "Author", "Роль: автор\nPR: #301"],
      ["f1", "Fix", "Роль: виправлення\nPR: #301"],
    ]);
    const r2 = batch(fix.dir, fix.sub, ["--branches", "#301=b301"]);
    assert.match(r2.out.split("\n").find((l) => l.startsWith("| #301")), /^\| #301 \| код \| 2 \|/);
  });

  it("criterion «syncs і dur з прапорців batch потрапляють у журнал»: --syncs і --dur дають поля запису PR", () => {
    const { dir, sub } = session([["a1", "Author", "Роль: автор\nPR: #301"]]);
    const r = batch(dir, sub, ["--branches", "#301=b301", "--syncs", "#301=2", "--dur", "#301=340", "--jsonl", `${dir}/j.jsonl`]);
    assert.equal(r.code, 0, r.err);
    const rec = JSON.parse(`${r.out}\n${fs.existsSync(`${dir}/j.jsonl`) ? fs.readFileSync(`${dir}/j.jsonl`, "utf8") : ""}`.split("\n").find((l) => l.startsWith("{") && l.includes('"pr"')));
    assert.deepEqual([rec.syncs, rec.dur], [2, 340]);
  });
});
