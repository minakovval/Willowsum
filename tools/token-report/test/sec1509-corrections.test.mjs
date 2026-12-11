// Створено: 2026-12-11
// Security review of #1509 (`retro`, correction lines): the journal stays append-only, a correction cannot silently hide
// later totals, a hand-set record or a lead day, and the validators reject every malformed field. Synthetic data only;
// temp directories, no network. Run: node --test 'tools/token-report/**/*.test.mjs'
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { main } from "../lib.mjs";
import { appendOnlyErrors, recordsErrors } from "../journal.mjs";
import { applyCorrections, correctionErrors, parseRecords } from "../records.mjs";
import { cleanRecord } from "../owner.mjs";

const S1 = "11111111-1111-4111-8111-111111111111";
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "sec1509-"));
function run(args) {
  const out = [];
  const err = [];
  const code = main(args, { stdout: (s) => out.push(s), stderr: (s) => err.push(s), gh: () => assert.fail("no network") });
  return { code, out: out.join("\n"), err: err.join("\n") };
}
const jsonl = (xs) => `${xs.map((x) => JSON.stringify(x)).join("\n")}\n`;
const tok = (cacheRead, output) => [{ model: "opus", input: 1, cacheWrite: 0, cacheRead, output }];
const owner = (over = {}) => cleanRecord({ schema: 2, kind: "owner-session", date: "2026-12-10", source: "local", session: "s1", title: null, purpose: "", tokens: tok(1000, 1), usd: 1, ...over });
const corr = (record, rev = 1, target = "owner-session 2026-12-10 s1", over = {}) => ({ schema: 2, kind: "correction", target, rev, reason: "retro-step-split", record, ...over });
const leadDay = (date, output = 5) => ({ schema: 2, kind: "lead-day", date, tokens: [{ model: "opus", input: 0, cacheWrite: 0, cacheRead: 0, output }] });
// the #180 comments file of `owner-import`: one comment of the owner with one record
function comments(dir, r) {
  const c = path.join(dir, "c.json");
  fs.writeFileSync(c, JSON.stringify([[{ user: { login: "minakovval" }, author_association: "OWNER", body: `x\n${JSON.stringify(r)}\n` }]]));
  return c;
}
const step = (id, at, calls, out = 1000) =>
  JSON.stringify({ type: "assistant", timestamp: at, gitBranch: "claude/x", message: { id, model: "claude-opus-4-1", content: calls, usage: { input_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: out } } });
const edit = (i, file) => ({ type: "tool_use", id: `t${i}`, name: "Edit", input: { file_path: file } });
function projects() {
  const dir = tmp();
  const root = path.join(dir, "projects");
  const proj = path.join(root, "-home-user-Willowsum");
  fs.mkdirSync(proj, { recursive: true });
  return { dir, root, proj, j: path.join(dir, "token-report.jsonl") };
}
const lines = (f) => fs.readFileSync(f, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));

describe("sec #1509: updates after a correction (blocking)", () => {
  it("owner-import with new totals for a session-day that retro corrected: readers see the new totals, old lines unchanged, journal-check clean", () => {
    const dir = tmp();
    const j = path.join(dir, "j.jsonl");
    const base = jsonl([owner(), corr({ ...owner(), split: { Розробка: 100 }, category: "Розробка" })]);
    fs.writeFileSync(j, base);
    const newer = owner({ tokens: tok(9000, 9), usd: 4 });
    assert.equal(run(["owner-import", "--comments", comments(dir, newer), "--jsonl", j]).code, 0);
    const text = fs.readFileSync(j, "utf8");
    assert.deepEqual(parseRecords(text, "j").map((r) => r.tokens[0].cacheRead), [9000]);
    assert.deepEqual(appendOnlyErrors(base, text, "j"), []);
    assert.deepEqual(recordsErrors(text, "j"), []);
  });

  it("owner-import for a session-day that exists only as a correction: the update is not lost", () => {
    const dir = tmp();
    const j = path.join(dir, "j.jsonl");
    const base = jsonl([corr(owner())]);
    fs.writeFileSync(j, base);
    run(["owner-import", "--comments", comments(dir, owner({ tokens: tok(9000, 9), usd: 4 })), "--jsonl", j]);
    const text = fs.readFileSync(j, "utf8");
    assert.deepEqual(parseRecords(text, "j").map((r) => r.tokens[0].cacheRead), [9000]);
    assert.deepEqual(appendOnlyErrors(base, text, "j"), []);
    assert.deepEqual(recordsErrors(text, "j"), []);
  });

  it("owner-import for a session-day that retro withdrew: the new record is visible and is not a second record", () => {
    const dir = tmp();
    const j = path.join(dir, "j.jsonl");
    const base = jsonl([owner(), corr(null)]);
    fs.writeFileSync(j, base);
    run(["owner-import", "--comments", comments(dir, owner({ tokens: tok(9000, 9), usd: 4 })), "--jsonl", j]);
    const text = fs.readFileSync(j, "utf8");
    assert.deepEqual(parseRecords(text, "j").map((r) => r.tokens[0].cacheRead), [9000]);
    assert.deepEqual(appendOnlyErrors(base, text, "j"), []);
    assert.deepEqual(recordsErrors(text, "j"), []);
  });
});

