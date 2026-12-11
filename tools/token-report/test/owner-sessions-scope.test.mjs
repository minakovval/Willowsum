// Створено: 2026-12-11
// Owner sessions, follow-ups of #1493 (owner, 2026-12-11, docs/decisions/log/2026-12-11-owner-sessions-scope-and-work-kind.md):
// #1495 a session that ends twice on one UTC day updates its row; #1496 the day total of `batch` includes owner sessions;
// #1497 only Willowsum sessions; the category of an owner session. Synthetic data only; no network.
// Run: node --test 'tools/token-report/**/*.test.mjs'
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { main } from "../lib.mjs";
import { handle } from "../hooks/owner-session-end.mjs";
import { addToBodyTable, cleanRecord, cloudInScope, dayTotalLine, recordsInText } from "../owner.mjs";
import { OWNER_CATEGORIES, renderView } from "../records.mjs";
import { limitWeeks, tokenShares } from "../dashboard-b.mjs";
import { OPUS } from "./ids.mjs";

const ID1 = "11111111-1111-4111-8111-111111111111";
const PRICES = JSON.parse(fs.readFileSync(new URL("../prices.json", import.meta.url), "utf8"));
const fixture = (n) => fs.readFileSync(fileURLToPath(new URL(`fixtures/${n}`, import.meta.url)), "utf8");
const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));

const call = (id, at, cacheRead = 1000) => JSON.stringify({ type: "assistant", timestamp: at, message: { id, model: OPUS, role: "assistant", content: [], usage: { input_tokens: 10, cache_creation_input_tokens: 100, cache_read_input_tokens: cacheRead, output_tokens: 50 } } });
function run(argv, extra = {}) {
  const out = [];
  const err = [];
  const code = main(argv, { stdout: (s) => out.push(s), stderr: (s) => err.push(s), gh: () => assert.fail("no gh"), ...extra });
  return { code, out: out.join("\n"), err: err.join("\n"), lines: out };
}
const rec = (n, over = {}) => ({ schema: 2, kind: "owner-session", date: "2026-12-10", source: "local", session: `s${n}`, title: null, purpose: "", tokens: [{ model: "opus", input: 1, cacheWrite: 0, cacheRead: n * 1000, output: n }], output: n, usd: n, ...over });

