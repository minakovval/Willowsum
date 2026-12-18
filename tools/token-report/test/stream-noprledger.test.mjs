// Створено: 2026-12-18
// PRC-02: великі журнали читаються рядками (fileLines), а агент без PR, названий у --ledger ключем «-», — не помилка.
// Real files in a temp dir (no injected readFile, so the CLI reads them as streams); `gh` is a fake.
// Run: node --test 'tools/token-report/**/*.test.mjs'
import assert from "node:assert/strict";
import fs from "node:fs";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { fileLines, main } from "../lib.mjs";
import { SONNET } from "./ids.mjs";

const j = (o) => JSON.stringify(o);
const T = (m) => `2026-01-02T10:${String(m).padStart(2, "0")}:00Z`;
const body = fs.readFileSync(fileURLToPath(new URL("fixtures/body180.md", import.meta.url)), "utf8");
const runs = fs.readFileSync(fileURLToPath(new URL("fixtures/runs.json", import.meta.url)), "utf8");
const tmp = () => fs.mkdtempSync(`${process.env.TMPDIR ?? "/tmp"}/strm-`);
const lines = (text, chunk) => {
  const f = `${tmp()}/f.jsonl`;
  fs.writeFileSync(f, text);
  return [...fileLines(f, { chunk })];
};

describe("fileLines: рядки файлу без одного рядка на весь файл", () => {
  it("lines crossing a chunk boundary stay whole (chunk of 3 bytes)", () => {
    assert.deepEqual(lines("abcdefgh\nij\nklmnopq\n", 3), ["abcdefgh", "ij", "klmnopq"]);
  });
  it("a Cyrillic character split across a chunk boundary stays intact", () => {
    const text = "Привіт, світе\nдругий рядок\n";
    for (const chunk of [1, 2, 3, 5]) assert.deepEqual(lines(text, chunk), ["Привіт, світе", "другий рядок"], `chunk ${chunk}`);
  });
  it("an empty file gives no lines", () => {
    assert.deepEqual(lines("", 4), []);
  });
  it("the last line without a trailing newline is counted", () => {
    assert.deepEqual(lines("a\nb", 2), ["a", "b"]);
  });
  it("CRLF: the \\r stays at the end of the line, as with split(\"\\n\")", () => {
    assert.deepEqual(lines("a\r\nb\r\n", 2), ["a\r", "b\r"]);
  });
  it("blank lines inside the file are kept (the line numbers of errors stay right)", () => {
    assert.deepEqual(lines("a\n\nb\n", 2), ["a", "", "b"]);
  });
  it("the result can be read twice", () => {
    const f = `${tmp()}/f.jsonl`;
    fs.writeFileSync(f, "x\ny\n");
    const it = fileLines(f);
    assert.deepEqual([...it], [...it]);
  });
  it("a missing file throws at once", () => {
    assert.throws(() => fileLines(`${tmp()}/none.jsonl`), /ENOENT/);
  });
});

describe("lead-day, wakes: журнал ведучого читається з файлу", () => {
  const file = () => {
    const dir = tmp();
    const call = (m, id) => j({ type: "assistant", timestamp: `2026-01-02T10:${String(m).padStart(2, "0")}:00Z`, message: { id, model: SONNET, usage: { input_tokens: 1, cache_creation_input_tokens: 1, cache_read_input_tokens: 500_000, output_tokens: 7 } } });
    const f = `${dir}/lead.jsonl`;
    fs.writeFileSync(f, [j({ type: "user", timestamp: T(0), message: { role: "user", content: "привіт" } }), call(1, "m1"), call(2, "m2")].join("\n"));
    return f;
  };
  const run = (argv) => {
    const out = [];
    const err = [];
    const code = main(argv, { stdout: (s) => out.push(s), stderr: (s) => err.push(s), gh: () => runs });
    return { code, out: out.join("\n"), err: err.join("\n") };
  };
  it("lead-day counts the calls of the day from a transcript read as lines", () => {
    const r = run(["lead-day", file(), "--date", "2026-01-02", "--dry-run"]);
    assert.equal(r.code, 0, r.err);
    assert.equal(JSON.parse(r.out.split("\n")[0]).kind, "lead-day");
  });
  it("wakes reads the transcript as lines", () => {
    const r = run(["wakes", file()]);
    assert.equal(r.code, 0, r.err);
  });
  it("a missing transcript is a usage error, not a crash", () => {
    const r = run(["lead-day", `${tmp()}/none.jsonl`, "--date", "2026-01-02", "--dry-run"]);
    assert.notEqual(r.code, 0);
    assert.match(r.err, /cannot read the file/);
  });
});

