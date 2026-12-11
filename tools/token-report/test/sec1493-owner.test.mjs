// Створено: 2026-12-11
// Security review of #1493 (owner sessions, public #180): redact gaps, untrusted #180 comment authors, Markdown/HTML in
// the body table, the hook in a clone of the public repo, the queue file mode. Values that look like secrets are built at
// runtime (gitleaks). Run: node --test tools/token-report
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { main } from "../lib.mjs";
import { handle } from "../hooks/owner-session-end.mjs";
import { addToBodyTable, cleanRecord, redact } from "../owner.mjs";
import { OPUS } from "./ids.mjs";

const PRICES = JSON.parse(fs.readFileSync(new URL("../prices.json", import.meta.url), "utf8"));
const ID = "44444444-4444-4444-8444-444444444444";
const j = (...p) => p.join("");
const rec = (title) => ({ schema: 2, kind: "owner-session", date: "2026-12-10", source: "local", session: "s1", title, purpose: "", tokens: [{ model: "opus", input: 1, cacheWrite: 0, cacheRead: 1, output: 1 }], output: 1, usd: 1 });
const run = (argv) => {
  const out = [];
  const err = [];
  const code = main(argv, { stdout: (s) => out.push(s), stderr: (s) => err.push(s), gh: () => assert.fail("no gh") });
  return { code, out: out.join("\n"), err: err.join("\n") };
};

describe("security #1493: redact", () => {
  it("removes bare URLs with a path or query, IPv4/IPv6, key fingerprints, phone numbers, password phrases (en, uk), live/test keys and < >", () => {
    const cases = [
      ["see example.com/reset?sig=Zx81kq ok", "see ok"],
      ["www.example.org/x?code=4411 ok", "ok"],
      ["server 192.168.1.17 and 141.144.12.9:22 ok", "server and ok"],
      ["fe80::1ff:fe23:4567:890a ok", "ok"],
      [`fp ${Array.from({ length: 16 }, (_, i) => (i * 17).toString(16).padStart(2, "0")).join(":")} ok`, "fp ok"],
      ["call +380 67 123 45 67 ok", "call ok"],
      [j("пароль", ": ", "Hunter2xyz ok"), "ok"],
      [j("my pass", "word is ", "Hunter2xyz ok"), "my ok"],
      [j("rk", "_live_", "abcdefghijklmnop1234 ok"), "ok"],
      ["<!-- hide <img src=x> ok", "!-- hide img src=x ok"],
    ];
    for (const [input, want] of cases) assert.equal(redact(input, 200), want, input);
  });
  it("keeps what «сенс» needs: times, requirement IDs, #N, branch names", () => {
    assert.equal(redact("09:00:00 CMP-61 #1489 claude/feat-x", 200), "09:00:00 CMP-61 #1489 claude/feat-x");
  });
});

describe("security #1493: owner-import trusts only the owner's comments", () => {
  const line = (session, usd) => JSON.stringify({ ...rec("t"), session, usd });
  const setup = (comments) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sec1493-"));
    const c = path.join(dir, "c.json");
    fs.writeFileSync(c, typeof comments === "string" ? comments : JSON.stringify(comments));
    return { dir, c, jsonl: path.join(dir, "j.jsonl") };
  };
  it("a record in a comment by another login, or by the owner's login without OWNER association, is ignored", () => {
    const t = setup([
      [{ user: { login: "stranger" }, author_association: "NONE", body: line("evil", 999999) }],
      [{ user: { login: "minakovval" }, author_association: "CONTRIBUTOR", body: line("odd", 5) }, { user: { login: "minakovval" }, author_association: "OWNER", body: line("good", 1) }],
    ]);
    assert.equal(run(["owner-import", "--comments", t.c, "--jsonl", t.jsonl]).code, 0);
    const got = fs.readFileSync(t.jsonl, "utf8").trim().split("\n").map((l) => JSON.parse(l).session);
    assert.deepEqual(got, ["good"]);
  });
  it("bodies without authors (the old `--jq '.[].body'` text) are refused, not trusted", () => {
    const t = setup(line("evil", 999999));
    assert.notEqual(run(["owner-import", "--comments", t.c, "--jsonl", t.jsonl]).code, 0);
    assert.ok(!fs.existsSync(t.jsonl));
  });
});

describe("security #1493: cleanRecord", () => {
  it("refuses a date that is not YYYY-MM-DD (it goes into a table cell unescaped) and a negative or non-numeric USD", () => {
    for (const date of ["2026-12-10 | x | y", "<!--", "", undefined]) assert.equal(cleanRecord({ ...rec("t"), date }), null, String(date));
    for (const usd of [-1, "1", Number.NaN, Infinity]) assert.equal(cleanRecord({ ...rec("t"), usd }), null, String(usd));
    assert.notEqual(cleanRecord({ ...rec("t"), usd: null }), null);
  });
});

describe("security #1493: the #180 body table renders no Markdown, HTML or mentions from a title", () => {
  it("title and «сенс» are code spans; an HTML comment cannot hide the rest of the body", () => {
    const { body } = addToBodyTable("# 180\n", [{ ...rec(redact("<!-- @someone [pay](evil.example/x) *b*", 80)), purpose: "гілка a/b; #1" }]);
    const row = body.split("\n").find((l) => l.startsWith("| 2026-12-10 | локальна | s1 |"));
    const cells = row.split("|").map((c) => c.trim());
    assert.match(cells[4], /^`[^`<>]*`$/);
    assert.equal(cells[5], "`гілка a/b; #1`");
    assert.ok(!body.includes("<!--"));
  });
});

describe("security #1493: SessionEnd hook in a clone of the public repo", () => {
  const setup = () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sec1493-hook-"));
    const call = JSON.stringify({ type: "assistant", timestamp: "2026-12-10T09:00:00Z", message: { id: "m1", model: OPUS, usage: { input_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 1, output_tokens: 1 } } });
    fs.writeFileSync(path.join(dir, `${ID}.jsonl`), `${JSON.stringify({ type: "user", message: { content: "a contributor's own prompt" } })}\n${call}\n`);
    const queue = path.join(dir, "q", "queue.jsonl");
    const stdin = JSON.stringify({ session_id: ID, transcript_path: path.join(dir, `${ID}.jsonl`) });
    return { queue, stdin, ctx: (gh) => ({ env: { WILLOWSUM_OWNER_QUEUE: queue }, gh, prices: PRICES, stderr: () => {} }) };
  };
  it("another gh login: nothing is posted and nothing is queued", () => {
    const t = setup();
    const calls = [];
    const gh = (args) => (calls.push(args), args[1] === "user" ? "someone-else\n" : "");
    assert.equal(handle(t.stdin, t.ctx(gh)), "not-owner");
    assert.ok(!calls.some((a) => a.includes("POST")));
    assert.ok(!fs.existsSync(t.queue));
  });
  it("unknown login (gh fails): queued, never posted; the queue file is readable by its user only", () => {
    const t = setup();
    assert.equal(handle(t.stdin, t.ctx(() => { throw new Error("gh: not logged in"); })), "queued");
    if (process.platform !== "win32") assert.equal(fs.statSync(t.queue).mode & 0o777, 0o600);
  });
  it("the owner's login: posted", () => {
    const t = setup();
    const posts = [];
    const gh = (args) => (args[1] === "user" ? "minakovval\n" : (posts.push(args.at(-1)), ""));
    assert.equal(handle(t.stdin, t.ctx(gh)), "posted");
    assert.equal(posts.length, 1);
  });
});