describe("sec #1509: what a correction line may do", () => {
  it("a lead day cannot be withdrawn: journal-check reports it and readers keep the day", () => {
    const text = jsonl([leadDay("2026-12-08"), corr(null, 1, "lead-day 2026-12-08")]);
    assert.ok(recordsErrors(text, "j").some((e) => /only withdraws an owner-session/.test(e)));
    assert.deepEqual(parseRecords(text, "j").map((r) => r.date), ["2026-12-08"]);
  });

  it("a hand-set (manual) record is neither withdrawn nor overridden by an automatic correction", () => {
    const m = owner({ manual: true, category: "Вимоги" });
    for (const c of [corr(null), corr({ ...owner(), split: { Розробка: 100 }, category: "Розробка" })]) {
      const text = jsonl([m, c]);
      assert.ok(recordsErrors(text, "j").some((e) => /hand-set/.test(e)));
      assert.deepEqual(parseRecords(text, "j").map((r) => r.manual), [true]);
    }
    assert.deepEqual(recordsErrors(jsonl([m, corr({ ...m, tokens: tok(2000, 2) })]), "j"), [], "a hand-set correction of a hand-set record is fine");
  });

  it("rev is bounded: a huge rev cannot pin a target past every later correction", () => {
    assert.ok(correctionErrors(corr(owner(), 2 ** 53 + 2)).length > 0);
    assert.deepEqual(correctionErrors(corr(owner(), 1_000_000)), []);
  });

  it("every malformed field of a correction line is an error", () => {
    const ok = corr(owner());
    assert.deepEqual(correctionErrors(ok), []);
    const bad = {
      "unknown field": { ...ok, note: "x" },
      "target without anchor": { ...ok, target: "x owner-session 2026-12-10 s1", record: null },
      "target suffix": { ...ok, target: "lead-day 2026-12-08 extra" },
      "pr target": { ...ok, target: "pr#12", record: null },
      "rev 0": { ...ok, rev: 0 },
      "rev 1.5": { ...ok, rev: 1.5 },
      "rev string": { ...ok, rev: "2" },
      "reason": { ...ok, reason: "other" },
      "record array": { ...ok, record: [] },
      "record string": { ...ok, record: "x" },
      "record pr": { ...ok, target: "pr#12", record: { schema: 2, kind: "pr", pr: 12, tokens: tok(1, 1) } },
      "tokens missing": { ...ok, record: { ...owner(), tokens: undefined } },
      "tokens negative": { ...ok, record: { ...owner(), tokens: tok(-1, 1) } },
      "tokens not a number": { ...ok, record: { ...owner(), tokens: [{ model: "opus", input: "1", cacheWrite: 0, cacheRead: 0, output: 0 }] } },
      "usd string": { ...ok, record: { ...owner(), usd: "1" } },
      "usd negative": { ...ok, record: { ...owner(), usd: -1 } },
    };
    for (const [name, c] of Object.entries(bad)) {
      assert.ok(correctionErrors(c).length > 0, name);
      assert.ok(recordsErrors(jsonl([c]), "j").length > 0, name);
    }
  });

  it("the highest rev wins whatever the line order; a second line with the same rev is a journal error", () => {
    const r2 = corr({ ...owner(), tokens: tok(2000, 2) }, 2);
    const r3 = corr({ ...owner(), tokens: tok(3000, 3) }, 3);
    for (const order of [[r2, r3], [r3, r2]]) assert.deepEqual(parseRecords(jsonl([owner(), ...order]), "j").map((r) => r.tokens[0].cacheRead), [3000]);
    assert.ok(recordsErrors(jsonl([owner(), r2, { ...r2, record: null }]), "j").some((e) => /a second record correction/.test(e)));
  });

  it("a correction carrying an exact model id is a journal error", () => {
    assert.ok(recordsErrors(jsonl([corr({ ...owner(), tokens: [{ ...tok(1, 1)[0], model: "claude-opus-4-1" }] })]), "j").some((e) => /not a family name/.test(e)));
  });
});