describe("--ledger: агент без PR (ключ «-»)", () => {
  /** Agents `[id, description, brief]`, one call each (1 млн cache read, 2000 output). */
  function session(agents) {
    const dir = tmp();
    const sub = `${dir}/lead/subagents`;
    fs.mkdirSync(sub, { recursive: true });
    agents.forEach(([id, description, text], i) => {
      fs.writeFileSync(`${sub}/agent-${id}.meta.json`, j({ agentType: "general-purpose", description, model: "sonnet", finished: true }));
      const call = { type: "assistant", timestamp: T(i), message: { id: `m-${id}`, model: SONNET, usage: { input_tokens: 1, cache_creation_input_tokens: 1, cache_read_input_tokens: 1_000_000, output_tokens: 2000 } } };
      fs.writeFileSync(`${sub}/agent-${id}.jsonl`, [j({ type: "user", timestamp: T(i), message: { role: "user", content: text } }), j(call)].join("\n"));
    });
    fs.writeFileSync(`${dir}/body.md`, body);
    return { dir, sub };
  }
  const batch = (dir, sub, ledgerText) => {
    const out = [];
    const err = [];
    const extra = [];
    if (ledgerText !== undefined) {
      fs.writeFileSync(`${dir}/ledger.tsv`, ledgerText);
      extra.push("--ledger", `${dir}/ledger.tsv`);
    }
    const code = main(["batch", "--subagents", sub, "--body", `${dir}/body.md`, "--since", "2026-01-02T00:00:00Z", "--dry-run", "--branches", "#301=b301", ...extra], {
      stdout: (s) => out.push(s),
      stderr: (s) => err.push(s),
      gh: () => runs,
    });
    return { code, out: out.join("\n"), err: err.join("\n") };
  };
  const agents = () => session([["a1", "Author", "Роль: автор\nPR: #301"], ["p1", "plan wave", "plan"], ["p2", "release map", "map"]]);

  it("a no-PR agent named with «-» is no error, gets no «PR» row, and is counted in one summary line", () => {
    const { dir, sub } = agents();
    const r = batch(dir, sub, "-\ta\tS\tp1\n-\ta\tS\tp2\n");
    assert.equal(r.code, 0, r.err);
    assert.match(r.out, /^Агенти без PR: 2, cache read 2,0 млн, output 4 тис\.$/m);
    assert.equal(r.out.split("\n").filter((l) => /^\| #?\d+ |^\| \[/.test(l)).length, 1, "only the PR #301 row");
  });
  it("a no-PR agent that the ledger does not name stays an error", () => {
    const { dir, sub } = agents();
    const r = batch(dir, sub, "-\ta\tS\tp1\n");
    assert.notEqual(r.code, 0);
    assert.match(r.err, /agent p2 «release map»: the brief has no «PR: #N»/);
  });
  it("a «-» line for an agentId that is not in the window is a warning and is ignored", () => {
    const { dir, sub } = session([["a1", "Author", "Роль: автор\nPR: #301"]]);
    const r = batch(dir, sub, "-\ta\tS\tghost1\n");
    assert.equal(r.code, 0, r.err);
    assert.match(r.err, /warning: ledger: «-» line for agent ghost1, which is not an agent of the window/);
    assert.doesNotMatch(r.out, /Агенти без PR/);
  });
  it("the «Сесії» row note carries the same «Агенти без PR» text", () => {
    const { dir, sub } = agents();
    const snap = (n, at, cr) => fs.writeFileSync(`${dir}/${n}.json`, j({ at, usage: { cache_read_tokens: cr, output_tokens: 10, cost_usd: 1 } }));
    snap("s", "2026-01-02T09:00:00Z", 0);
    snap("e", "2026-01-02T12:00:00Z", 9_000_000);
    fs.writeFileSync(`${dir}/ledger.tsv`, "-\ta\tS\tp1\n-\ta\tS\tp2\n");
    fs.writeFileSync(`${dir}/lead.jsonl`, j({ type: "assistant", timestamp: T(0), message: { id: "l1", model: SONNET, usage: { input_tokens: 1, cache_read_input_tokens: 100, output_tokens: 1 } } }));
    const out = [];
    const err = [];
    const code = main(["batch", "--subagents", sub, "--ledger", `${dir}/ledger.tsv`, "--lead", `${dir}/lead.jsonl`, "--body", `${dir}/body.md`, "--start", `${dir}/s.json`, "--end", `${dir}/e.json`, "--segment", "ведучий 7", "--branches", "#301=b301", "--dry-run"], { stdout: (s) => out.push(s), stderr: (e) => err.push(e), gh: () => runs });
    assert.equal(code, 0, err.join("\n"));
    assert.match(out.join("\n"), /\| ведучий 7 \|.*Агенти без PR: 2, cache read 2,0 млн, output 4 тис\./);
  });
});
