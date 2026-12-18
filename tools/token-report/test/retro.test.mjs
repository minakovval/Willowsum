// Створено: 2026-12-11
// PRC-02, `retro` (owner, 2026-12-11): retroactive per-step split and day of each step; issue #1505. Synthetic transcripts
// only, temp directories, no network. Run: node --test 'tools/token-report/**/*.test.mjs'
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { main } from "../lib.mjs";
import { appendOnlyErrors, recordsErrors } from "../journal.mjs";
import { applyCorrections, correctionErrors, parseRecords } from "../records.mjs";

const S1 = "11111111-1111-4111-8111-111111111111";
const S2 = "22222222-2222-4222-8222-222222222222";
const LEAD = "33333333-3333-4333-8333-333333333333";
const step = (id, at, calls, out = 1000) =>
  JSON.stringify({ type: "assistant", timestamp: at, gitBranch: "claude/x", message: { id, model: "claude-opus-4-1", content: calls, usage: { input_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: out } } });
const edit = (i, file) => ({ type: "tool_use", id: `t${i}`, name: "Edit", input: { file_path: file } });
const bash = (i, command) => ({ type: "tool_use", id: `b${i}`, name: "Bash", input: { command } });
const title = (t) => JSON.stringify({ type: "summary", summary: t });

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "retro-"));
  const root = path.join(dir, "projects");
  const proj = path.join(root, "-home-user-Willowsum");
  const other = path.join(root, "-home-user-other");
  fs.mkdirSync(proj, { recursive: true });
  fs.mkdirSync(other);
  return { dir, root, proj, other, j: path.join(dir, "token-report.jsonl") };
}
function run(args) {
  const out = [];
  const err = [];
  const code = main(args, { stdout: (s) => out.push(s), stderr: (s) => err.push(s), gh: () => assert.fail("no network") });
  return { code, out: out.join("\n"), err: err.join("\n") };
}
const oldSession = (date, session, extra = {}) => ({ schema: 2, kind: "owner-session", date, source: "local", session, title: null, purpose: "", category: "Вимоги", tokens: [{ model: "opus", input: 0, cacheWrite: 0, cacheRead: 0, output: 2000 }], output: 2000, usd: 0.15, ...extra });
const lines = (f) => fs.readFileSync(f, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
// a session whose steps are on 12-08 (late evening, one with a +02:00 offset that is UTC 12-08) and 12-09
const write = (proj, id, extra = []) =>
  fs.writeFileSync(path.join(proj, `${id}.jsonl`), [...extra, step("a", "2026-12-08T23:30:00Z", [edit(1, "/w/Willowsum/apps/web/a.ts")]), step("b", "2026-12-09T01:30:00+02:00", [edit(2, "/w/Willowsum/docs/requirements/x.md")]), step("c", "2026-12-09T00:30:00Z", [edit(3, "/w/Willowsum/tools/x.mjs")])].join("\n"));

describe("retro", () => {
  it("day of each step from its own timestamp, across midnight and UTC offsets; the run date record is withdrawn", () => {
    const t = setup();
    write(t.proj, S1);
    const base = `${JSON.stringify(oldSession("2026-12-10", S1, { tokens: [{ model: "opus", input: 0, cacheWrite: 0, cacheRead: 0, output: 3000 }], output: 3000 }))}\n`;
    fs.writeFileSync(t.j, base);
    const r = run(["retro", "--projects", t.root, "--jsonl", t.j]);
    assert.equal(r.code, 0);
    const rows = lines(t.j);
    assert.equal(rows.length, 4);
    const eff = applyCorrections(rows);
    assert.deepEqual(eff.map((x) => x.date).sort(), ["2026-12-08", "2026-12-09"]);
    const d8 = eff.find((x) => x.date === "2026-12-08");
    const d9 = eff.find((x) => x.date === "2026-12-09");
    assert.equal(d8.tokens[0].output, 2000); // 01:30+02:00 on the 9th is 23:30Z on the 8th
    assert.equal(d9.tokens[0].output, 1000);
    assert.deepEqual(d8.split, { "Інтерфейс (екрани продукту)": 50, "Вимоги (лише коли більше нічого немає)": 50 });
    assert.equal(rows.filter((x) => x.kind === "correction" && x.record === null).length, 1);
  });

  it("idempotent: a second run appends nothing and the file stays byte for byte", () => {
    const t = setup();
    write(t.proj, S1);
    fs.writeFileSync(t.j, `${JSON.stringify(oldSession("2026-12-10", S1))}\n`);
    run(["retro", "--projects", t.root, "--jsonl", t.j]);
    const after = fs.readFileSync(t.j, "utf8");
    const r = run(["retro", "--projects", t.root, "--jsonl", t.j]);
    assert.equal(r.code, 0);
    assert.equal(fs.readFileSync(t.j, "utf8"), after);
    assert.match(r.err, /nothing to append/);
    assert.equal(parseRecords(after).length, 2);
  });

  it("append-only: the lines already in the journal stay unchanged and the check passes", () => {
    const t = setup();
    write(t.proj, S1);
    const base = `${JSON.stringify(oldSession("2026-12-10", S1))}\n${JSON.stringify({ schema: 2, kind: "lead-day", date: "2026-12-03", tokens: [{ model: "opus", input: 1, cacheWrite: 0, cacheRead: 0, output: 1 }] })}\n`;
    fs.writeFileSync(t.j, base);
    run(["retro", "--projects", t.root, "--jsonl", t.j]);
    const text = fs.readFileSync(t.j, "utf8");
    assert.ok(text.startsWith(base));
    assert.deepEqual(appendOnlyErrors(base, text, "j"), []);
    assert.deepEqual(recordsErrors(text, "j"), []);
    // no trailing newline in the old file: a line break is added, nothing else is touched
    fs.writeFileSync(t.j, base.trimEnd());
    run(["retro", "--projects", t.root, "--jsonl", t.j]);
    assert.ok(fs.readFileSync(t.j, "utf8").startsWith(base));
  });

  it("scope: a session outside Willowsum is not read; a session titled Willowsum in another project is", () => {
    const t = setup();
    write(t.other, S1);
    write(t.other, S2, [title("Willowsum: notes")]);
    fs.writeFileSync(t.j, "");
    const r = run(["retro", "--projects", t.root, "--jsonl", t.j]);
    const eff = applyCorrections(lines(t.j));
    assert.ok(eff.length > 0 && eff.every((x) => x.session === S2));
    assert.match(r.err, /1 sessions outside Willowsum were skipped/);
    assert.ok(!r.out.includes(S1));
  });

  it("a session with no transcript keeps its record", () => {
    const t = setup();
    write(t.proj, S1);
    const gone = oldSession("2026-12-07", S2);
    const base = `${JSON.stringify(gone)}\n`;
    fs.writeFileSync(t.j, base);
    const r = run(["retro", "--projects", t.root, "--jsonl", t.j]);
    assert.ok(applyCorrections(lines(t.j)).some((x) => x.session === S2 && x.date === "2026-12-07"));
    assert.match(r.out, new RegExp(`2026-12-07 \\| owner-session \\| ${S2}.*немає журналу: збережено`));
    assert.equal(lines(t.j).filter((x) => x.kind === "correction" && x.target.includes(S2)).length, 0);
  });

  it("--dry-run prints the table and writes nothing", () => {
    const t = setup();
    write(t.proj, S1);
    fs.writeFileSync(t.j, `${JSON.stringify(oldSession("2026-12-10", S1))}\n`);
    const before = fs.readFileSync(t.j, "utf8");
    const r = run(["retro", "--projects", t.root, "--jsonl", t.j, "--dry-run"]);
    assert.equal(r.code, 0);
    assert.equal(fs.readFileSync(t.j, "utf8"), before);
    assert.match(r.out, /\| Дата \| Запис \|/);
    assert.match(r.out, /поправка/);
    assert.match(r.err, /dry run: 3 correction lines/);
    // a missing journal is not created by a dry run
    const none = path.join(t.dir, "none.jsonl");
    run(["retro", "--projects", t.root, "--jsonl", none, "--dry-run"]);
    assert.equal(fs.existsSync(none), false);
  });

  it("a hand-set record (manual) is never corrected", () => {
    const t = setup();
    write(t.proj, S1);
    fs.writeFileSync(t.j, `${JSON.stringify(oldSession("2026-12-08", S1, { manual: true, split: { Процеси: 100 }, category: "Процеси" }))}\n`);
    const r = run(["retro", "--projects", t.root, "--jsonl", t.j]);
    assert.match(r.out, /вручну: без змін/);
    assert.ok(!lines(t.j).some((x) => x.kind === "correction" && x.target.endsWith("2026-12-08 " + S1)));
  });

  it("the lead's days: steps by their own day, coordination stays «Координація без PR» even when it names a PR; own file edits take their direction", () => {
    const t = setup();
    fs.writeFileSync(
      path.join(t.proj, `${LEAD}.jsonl`),
      [
        step("l1", "2026-12-08T10:00:00Z", [bash(1, "gh api repos/o/r/pulls/1327")], 1000),
        step("l2", "2026-12-09T10:00:00Z", [edit(2, "/w/Willowsum/docs/decisions/log/x.md")], 1000),
        step("l3", "2026-12-10T10:00:00Z", [bash(3, "gh api repos/o/r/pulls/1434/merge")], 1000),
      ].join("\n"),
    );
    fs.writeFileSync(t.j, `${JSON.stringify({ schema: 2, kind: "lead-day", date: "2026-12-10", tokens: [{ model: "opus", input: 0, cacheWrite: 0, cacheRead: 0, output: 3000 }] })}\n`);
    const r = run(["retro", "--projects", t.root, "--jsonl", t.j, "--lead", LEAD]);
    assert.equal(r.code, 0);
    const eff = applyCorrections(lines(t.j));
    const day = (d) => eff.find((x) => x.kind === "lead-day" && x.date === d);
    assert.deepEqual(day("2026-12-08").split, { "Координація без PR": 100 });
    assert.deepEqual(day("2026-12-09").split, { "Журнал рішень (лише коли більше нічого немає)": 100 });
    assert.deepEqual(day("2026-12-10").split, { "Координація без PR": 100 });
    assert.equal(day("2026-12-10").tokens[0].output, 1000);
    const again = fs.readFileSync(t.j, "utf8");
    run(["retro", "--projects", t.root, "--jsonl", t.j, "--lead", LEAD]);
    assert.equal(fs.readFileSync(t.j, "utf8"), again);
  });

  it("cloud events file: a Willowsum session is recomputed by the day of its events; another repository is skipped", () => {
    const t = setup();
    const ev = (id, at, calls) => JSON.parse(step(id, at, calls));
    const mk = (id, repo) => ({ id, title: "x", external_metadata: { repo }, events: [ev("e1", "2026-12-09T23:50:00Z", [edit(1, "/w/Willowsum/apps/a.ts")]), ev("e2", "2026-12-10T00:10:00Z", [edit(2, "/w/Willowsum/apps/b.ts")])] });
    const a = path.join(t.dir, "a.json");
    const b = path.join(t.dir, "b.json");
    fs.writeFileSync(a, JSON.stringify({ ...mk("cloudsess1", "minakovval/Willowsum"), source: { repo: "minakovval/Willowsum" } }));
    fs.writeFileSync(b, JSON.stringify({ ...mk("cloudsess2", "x/y"), title: "other", source: { repo: "someone/else" } }));
    fs.writeFileSync(t.j, "");
    const r = run(["retro", "--cloud", a, "--cloud", b, "--jsonl", t.j]);
    assert.equal(r.code, 0);
    const eff = applyCorrections(lines(t.j));
    assert.deepEqual(eff.map((x) => `${x.source} ${x.date} ${x.session}`).sort(), ["cloud 2026-12-09 cloudsess1", "cloud 2026-12-10 cloudsess1"]);
  });

  it("--from/--to limit the corrected days", () => {
    const t = setup();
    write(t.proj, S1);
    fs.writeFileSync(t.j, "");
    run(["retro", "--projects", t.root, "--jsonl", t.j, "--from", "2026-12-09", "--to", "2026-12-09"]);
    assert.deepEqual(applyCorrections(lines(t.j)).map((x) => x.date), ["2026-12-09"]);
    const bad = run(["retro", "--projects", t.root, "--jsonl", t.j, "--from", "yesterday"]);
    assert.notEqual(bad.code, 0);
    assert.match(bad.err, /--from needs YYYY-MM-DD/);
  });

  it("no transcript content reaches the journal: aggregates, known categories, whole percents", () => {
    const t = setup();
    const secret = "alice@example.com /home/alice/secret-project password=hunter2";
    write(t.proj, S1, [JSON.stringify({ type: "user", message: { content: secret } })]);
    fs.writeFileSync(t.j, "");
    run(["retro", "--projects", t.root, "--jsonl", t.j]);
    const text = fs.readFileSync(t.j, "utf8");
    for (const bad of ["alice", "hunter2", "secret-project", "/w/Willowsum", "x.mjs"]) assert.ok(!text.includes(bad), bad);
    assert.deepEqual(recordsErrors(text, "j"), []);
    for (const c of lines(t.j)) assert.deepEqual(correctionErrors(c), []);
  });

  it("a correction line with an unknown category, a split that does not add up or a foreign key is rejected by the journal check and ignored by readers", () => {
    const mk = (split) => ({ schema: 2, kind: "correction", target: "lead-day 2026-12-08", rev: 1, reason: "retro-step-split", record: { schema: 2, kind: "lead-day", date: "2026-12-08", tokens: [{ model: "opus", input: 0, cacheWrite: 0, cacheRead: 0, output: 1 }], split } });
    for (const bad of [{ Інше: 100 }, { Розробка: 60, Вимоги: 30 }]) {
      const text = `${JSON.stringify(mk(bad))}\n`;
      assert.ok(recordsErrors(text, "j").length > 0);
      assert.deepEqual(applyCorrections(parseRecords(text, "j", { raw: true })), []);
    }
    const foreign = { ...mk({ Розробка: 100 }), target: "lead-day 2026-12-09" };
    assert.ok(correctionErrors(foreign).length > 0);
    assert.deepEqual(correctionErrors(mk({ Розробка: 100 })), []);
  });

  it("the dashboard source sees the corrected records: view lists the corrected day, not the run date", () => {
    const t = setup();
    write(t.proj, S1);
    fs.writeFileSync(t.j, `${JSON.stringify(oldSession("2026-12-10", S1))}\n`);
    run(["retro", "--projects", t.root, "--jsonl", t.j]);
    const v = run(["view", "--jsonl", t.j]);
    assert.match(v.out, /2026-12-08/);
    assert.ok(!/ 2026-12-10 \|$/m.test(v.out));
  });

  it("usage errors: no journal, no input", () => {
    assert.notEqual(run(["retro", "--projects", "/x"]).code, 0);
    assert.notEqual(run(["retro", "--jsonl", "/x"]).code, 0);
  });
});