describe("sec #1509: retro", () => {
  const write = (proj, steps) => fs.writeFileSync(path.join(proj, `${S1}.jsonl`), steps.join("\n"));

  it("a hand-set record on a day with no step in its transcript is kept, not withdrawn", () => {
    const t = projects();
    write(t.proj, [step("a", "2026-12-08T10:00:00Z", [edit(1, "/w/Willowsum/apps/a.ts")])]);
    fs.writeFileSync(t.j, jsonl([owner({ session: S1, manual: true, category: "Вимоги" })]));
    run(["retro", "--projects", t.root, "--jsonl", t.j]);
    assert.ok(!lines(t.j).some((x) => x.kind === "correction" && x.record === null));
    assert.deepEqual(recordsErrors(fs.readFileSync(t.j, "utf8"), "j"), []);
  });

  it("a second run after the transcript grew appends rev 2; the journal check stays clean", () => {
    const t = projects();
    write(t.proj, [step("a", "2026-12-08T10:00:00Z", [edit(1, "/w/Willowsum/apps/a.ts")])]);
    fs.writeFileSync(t.j, "");
    run(["retro", "--projects", t.root, "--jsonl", t.j]);
    write(t.proj, [step("a", "2026-12-08T10:00:00Z", [edit(1, "/w/Willowsum/apps/a.ts")]), step("b", "2026-12-08T11:00:00Z", [edit(2, "/w/Willowsum/docs/requirements/x.md")])]);
    run(["retro", "--projects", t.root, "--jsonl", t.j]);
    assert.deepEqual(lines(t.j).map((x) => x.rev), [1, 2]);
    assert.deepEqual(recordsErrors(fs.readFileSync(t.j, "utf8"), "j"), []);
  });

  it("the stored title and purpose of a session stay; a cloud title never brings an e-mail or a path into the journal", () => {
    const t = projects();
    write(t.proj, [step("a", "2026-12-08T10:00:00Z", [edit(1, "/w/Willowsum/apps/a.ts")])]);
    fs.writeFileSync(t.j, jsonl([owner({ session: S1, date: "2026-12-08", title: "Kept title", purpose: "PRC-02" })]));
    run(["retro", "--projects", t.root, "--jsonl", t.j]);
    const eff = applyCorrections(lines(t.j));
    assert.equal(eff[0].title, "Kept title");
    assert.equal(eff[0].purpose, "PRC-02");
    const mail = ["someone", "example.org"].join("@");
    const f = path.join(t.dir, "cloud.json");
    const ev = JSON.parse(step("e1", "2026-12-09T10:00:00Z", [edit(1, "/w/Willowsum/apps/a.ts")]));
    fs.writeFileSync(f, JSON.stringify({ id: "cloudsess1", title: `Willowsum ${mail} /home/someone/x`, source: { repo: "minakovval/Willowsum" }, events: [ev] }));
    const j2 = path.join(t.dir, "j2.jsonl");
    fs.writeFileSync(j2, "");
    run(["retro", "--cloud", f, "--jsonl", j2]);
    const text = fs.readFileSync(j2, "utf8");
    assert.ok(text.includes("cloudsess1"));
    assert.ok(!text.includes(mail) && !text.includes("/home/someone"));
  });
});

