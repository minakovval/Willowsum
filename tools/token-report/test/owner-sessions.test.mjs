// Створено: 2026-12-11
// Owner sessions (owner, 2026-12-11): `owner-day`, `owner-import`, the SessionEnd hook. Synthetic transcripts only; no network.
// Run: node --test tools/token-report
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { main } from "../lib.mjs";
import { handle, parseInput } from "../hooks/owner-session-end.mjs";
import { addToBodyTable, cleanRecord, recordsInText, redact } from "../owner.mjs";
import { OPUS, SONNET } from "./ids.mjs";

const MARKER = "SECRET-MARKER-7f3a";
const ID1 = "11111111-1111-4111-8111-111111111111";
const ID2 = "22222222-2222-4222-8222-222222222222";
const HOOK = fileURLToPath(new URL("../hooks/owner-session-end.mjs", import.meta.url));
const SETTINGS = fileURLToPath(new URL("../../../.claude/settings.json", import.meta.url));
const PRICES = JSON.parse(fs.readFileSync(new URL("../prices.json", import.meta.url), "utf8"));

const call = (id, model, at, u = {}) => JSON.stringify({
  type: "assistant",
  timestamp: at,
  cwd: `/home/${MARKER}/proj`,
  gitBranch: "claude/feat-x",
  message: { id, model, role: "assistant", content: [{ type: "text", text: `prompt ${MARKER}` }], usage: { input_tokens: 10, cache_creation_input_tokens: 100, cache_read_input_tokens: 1000, output_tokens: 50, ...u } },
});
const user = [
  JSON.stringify({ type: "user", timestamp: "2026-12-10T08:00:00Z", message: { role: "user", content: "Fix the grid in CMP-61, see #1489" } }),
  JSON.stringify({ type: "user", timestamp: "2026-12-10T08:05:00Z", message: { role: "user", content: `later prompt ${MARKER} about #999 and ZZZ-9` } }),
].join("\n");

function projectDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "owner-"));
  fs.writeFileSync(path.join(dir, `${ID1}.jsonl`), [user, call("m1", OPUS, "2026-12-10T09:00:00Z"), call("m1", OPUS, "2026-12-10T09:00:01Z"), call("m2", SONNET, "2026-12-10T10:00:00Z"), call("m3", OPUS, "2026-12-11T00:00:00Z")].join("\n") + "\n");
  fs.mkdirSync(path.join(dir, ID1, "subagents"), { recursive: true });
  fs.writeFileSync(path.join(dir, ID1, "subagents", "agent-a.jsonl"), `${call("sub1", OPUS, "2026-12-10T11:00:00Z")}\n`);
  fs.writeFileSync(path.join(dir, `${ID2}.jsonl`), `${call("n1", SONNET, "2026-12-09T09:00:00Z")}\n`);
  fs.writeFileSync(path.join(dir, `${MARKER}.jsonl`), `${call("x1", OPUS, "2026-12-10T09:00:00Z")}\n`);
  return dir;
}

function run(argv, extra = {}) {
  const out = [];
  const err = [];
  const code = main(argv, { stdout: (s) => out.push(s), stderr: (s) => err.push(s), gh: () => assert.fail("no gh"), ...extra });
  return { code, out: out.join("\n"), err: err.join("\n"), lines: out };
}