describe("#1495: a session that ends twice on one UTC day", () => {
  const asOwner = (f) => (args) => (args[1] === "user" ? "minakovval\n" : f(args));
  it("the hook posts the second end again with the latest totals; an unchanged third end posts nothing", () => {
    const dir = tmp("end2-");
    const file = path.join(dir, `${ID1}.jsonl`);
    const queue = path.join(dir, "q.jsonl");
    const posts = [];
    const ctx = { env: { WILLOWSUM_OWNER_QUEUE: queue }, gh: asOwner((a) => { posts.push(a.at(-1)); return ""; }), prices: PRICES, stderr: () => {} };
    const input = JSON.stringify({ session_id: ID1, transcript_path: file });
    fs.writeFileSync(file, `${call("m1", "2026-12-10T09:00:00Z")}\n`);
    assert.equal(handle(input, ctx), "posted");
    fs.appendFileSync(file, `${call("m2", "2026-12-10T20:00:00Z", 5000)}\n`);
    assert.equal(handle(input, ctx), "posted", "the totals changed: not dropped as a duplicate");
    assert.equal(handle(input, ctx), "no-calls");
    assert.equal(posts.length, 2);
    const [a] = recordsInText(posts[0]);
    const [b] = recordsInText(posts[1]);
    assert.equal(b.tokens[0].cacheRead, a.tokens[0].cacheRead + 5000);
    assert.equal(b.output, 100);
  });
  it("owner-import takes the later comment's totals: one journal line and one table row per session and day", () => {
    const dir = tmp("end2-imp-");
    const first = rec(1);
    const second = rec(1, { tokens: [{ model: "opus", input: 1, cacheWrite: 0, cacheRead: 9000, output: 9 }], output: 9, usd: 4 });
    const comments = [first, second].map((r) => ({ user: { login: "minakovval" }, author_association: "OWNER", body: `x\n${JSON.stringify(r)}\n` }));
    const c = path.join(dir, "c.json");
    const j = path.join(dir, "j.jsonl");
    const b = path.join(dir, "body.md");
    fs.writeFileSync(c, JSON.stringify([comments]));
    fs.writeFileSync(b, "# 180\n");
    assert.equal(run(["owner-import", "--comments", c, "--jsonl", j, "--body", b]).code, 0);
    const lines = fs.readFileSync(j, "utf8").trim().split("\n");
    assert.equal(lines.length, 1);
    assert.equal(JSON.parse(lines[0]).tokens[0].cacheRead, 9000);
    // the journal already has the first end; importing the second replaces that line, never adds one
    fs.writeFileSync(j, `${JSON.stringify(cleanRecord(first))}\n`);
    fs.writeFileSync(b, addToBodyTable("# 180\n", [cleanRecord(first)]).body);
    const r = run(["owner-import", "--comments", c, "--jsonl", j, "--body", b]);
    assert.match(r.err, /updated 1/);
    assert.equal(fs.readFileSync(j, "utf8").trim().split("\n").length, 1);
    assert.equal(JSON.parse(fs.readFileSync(j, "utf8")).tokens[0].cacheRead, 9000);
    const body = fs.readFileSync(b, "utf8");
    assert.equal((body.match(/\| 2026-12-10 \| локальна \| s1 \|/g) ?? []).length, 1);
    assert.match(body, /\| 9 000 \|/);
  });
  it("the body table: a changed row is replaced in place and the day's total is rebuilt from the day's rows", () => {
    let body = addToBodyTable("body\n", [cleanRecord(rec(1)), cleanRecord(rec(2))]).body;
    const res = addToBodyTable(body, [cleanRecord(rec(1, { tokens: [{ model: "opus", input: 1, cacheWrite: 0, cacheRead: 7000, output: 7 }], output: 7, usd: 3 }))]);
    assert.equal(res.updated, 1);
    assert.equal((res.body.match(/\| локальна \| s1 \|/g) ?? []).length, 1);
    assert.equal((res.body.match(/\| разом \|/g) ?? []).length, 1);
    assert.match(res.body, /\| 2026-12-10 \| разом \| 2 сес\. \| \| \| 2 \| 9 000 \| 9 \| 5,00 \| — \|/);
    body = res.body;
    assert.equal(addToBodyTable(body, [cleanRecord(rec(2))]).added, 0, "an unchanged session is left alone");
  });
});

