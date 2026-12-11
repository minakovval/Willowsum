// Створено: 2026-12-11
// Security review of #1509, round 3: `owner-import --category <id>=…` (explicit, the record becomes manual) on a session-day
// that `retro` corrected or withdrew re-reads the unchanged #180 comment. The category may change; the run-date totals must
// not come back (whole-session spend counted twice). Synthetic data only; temp directories, no network.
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

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "sec1509r3-"));
const jsonl = (xs) => `${xs.map((x) => JSON.stringify(x)).join("\n")}\n`;
const tok = (cacheRead, output) => [{ model: "opus", input: 1, cacheWrite: 0, cacheRead, output }];
const owner = (over = {}) => cleanRecord({ schema: 2, kind: "owner-session", date: "2026-12-10", source: "local", session: "s1", title: null, purpose: "", tokens: tok(1000, 1), usd: 1, ...over });
const corr = (record, rev = 1, reason = "retro-step-split") => ({ schema: 2, kind: "correction", target: "owner-session 2026-12-10 s1", rev, reason, record });
const retroSplit = { ...owner({ tokens: tok(500, 1), usd: 0.5 }), split: { Розробка: 100 }, category: "Розробка" };
function importWith(dir, j, category, ...rs) {
  const c = path.join(dir, "c.json");
  fs.writeFileSync(c, JSON.stringify([rs.map((r) => ({ user: { login: "minakovval" }, author_association: "OWNER", body: `x\n${JSON.stringify(r)}\n` }))]));
  const code = main(["owner-import", "--comments", c, "--jsonl", j, "--category", category], { stdout: () => {}, stderr: () => {}, gh: () => assert.fail("no network") });
  assert.equal(code, 0);
  return fs.readFileSync(j, "utf8");
}

describe("sec #1509 r3: an explicit --category does not bring stale totals back", () => {
  it("retro-corrected key: the category changes, the totals stay retro's", () => {
    const dir = tmp();
    const j = path.join(dir, "j.jsonl");
    const base = jsonl([owner(), corr(retroSplit)]);
    fs.writeFileSync(j, base);
    const text = importWith(dir, j, "s1=Вимоги", owner());
    const [r] = parseRecords(text, "j");
    assert.equal(r.tokens[0].cacheRead, 500);
    assert.equal(r.usd, 0.5);
    assert.equal(r.category, "Вимоги");
    assert.equal(r.manual, true);
    assert.deepEqual(appendOnlyErrors(base, text, "j"), []);
    assert.deepEqual(recordsErrors(text, "j"), []);
  });
  it("retro-withdrawn key: nothing is appended", () => {
    const dir = tmp();
    const j = path.join(dir, "j.jsonl");
    const base = jsonl([owner(), corr(null)]);
    fs.writeFileSync(j, base);
    assert.equal(importWith(dir, j, "s1=Вимоги", owner()), base);
  });
  it("newer totals with an explicit category still append them", () => {
    const dir = tmp();
    const j = path.join(dir, "j.jsonl");
    fs.writeFileSync(j, jsonl([owner(), corr(retroSplit)]));
    const text = importWith(dir, j, "s1=Вимоги", owner(), owner({ tokens: tok(9000, 9), usd: 4 }));
    const [r] = parseRecords(text, "j");
    assert.equal(r.tokens[0].cacheRead, 9000);
    assert.equal(r.category, "Вимоги");
  });
});