describe("owner-day --local", () => {
  it("one record per session for the UTC day: each message.id once, subagents included, model families, USD by the table", () => {
    const dir = projectDir();
    const r = run(["owner-day", "--date", "2026-12-10", "--local", dir]);
    assert.equal(r.code, 0);
    const recs = r.lines.filter((l) => l.startsWith("{")).map((l) => JSON.parse(l));
    assert.equal(recs.length, 1);
    const [a] = recs;
    assert.deepEqual([a.kind, a.source, a.session, a.date], ["owner-session", "local", ID1, "2026-12-10"]);
    // the subagent's call is its own role row (a); the totals by model are the same as before the roles (owner, 2026-12-11)
    assert.deepEqual(a.tokens.find((t) => t.model === "opus" && t.role === "a"), { role: "a", model: "opus", input: 10, cacheWrite: 100, cacheRead: 1000, output: 50 });
    const opus = a.tokens.filter((t) => t.model === "opus").reduce((x, t) => ({ input: x.input + t.input, cacheWrite: x.cacheWrite + t.cacheWrite, cacheRead: x.cacheRead + t.cacheRead, output: x.output + t.output }), { input: 0, cacheWrite: 0, cacheRead: 0, output: 0 });
    assert.deepEqual(opus, { input: 20, cacheWrite: 200, cacheRead: 2000, output: 100 });
    assert.equal(a.tokens.find((t) => t.model === "sonnet").output, 50);
    assert.equal(a.output, 150);
    const usd = (2000 * 0.2 + 200 * 5 + 20 * 4 + 100 * 20) / 1e6 + (1000 * 0.1 + 100 * 2.5 + 10 * 2 + 50 * 10) / 1e6;
    assert.equal(a.usd, Math.round(usd * 100) / 100);
    assert.match(r.lines.at(-1), /^Сесії власника 2026-12-10: 1 \(local 1, cloud 0\)/);
  });

  it("no title entry → title null («—»), never the start of the first prompt; «сенс» = branch, #N and requirement IDs found mechanically", () => {
    const dir = projectDir();
    const [a] = run(["owner-day", "--date", "2026-12-10", "--local", dir]).lines.filter((l) => l.startsWith("{")).map((l) => JSON.parse(l));
    assert.equal(a.title, null);
    assert.equal(a.purpose, "гілка claude/feat-x; #1489, #999; CMP-61, ZZZ-9");
  });

  it("a title entry of the transcript wins; an e-mail, a token, a URL and a home path in it are redacted", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "owner-"));
    const title = `Mail me@example.com token ghp_abcdefghijklmnop1234 https://x.io/a?k=secretvalue1 /home/someone/proj sk-abcdef123456 ${["AK", "IA", "ABCDEFGHIJKLMNOP"].join("")} deadbeefdeadbeefdeadbeefdeadbeef done`;
    fs.writeFileSync(path.join(dir, `${ID1}.jsonl`), `${JSON.stringify({ type: "ai-title", aiTitle: title })}\n${call("m1", OPUS, "2026-12-10T09:00:00Z")}\n`);
    const r = run(["owner-day", "--date", "2026-12-10", "--local", dir]);
    const [a] = r.lines.filter((l) => l.startsWith("{")).map((l) => JSON.parse(l));
    assert.equal(a.title, "Mail token done");
    for (const bad of ["example.com", "ghp_", "secretvalue", "someone", "sk-abc", "AKIA", "deadbeef"]) assert.ok(!r.out.includes(bad), bad);
  });

  it("redact: caps the length, removes pipes and control characters", () => {
    assert.equal(redact("a|b\nc", 80), "a b c");
    assert.equal(redact("x".repeat(10) + " tail", 8), "xxxxxxx…");
    assert.equal(redact("see C:\\Users\\bob\\f and ~/secret/x ok", 80), "see and ok");
  });

  it("PRIVACY: the rest of the transcript (later prompts, answers, cwd, file name) never reaches stdout, stderr, the journal or the comment", () => {
    const dir = projectDir();
    const jsonl = path.join(dir, "j.jsonl");
    let posted = "";
    const r = run(["owner-day", "--date", "2026-12-10", "--local", dir, "--jsonl", jsonl, "--post"], { gh: (args) => { posted = args.join("\n"); return ""; } });
    assert.equal(r.code, 0);
    assert.ok(posted.includes(ID1));
    for (const text of [r.out, r.err, fs.readFileSync(jsonl, "utf8"), posted]) assert.ok(!text.includes(MARKER));
    const bad = run(["owner-day", "--date", "2026-12-10", "--local", dir, "--cloud", path.join(dir, `${MARKER}.json`)]);
    assert.notEqual(bad.code, 0);
    assert.ok(!bad.out.includes(MARKER) && !bad.err.includes(MARKER));
  });

  it("a session id already in the journal for that date is skipped (not printed, not posted, not appended twice)", () => {
    const dir = projectDir();
    const jsonl = path.join(dir, "j.jsonl");
    run(["owner-day", "--date", "2026-12-10", "--local", dir, "--jsonl", jsonl]);
    const again = run(["owner-day", "--date", "2026-12-10", "--local", dir, "--jsonl", jsonl, "--post"]);
    assert.equal(again.lines.filter((l) => l.startsWith("{")).length, 0);
    assert.match(again.err, /skipped/);
    assert.equal(fs.readFileSync(jsonl, "utf8").trim().split("\n").length, 1);
    const other = run(["owner-day", "--date", "2026-12-09", "--local", dir, "--jsonl", jsonl]);
    assert.equal(fs.readFileSync(jsonl, "utf8").trim().split("\n").length, 2);
    assert.match(other.out, new RegExp(ID2));
  });

  it("--exclude leaves a session out (a lead that runs locally)", () => {
    const dir = projectDir();
    assert.equal(run(["owner-day", "--date", "2026-12-10", "--local", dir, "--exclude", ID1]).lines.filter((l) => l.startsWith("{")).length, 0);
  });
});