describe("#1496: the day total of batch = lead + agents + owner sessions", () => {
  const sessionDir = () => {
    const dir = tmp("day-");
    fs.mkdirSync(path.join(dir, "lead", "subagents"), { recursive: true });
    fs.writeFileSync(`${dir}/lead.jsonl`, `${call("l1", "2026-01-02T10:00:00Z")}\n`);
    fs.writeFileSync(`${dir}/body.md`, fixture("body180.md"));
    const snap = (n, at, cr, out, usd) => fs.writeFileSync(`${dir}/${n}.json`, JSON.stringify({ at, usage: { cache_read_tokens: cr, output_tokens: out, cost_usd: usd } }));
    snap("s", "2026-01-02T09:00:00Z", 0, 0, 0);
    snap("e", "2026-01-02T12:00:00Z", 6_000_000, 1000, 2);
    return dir;
  };
  const argv = (dir, extra = []) => ["batch", "--lead", `${dir}/lead.jsonl`, "--body", `${dir}/body.md`, "--start", `${dir}/s.json`, "--end", `${dir}/e.json`, "--segment", "ведучий 7", "--dry-run", ...extra];
  it("prints «Сесії власника» in the day total, from the journal; the sum is lead + agents + owner sessions", () => {
    const dir = sessionDir();
    fs.writeFileSync(`${dir}/j.jsonl`, `${JSON.stringify(cleanRecord(rec(1, { date: "2026-01-02", tokens: [{ model: "opus", input: 1, cacheWrite: 0, cacheRead: 2_000_000, output: 500 }], output: 500, usd: 1.5 })))}\n`);
    const r = run(argv(dir, ["--jsonl", `${dir}/j.jsonl`]));
    assert.equal(r.code, 0, r.err);
    const line = r.lines.find((l) => l.startsWith("Разом за добу"));
    assert.match(line, /^Разом за добу 2026-01-02: ведучий \+ агенти cache read 6,0 млн, output 1 000, ≈ USD 2,00; Сесії власника 1 сес\., cache read 2,0 млн, output 500, ≈ USD 1,50; разом cache read 8,0 млн, output 1 500, ≈ USD 3,50$/);
  });
  it("without the journal the owner part comes from the table in the #180 body; without any owner row it says so", () => {
    const dir = sessionDir();
    const withRow = addToBodyTable(fs.readFileSync(`${dir}/body.md`, "utf8"), [cleanRecord(rec(1, { date: "2026-01-02", tokens: [{ model: "opus", input: 1, cacheWrite: 0, cacheRead: 3_000_000, output: 40 }], output: 40, usd: 1 }))]).body;
    fs.writeFileSync(`${dir}/withrow.md`, withRow);
    const a = run(argv(dir).map((x) => (x === `${dir}/body.md` ? `${dir}/withrow.md` : x)));
    assert.match(a.lines.find((l) => l.startsWith("Разом за добу")), /Сесії власника 1 сес\., cache read 3,0 млн, output 40, ≈ USD 1,00; разом cache read 9,0 млн/);
    assert.match(run(argv(dir)).lines.find((l) => l.startsWith("Разом за добу")), /Сесії власника немає; разом cache read 6,0 млн/);
  });
  it("dayTotalLine: an owner session without a price makes the total USD unknown", () => {
    assert.match(dayTotalLine("2026-01-02", { cacheRead: 1e6, output: 1, usd: 1 }, { count: 1, cacheRead: 1e6, output: 1, usd: null }), /разом cache read 2,0 млн, output 2, ≈ USD —$/);
  });
});

describe("#1497: only Willowsum sessions", () => {
  const cloud = (extra) => ({ id: "session_01X", ccr: { updated_at: "2026-12-10T12:00:00Z", external_metadata: { usage: { cache_read_tokens: 1_000_000, output_tokens: 100, cost_usd: 1 } }, ...extra } });
  it("cloudInScope: the title (any case), the repository or the project/group match; a visible non-match does not; nothing visible → null", () => {
    assert.equal(cloudInScope(cloud({ title: "Fix WillowSum grid" })), true);
    assert.equal(cloudInScope(cloud({ title: "Other thing", external_metadata: { repo: "minakovval/Willowsum" } })), true);
    assert.equal(cloudInScope(cloud({ title: "Other thing", session_context: { sources: [{ url: "https://github.com/minakovval/Willowsum.git" }] } })), false, "`url` alone is not a repository key");
    assert.equal(cloudInScope(cloud({ title: "Other thing", session_context: { sources: [{ repository_url: "https://github.com/minakovval/Willowsum" }] } })), true);
    assert.equal(cloudInScope(cloud({ title: "Other thing", project_name: "Willowsum" })), true);
    assert.equal(cloudInScope(cloud({ title: "Cooking recipes", external_metadata: { repo: "someone/else" } })), false);
    assert.equal(cloudInScope(cloud({ title: "Mine", external_metadata: { repo: "minakovval/Willowsum-fork" } })), false, "the repository name is matched exactly");
    assert.equal(cloudInScope(cloud({})), null);
  });
  it("owner-day --cloud skips a file whose visible title or repository does not match, and says so without printing the title", () => {
    const dir = tmp("scope-");
    const write = (n, extra) => {
      fs.writeFileSync(path.join(dir, n), JSON.stringify(cloud(extra)));
      return path.join(dir, n);
    };
    const yes = write("a.json", { title: "willowsum: tokens" });
    const no = fs.writeFileSync(path.join(dir, "b.json"), JSON.stringify({ ...cloud({ title: "Private holiday plans" }), id: "session_02Y" })) ?? path.join(dir, "b.json");
    const r = run(["owner-day", "--date", "2026-12-10", "--cloud", yes, "--cloud", no]);
    const recs = r.lines.filter((l) => l.startsWith("{")).map((l) => JSON.parse(l));
    assert.deepEqual(recs.map((x) => x.session), ["session_01X"]);
    assert.match(r.err, /skipped --cloud file 2: not a Willowsum session/);
    assert.ok(!r.out.includes("holiday") && !r.err.includes("holiday"));
  });
});

