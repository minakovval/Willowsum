// Створено: 2026-12-11
// Security review of #1509, round 2: owner-import re-reads every #180 comment, so the run-date record that `retro`
// corrected or withdrew comes back unchanged on the next import. It is a stale version, not new totals: it must not undo
// the correction (whole-session spend counted twice). Synthetic data only; temp directories, no network.
// Run: node --test 'tools/token-report/**/*.test.mjs'
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { main } from "../lib.mjs";
import { appendOnlyErrors, recordsErrors } from "../journal.mjs";
import { parseRecords } from "../records.mjs";
import { cleanRecord } from "../owner.mjs";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "sec1509r2-"));
function run(args) {
  const out = [];
  const err = [];
  const code = main(args, { stdout: (s) => out.push(s), stderr: (s) => err.push(s), gh: () => assert.fail("no network") });
  return { code, out: out.join("\n"), err: err.join("\n") };
}
const jsonl = (xs) => `${xs.map((x) => JSON.stringify(x)).join("\n")}\n`;
const tok = (cacheRead, output) => [{ model: "opus", input: 1, cacheWrite: 0, cacheRead, output }];
const owner = (over = {}) => cleanRecord({ schema: 2, kind: "owner-session", date: "2026-12-10", source: "local", session: "s1", title: null, purpose: "", tokens: tok(1000, 1), usd: 1, ...over });
const corr = (record, rev = 1, reason = "retro-step-split") => ({ schema: 2, kind: "correction", target: "owner-session 2026-12-10 s1", rev, reason, record });
// the #180 comments file of `owner-import`: one comment of the owner per record, oldest first
function comments(dir, ...rs) {
  const c = path.join(dir, "c.json");
  fs.writeFileSync(c, JSON.stringify([rs.map((r) => ({ user: { login: "minakovval" }, author_association: "OWNER", body: `x\n${JSON.stringify(r)}\n` }))]));
  return c;
}
const effective = (text) => parseRecords(text, "j").map((r) => r.tokens[0].cacheRead);

describe("sec #1509 r2: a stale #180 record does not undo a correction", () => {
  const retroSplit = { ...owner({ tokens: tok(500, 1), usd: 0.5 }), split: { Розробка: 100 }, category: "Розробка" };
  for (const [name, c, seen] of [["withdrawn by retro", null, []], ["corrected by retro to fewer tokens", retroSplit, [500]]]) {
    it(`the run-date record ${name}: re-importing the unchanged comment appends nothing`, () => {
      const dir = tmp();
      const j = path.join(dir, "j.jsonl");
      const base = jsonl([owner(), corr(c)]);
      fs.writeFileSync(j, base);
      assert.equal(run(["owner-import", "--comments", comments(dir, owner()), "--jsonl", j]).code, 0);
      const text = fs.readFileSync(j, "utf8");
      assert.equal(text, base);
      assert.deepEqual(effective(text), seen);
    });
  }

  it("after a latest-totals update, re-importing all comments appends nothing; newer totals still append the next rev", () => {
    const dir = tmp();
    const j = path.join(dir, "j.jsonl");
    const newer = owner({ tokens: tok(9000, 9), usd: 4 });
    const base = jsonl([owner(), corr(retroSplit), corr(newer, 2, "latest-totals")]);
    fs.writeFileSync(j, base);
    run(["owner-import", "--comments", comments(dir, owner(), newer), "--jsonl", j]);
    assert.equal(fs.readFileSync(j, "utf8"), base);
    const latest = owner({ tokens: tok(12000, 12), usd: 6 });
    run(["owner-import", "--comments", comments(dir, owner(), newer, latest), "--jsonl", j]);
    const text = fs.readFileSync(j, "utf8");
    assert.deepEqual(effective(text), [12000]);
    assert.deepEqual(appendOnlyErrors(base, text, "j"), []);
    assert.deepEqual(recordsErrors(text, "j"), []);
  });
  it("a record that an earlier correction held (retro ran again after an update) is stale too", () => {
    const dir = tmp();
    const j = path.join(dir, "j.jsonl");
    const newer = owner({ tokens: tok(9000, 9), usd: 4 });
    const base = jsonl([owner(), corr(retroSplit), corr(newer, 2, "latest-totals"), corr({ ...owner({ tokens: tok(4500, 5), usd: 2 }), split: { Розробка: 100 }, category: "Розробка" }, 3)]);
    fs.writeFileSync(j, base);
    run(["owner-import", "--comments", comments(dir, newer), "--jsonl", j]);
    assert.equal(fs.readFileSync(j, "utf8"), base);
  });

  it("an automatic record with the same totals and only another split is stale", () => {
    const dir = tmp();
    const j = path.join(dir, "j.jsonl");
    const base = jsonl([owner({ split: { Розробка: 100 }, category: "Розробка" }), corr(null)]);
    fs.writeFileSync(j, base);
    run(["owner-import", "--comments", comments(dir, owner({ split: { Вимоги: 100 }, category: "Вимоги" })), "--jsonl", j]);
    assert.equal(fs.readFileSync(j, "utf8"), base);
  });
});