describe("owner-day --cloud, --post", () => {
  const snap = { id: "session_01AbC", ccr: { title: "Willowsum plan BUD-02 for #180 owner@example.com", updated_at: "2026-12-10T12:00:00Z", external_metadata: { usage: { cache_read_tokens: 5_000_000, output_tokens: 20_000, cost_usd: 3.456 } } } };
  it("a saved get_session result gives a cloud record with its snapshot numbers and its redacted title", () => {
    const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "cloud-")), "s.json");
    fs.writeFileSync(f, JSON.stringify(snap));
    const r = run(["owner-day", "--date", "2026-12-10", "--cloud", f]);
    const rec = JSON.parse(r.lines[0]);
    assert.deepEqual([rec.source, rec.session, rec.output, rec.usd], ["cloud", "session_01AbC", 20_000, 3.46]);
    assert.equal(rec.tokens[0].cacheRead, 5_000_000);
    assert.equal(rec.title, "Willowsum plan BUD-02 for #180");
    assert.equal(rec.purpose, "#180; BUD-02");
    assert.ok(!r.out.includes("example.com"));
  });
  it("without gh the comment text is printed to paste; a failing post does not fail the run", () => {
    const dir = projectDir();
    const r = run(["owner-day", "--date", "2026-12-10", "--local", dir, "--post"], { gh: () => { throw new Error("ENOENT"); } });
    assert.equal(r.code, 0);
    assert.match(r.out, /paste this comment into #180/);
    assert.match(r.out, /```jsonl/);
  });
});

describe("owner-import and the body table", () => {
  it("reads the records of #180 comments into the journal (strictly: junk lines and bad numbers are ignored) and adds one row per day and source", () => {
    const dir = projectDir();
    const comment = run(["owner-day", "--date", "2026-12-10", "--local", dir, "--post"], { gh: () => { throw new Error("x"); } }).out;
    const text = `${comment}\n{"schema":2,"kind":"owner-session","date":"2026-12-10","source":"local","session":"../etc","tokens":[]}\nnoise ${MARKER}\n`;
    assert.equal(recordsInText(text).length, 1);
    assert.equal(cleanRecord({ ...recordsInText(text)[0], tokens: [{ model: "opus", input: "x", cacheWrite: 0, cacheRead: 0, output: 0 }] }), null);
    const c = path.join(dir, "c.txt");
    const j = path.join(dir, "j.jsonl");
    const b = path.join(dir, "body.md");
    fs.writeFileSync(c, JSON.stringify([[{ user: { login: "minakovval" }, author_association: "OWNER", body: text }]]));
    fs.writeFileSync(b, "# #180\n\n| PR | x |\n| --- | --- |\n| 1 | 2 |\n");
    assert.equal(run(["owner-import", "--comments", c, "--jsonl", j, "--body", b]).code, 0);
    run(["owner-import", "--comments", c, "--jsonl", j, "--body", b]);
    assert.equal(fs.readFileSync(j, "utf8").trim().split("\n").length, 1);
    const body = fs.readFileSync(b, "utf8");
    assert.equal((body.match(new RegExp(`\\| 2026-12-10 \\| локальна \\| ${ID1} \\| — \\|`, "g")) ?? []).length, 1);
    assert.match(body, /\| 2026-12-10 \| разом \| 1 сес\. \|/);
    assert.match(body, /\| Дата \| Джерело \| Сесія \| Назва \| Сенс \| Input \| Cache read \| Output \| ≈ USD \|/);
    assert.ok(body.startsWith("# #180\n\n| PR | x |\n| --- | --- |\n| 1 | 2 |\n"));
  });
  it("rows are added, never rewritten: an existing session stays as it is; new sessions get rows and a day total", () => {
    const rec = (n) => ({ schema: 2, kind: "owner-session", date: "2026-12-10", source: "local", session: `s${n}`, tokens: [{ model: "opus", input: 1, cacheWrite: 0, cacheRead: n, output: 1 }], output: 1, usd: 1 });
    const first = addToBodyTable("body\n", [rec(1)]).body;
    const second = addToBodyTable(first, [rec(1), rec(2)]);
    assert.equal(second.added, 1);
    assert.ok(second.body.startsWith(first.replace(/\n$/, "")));
    assert.match(second.body, /\| 2026-12-10 \| разом \| 1 сес\. \|/);
  });
});

describe("SessionEnd hook", () => {
  const asOwner = (f) => (args) => (args[1] === "user" ? "minakovval\n" : f(args));
  const ctx = (over = {}) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hook-"));
    return { dir, queue: path.join(dir, "queue.jsonl"), ctx: { env: { WILLOWSUM_OWNER_QUEUE: path.join(dir, "queue.jsonl") }, gh: asOwner(() => ""), prices: PRICES, stderr: () => {}, ...over } };
  };
  const input = (dir, extra = {}) => JSON.stringify({ session_id: ID1, transcript_path: path.join(dir, `${ID1}.jsonl`), hook_event_name: "SessionEnd", ...extra });

  it("parses transcript_path and session_id from stdin; refuses junk and subagent transcripts", () => {
    assert.deepEqual(parseInput(input("/p")), { transcript: `/p/${ID1}.jsonl`, id: ID1 });
    assert.equal(parseInput("not json"), null);
    assert.equal(parseInput(JSON.stringify({ session_id: ID1 })), null);
    assert.equal(parseInput(JSON.stringify({ transcript_path: "/p/evil.jsonl", session_id: "x" })), null);
    assert.equal(parseInput(JSON.stringify({ transcript_path: `/p/${ID1}/subagents/${ID2}.jsonl` })).skip, "subagent");
    assert.equal(parseInput(input("/p", { agent_id: "a" })).skip, "subagent");
  });
  it("does nothing in a cloud session (CLAUDE_CODE_REMOTE): no gh call, no queue file", () => {
    const dir = projectDir();
    const t = ctx();
    t.ctx.env.CLAUDE_CODE_REMOTE = "true";
    t.ctx.gh = () => assert.fail("gh in the cloud");
    assert.equal(handle(input(dir), t.ctx), "remote");
    assert.ok(!fs.existsSync(t.queue));
    const r = spawnSync(process.execPath, [HOOK], { input: input(dir), encoding: "utf8", env: { ...process.env, CLAUDE_CODE_REMOTE: "true", WILLOWSUM_GH: "/nonexistent/gh", WILLOWSUM_OWNER_QUEUE: t.queue } });
    assert.deepEqual([r.status, r.stdout, r.stderr], [0, "", ""]);
    assert.ok(!fs.existsSync(t.queue));
  });
  it("posts all days of the session in one comment, then dedups by session id and day", () => {
    const dir = projectDir();
    const t = ctx();
    const posts = [];
    t.ctx.gh = asOwner((args) => { posts.push(args.at(-1)); return ""; });
    assert.equal(handle(input(dir), t.ctx), "posted");
    assert.equal(posts.length, 1);
    assert.equal(recordsInText(posts[0]).map((r) => r.date).join(), "2026-12-10,2026-12-11");
    assert.ok(!posts[0].includes(MARKER));
    assert.doesNotMatch(posts[0], /Fix the grid/);
    assert.equal(handle(input(dir), t.ctx), "no-calls");
    assert.equal(posts.length, 1);
  });
  it("without a working gh the records go to the queue file; the next run with gh posts them and clears it", () => {
    const dir = projectDir();
    const t = ctx({ gh: () => { throw new Error("gh: not found"); } });
    assert.equal(handle(input(dir), t.ctx), "queued");
    const queued = fs.readFileSync(t.queue, "utf8");
    assert.equal(queued.trim().split("\n").length, 2);
    assert.ok(!queued.includes(MARKER));
    const posts = [];
    t.ctx.gh = asOwner((args) => { posts.push(args.at(-1)); return ""; });
    const other = JSON.stringify({ session_id: ID2, transcript_path: path.join(dir, `${ID2}.jsonl`) });
    assert.equal(handle(other, t.ctx), "posted");
    assert.equal(recordsInText(posts[0]).length, 3);
    assert.ok(!fs.existsSync(t.queue));
  });
  it("the process exits 0 with empty stdout on garbage input and when gh does not exist", () => {
    const t = ctx();
    const env = { ...process.env, CLAUDE_CODE_REMOTE: "", WILLOWSUM_GH: "/nonexistent/gh", WILLOWSUM_OWNER_QUEUE: t.queue };
    for (const stdin of ["", "{", JSON.stringify({ transcript_path: "/nope/x.jsonl" })]) {
      const r = spawnSync(process.execPath, [HOOK], { input: stdin, encoding: "utf8", env });
      assert.equal(r.status, 0);
      assert.equal(r.stdout, "");
    }
    const dir = projectDir();
    const r = spawnSync(process.execPath, [HOOK], { input: input(dir), encoding: "utf8", env });
    assert.equal(r.status, 0);
    assert.equal(r.stdout, "");
    assert.ok(fs.existsSync(t.queue));
    assert.ok(!r.stderr.includes(MARKER));
  });
  it("settings.json registers it as a SessionEnd command with a short timeout, and no permission is touched", () => {
    const s = JSON.parse(fs.readFileSync(SETTINGS, "utf8"));
    const h = s.hooks.SessionEnd[0].hooks[0];
    assert.match(h.command, /tools\/token-report\/hooks\/owner-session-end\.mjs/);
    assert.ok(h.timeout <= 30);
    assert.equal(s.permissions, undefined);
  });
});