describe("Category of an owner session («Вимоги» by default) (owner decision 2026-12-11)", () => {
  const dir = () => {
    const d = tmp("work-");
    fs.writeFileSync(path.join(d, `${ID1}.jsonl`), `${call("m1", "2026-12-10T09:00:00Z")}\n`);
    return d;
  };
  it("the default is «Вимоги»; an old record without the field reads as «Вимоги»; a wrong value is not kept", () => {
    const d = dir();
    const [r] = run(["owner-day", "--date", "2026-12-10", "--local", d]).lines.filter((l) => l.startsWith("{")).map((l) => JSON.parse(l));
    assert.equal(r.category, "Вимоги");
    const { category, ...old } = r;
    assert.equal(cleanRecord(old).category, "Вимоги");
    assert.equal(cleanRecord({ ...old, category: "хакнуто | x" }).category, "Вимоги");
    assert.ok(OWNER_CATEGORIES.includes("Вимоги") && OWNER_CATEGORIES.includes("накладні"));
  });
  it("owner-day --category <id>=<category> sets it; an unknown kind or a malformed pair is refused", () => {
    const d = dir();
    const r = run(["owner-day", "--date", "2026-12-10", "--local", d, "--category", `${ID1}=дефект`]);
    assert.equal(JSON.parse(r.lines[0]).category, "дефект");
    const bad = run(["owner-day", "--date", "2026-12-10", "--local", d, "--category", `${ID1}=продукт`]);
    assert.equal(bad.code, 1);
    assert.match(bad.err, /must be one of Вимоги, робота, дефект, накладні, зміна обсягу/);
    assert.equal(run(["owner-day", "--date", "2026-12-10", "--local", d, "--category", "../x=дефект"]).code, 1);
    assert.match(run(["owner-day", "--date", "2026-12-10", "--local", d, "--category", `${"2".repeat(8)}=дефект`]).err, /no such session/);
  });
  it("a category set by hand survives the same session's later record; an explicit --category overrides it", () => {
    const d = dir();
    const j = path.join(d, "j.jsonl");
    run(["owner-day", "--date", "2026-12-10", "--local", d, "--jsonl", j, "--category", `${ID1}=накладні`]);
    fs.appendFileSync(path.join(d, `${ID1}.jsonl`), `${call("m2", "2026-12-10T20:00:00Z")}\n`);
    run(["owner-day", "--date", "2026-12-10", "--local", d, "--jsonl", j]);
    const lines = fs.readFileSync(j, "utf8").trim().split("\n");
    assert.equal(lines.length, 1, "updated, not added");
    assert.deepEqual([JSON.parse(lines[0]).category, JSON.parse(lines[0]).output], ["накладні", 100]);
    run(["owner-day", "--date", "2026-12-10", "--local", d, "--jsonl", j, "--category", `${ID1}=робота`]);
    assert.equal(JSON.parse(fs.readFileSync(j, "utf8")).category, "робота");
  });
  it("owner-import --category sets the category in the journal and in the #180 table column", () => {
    const d = tmp("work-imp-");
    const c = path.join(d, "c.json");
    const b = path.join(d, "body.md");
    fs.writeFileSync(c, JSON.stringify([[{ user: { login: "minakovval" }, author_association: "OWNER", body: JSON.stringify(rec(1)) }]]));
    fs.writeFileSync(b, "# 180\n");
    assert.equal(run(["owner-import", "--comments", c, "--body", b, "--category", "s1=зміна обсягу"]).code, 0);
    const body = fs.readFileSync(b, "utf8");
    assert.match(body, /\| ≈ USD \| Категорія \|/);
    assert.match(body, /\| локальна \| s1 \|.* \| зміна обсягу \|$/m);
  });
  it("the #180 table gets the column; an old table (without it) is upgraded with «Вимоги» in its rows", () => {
    const oldTable = "# 180\n\n### Сесії власника\n\n| Дата | Джерело | Сесія | Назва | Сенс | Input | Cache read | Output | ≈ USD |\n| --- | --- | --- | --- | --- | ---: | ---: | ---: | ---: |\n| 2026-12-09 | локальна | s0 | — | — | 1 | 1 000 | 1 | 1,00 |\n| 2026-12-09 | разом | 1 сес. | | | 1 | 1 000 | 1 | 1,00 |\n";
    const res = addToBodyTable(oldTable, [cleanRecord(rec(1, { category: "дефект" }))]);
    assert.match(res.body, /\| ≈ USD \| Категорія \|\n\| --- .* \| --- \|\n/);
    assert.match(res.body, /\| s0 \| — \| — \| 1 \| 1 000 \| 1 \| 1,00 \| Вимоги \|/);
    assert.match(res.body, /\| разом \| 1 сес\. \| \| \| 1 \| 1 000 \| 1 \| 1,00 \| — \|/);
    assert.match(res.body, /\| s1 \|.* \| дефект \|\n/);
  });
  it("the dashboard counts an owner session under its category («Вимоги» by default, a work kind on override) and still shows it as «сесії власника»; the view shows it", () => {
    const weeks = limitWeeks([{ date: "2026-12-03", resetAt: "2026-12-06T10:00:00Z", at: "2026-12-03T10:00:00Z", weeklyUsedPct: 10, projectTokens: 1 }]);
    const T = (n) => ({ input: n, cacheWrite: 0, cacheRead: 0, output: 0 });
    const own = (n, work) => ({ schema: 2, kind: "owner-session", date: "2026-12-02", source: "local", session: `s${n}`, ...(work ? { category: work } : {}), tokens: [{ model: "m", ...T(100) }], output: 0, usd: null });
    const s = tokenShares([own(1, "накладні"), own(2, "зміна обсягу"), own(3, "дефект"), own(4)], weeks);
    const w = s.weeks[0];
    assert.deepEqual([w.overhead, w.scope, w.work, w.requirements, w.owner, w.total], [100, 100, 100, 100, 400, 400]);
    assert.equal(w.ownerShare, 1);
    const view = renderView([own(1, "накладні"), own(4)], PRICES).join("\n");
    assert.match(view, /сесія власника local s1 \| накладні \|/);
    assert.match(view, /сесія власника local s4 \| Вимоги \|/);
  });
});

