// Створено: 2026-12-11
// Security review of #1501 (owner sessions follow-ups): the category and the row update cannot put anything but
// known values into the public #180 body, cannot touch other sessions' rows or text outside the table; --category is
// validated; the hook does not repost unchanged totals; the Willowsum scope filter. Synthetic data only; no network.
// Run: node --test 'tools/token-report/**/*.test.mjs'
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { main } from "../lib.mjs";
import { tokenShares } from "../dashboard-b.mjs";
import { addToBodyTable, cleanRecord, cloudInScope, commentText, parseCategoryOverrides, recordsInText } from "../owner.mjs";
import { OWNER_CATEGORIES } from "../records.mjs";

const rec = (session, cacheRead, over = {}) => ({ schema: 2, kind: "owner-session", date: "2026-12-10", source: "local", session, title: "t", purpose: "", tokens: [{ model: "opus", input: 1, cacheWrite: 0, cacheRead, output: 5 }], output: 5, usd: 1, ...over });
const INJECT = ["<!-- hide", "@someone", "[x](https://evil.example/a)", "| 1 | 2 |", "`code`", "constructor", "__proto__"];

describe("sec1501 category", () => {
  it("a record from a comment or the queue keeps only a known category; anything else becomes the default", () => {
    for (const c of INJECT) {
      const r = cleanRecord(rec("s1", 1, { category: c }));
      assert.ok(OWNER_CATEGORIES.includes(r.category), c);
      assert.equal(r.category, OWNER_CATEGORIES[0]);
      const body = addToBodyTable("x\n", [r]).body;
      assert.ok(!body.includes(c), `body carries ${c}`);
      assert.ok(!commentText([r], "d").includes(c), `comment carries ${c}`);
    }
  });
  it("--category accepts only <opaque id>=<known category>", () => {
    for (const bad of INJECT.map((c) => `s1=${c}`).concat(["s1", "a b=Вимоги", "s<1>=Вимоги", "=Вимоги"])) assert.throws(() => parseCategoryOverrides(bad), bad);
    assert.deepEqual(parseCategoryOverrides(`s1=${OWNER_CATEGORIES[1]}`), { s1: OWNER_CATEGORIES[1] });
  });
});

describe("sec1501 row update", () => {
  it("updating one session's row leaves other sessions' rows and every line outside the table unchanged", () => {
    const before = "intro <!-- keep -->\n";
    let body = addToBodyTable(before, [cleanRecord(rec("s2", 2000)), cleanRecord(rec("s1", 1000)), cleanRecord(rec("s1", 1000, { date: "2026-12-09" }))]).body;
    body += "\n## after the table\n| a | b |\n";
    const res = addToBodyTable(body, [cleanRecord(rec("s1", 9000))]);
    assert.equal(res.updated, 1);
    assert.equal(res.added, 0);
    const a = body.split("\n");
    const b = res.body.split("\n");
    assert.equal(a.length, b.length);
    const diff = a.map((l, i) => (l === b[i] ? null : i)).filter((i) => i !== null);
    // only the s1 row of 2026-12-10 and that day's total
    assert.equal(diff.length, 2, JSON.stringify(diff.map((i) => [a[i], b[i]])));
    for (const i of diff) assert.match(a[i], /^\| 2026-12-10 \| (локальна \| s1 \||разом \|)/);
    assert.ok(b.includes(a.find((l) => l.startsWith("| 2026-12-10 | локальна | s2 |"))));
    assert.ok(b.includes(a.find((l) => l.startsWith("| 2026-12-09 | локальна | s1 |"))));
  });
  it("a session id that is a prefix of another does not match the other's row", () => {
    const body = addToBodyTable("x\n", [cleanRecord(rec("s1-long", 2000))]).body;
    const res = addToBodyTable(body, [cleanRecord(rec("s1", 9000))]);
    assert.equal(res.added, 1);
    assert.equal(res.updated, 0);
    assert.ok(res.body.includes(body.split("\n").find((l) => l.startsWith("| 2026-12-10 | локальна | s1-long |"))));
  });
  it("a later record in an owner comment replaces only the same session and day", () => {
    const text = [rec("s1", 1), rec("s2", 2), rec("s1", 3)].map((r) => JSON.stringify(r)).join("\n");
    const out = recordsInText(text);
    assert.deepEqual(out.map((r) => [r.session, r.tokens[0].cacheRead]), [["s1", 3], ["s2", 2]]);
  });
});

describe("sec1501 scope", () => {
  it("a cloud session with a visible non-Willowsum title and no Willowsum repo or project is out of scope", () => {
    assert.equal(cloudInScope({ id: "a", title: "Tax return" }), false);
    assert.equal(cloudInScope({ id: "a", title: "x", repo: "someone/minakovval-willowsum-fork" }), false);
    assert.equal(cloudInScope({ id: "a", title: "x", repository: "github.com/minakovval/Willowsum" }), true);
    assert.equal(cloudInScope({ id: "a", title: "Willowsum PR" }), true);
    // a title nested in the session's events or outputs does not bring a private session into scope
    assert.equal(cloudInScope({ id: "a", title: "Tax return", events: [{ title: "Willowsum notes" }] }), false);
    assert.equal(cloudInScope({ ccr: { id: "a", title: "Willowsum PR" } }), true);
  });
});

describe("sec1501 owner-import keeps a category set by hand", () => {
  it("a later hook comment with the default category updates the totals but not the journal's category", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sec1501-"));
    const j = path.join(dir, "j.jsonl");
    const c = path.join(dir, "c.json");
    fs.writeFileSync(j, `${JSON.stringify(cleanRecord(rec("s1", 1000, { category: "дефект" })))}\n`);
    fs.writeFileSync(c, JSON.stringify([[{ user: { login: "minakovval" }, author_association: "OWNER", body: JSON.stringify(cleanRecord(rec("s1", 9000))) }]]));
    const code = main(["owner-import", "--comments", c, "--jsonl", j], { stdout: () => {}, stderr: () => {}, gh: () => assert.fail("no gh") });
    assert.equal(code, 0);
    const lines = fs.readFileSync(j, "utf8").trim().split("\n").map((l) => JSON.parse(l));
    assert.equal(lines.length, 1);
    assert.equal(lines[0].tokens[0].cacheRead, 9000);
    assert.equal(lines[0].category, "дефект");
  });
});

describe("sec1501 dashboard", () => {
  it("a category that is an Object.prototype name counts under «Вимоги», not under a phantom column", () => {
    const s = tokenShares([{ ...rec("s1", 1000), category: "constructor" }], [{ start: "2026-12-07", end: "2026-12-13" }]);
    assert.equal(s.weeks[0].requirements, s.weeks[0].total);
    assert.equal(s.weeks[0].requirementsShare, 1);
  });
});