describe("review round 1 of #1501", () => {
  it("owner-import: a category set by hand in the #180 table is not reset by a later default record; a named one wins", () => {
    const dir = tmp("cat-tbl-");
    const b = path.join(dir, "body.md");
    const c = path.join(dir, "c.json");
    fs.writeFileSync(b, addToBodyTable("x\n", [cleanRecord(rec(1, { category: "дефект" }))]).body);
    fs.writeFileSync(c, JSON.stringify([[{ user: { login: "minakovval" }, author_association: "OWNER", body: JSON.stringify(cleanRecord(rec(1, { tokens: [{ model: "opus", input: 1, cacheWrite: 0, cacheRead: 9000, output: 9 }], output: 9 }))) }]]));
    assert.equal(run(["owner-import", "--comments", c, "--body", b]).code, 0);
    const row = fs.readFileSync(b, "utf8").split("\n").find((l) => l.includes("| s1 |"));
    assert.match(row, /9 000/);
    assert.match(row, /\| дефект \|$/);
    assert.equal(run(["owner-import", "--comments", c, "--body", b, "--category", "s1=накладні"]).code, 0);
    assert.match(fs.readFileSync(b, "utf8").split("\n").find((l) => l.includes("| s1 |")), /\| накладні \|$/);
  });
  it("the hook: an old .sent line (key only) is not posted again, and gets the signature", () => {
    const dir = tmp("oldsent-");
    const file = path.join(dir, `${ID1}.jsonl`);
    const queue = path.join(dir, "q.jsonl");
    const posts = [];
    const ctx = { env: { WILLOWSUM_OWNER_QUEUE: queue }, gh: (args) => (args[1] === "user" ? "minakovval\n" : (posts.push(args.at(-1)), "")), prices: PRICES, stderr: () => {} };
    const input = JSON.stringify({ session_id: ID1, transcript_path: file });
    fs.writeFileSync(file, `${call("m1", "2026-12-10T09:00:00Z")}\n`);
    assert.equal(handle(input, ctx), "posted");
    const [key, sig] = fs.readFileSync(`${queue}.sent`, "utf8").trim().split("\t");
    fs.writeFileSync(`${queue}.sent`, `${key}\n`);
    assert.equal(handle(input, ctx), "no-calls");
    assert.equal(posts.length, 1);
    assert.equal(fs.readFileSync(`${queue}.sent`, "utf8"), `${key}\n${key}\t${sig}\n`);
    fs.appendFileSync(file, `${call("m2", "2026-12-10T20:00:00Z", 5000)}\n`);
    assert.equal(handle(input, ctx), "posted", "a later change is posted again");
  });
  it("batch: a window across 00:00 UTC counts the owner sessions of both days; --day names one day", () => {
    const dir = tmp("day2-");
    fs.mkdirSync(path.join(dir, "lead", "subagents"), { recursive: true });
    fs.writeFileSync(`${dir}/lead.jsonl`, `${call("l1", "2026-01-02T23:00:00Z")}\n`);
    fs.writeFileSync(`${dir}/body.md`, fixture("body180.md"));
    const snap = (n, at, cr, out, usd) => fs.writeFileSync(`${dir}/${n}.json`, JSON.stringify({ at, usage: { cache_read_tokens: cr, output_tokens: out, cost_usd: usd } }));
    snap("s", "2026-01-02T22:00:00Z", 0, 0, 0);
    snap("e", "2026-01-03T02:00:00Z", 6_000_000, 1000, 2);
    const o = (day, cr) => JSON.stringify(cleanRecord(rec(day === "2026-01-02" ? 1 : 2, { date: day, tokens: [{ model: "opus", input: 1, cacheWrite: 0, cacheRead: cr, output: 10 }], output: 10, usd: 1 })));
    fs.writeFileSync(`${dir}/j.jsonl`, `${o("2026-01-02", 1_000_000)}\n${o("2026-01-03", 2_000_000)}\n`);
    const argv = ["batch", "--lead", `${dir}/lead.jsonl`, "--body", `${dir}/body.md`, "--start", `${dir}/s.json`, "--end", `${dir}/e.json`, "--segment", "ведучий 7", "--dry-run", "--jsonl", `${dir}/j.jsonl`];
    const line = (r) => r.lines.find((l) => l.startsWith("Разом за добу"));
    assert.match(line(run(argv)), /^Разом за добу 2026-01-02 … 2026-01-03: .*Сесії власника 2 сес\., cache read 3,0 млн, output 20, ≈ USD 2,00; разом cache read 9,0 млн/);
    assert.match(line(run([...argv, "--day", "2026-01-02"])), /Разом за добу 2026-01-02: .*Сесії власника 1 сес\., cache read 1,0 млн/);
  });
});
