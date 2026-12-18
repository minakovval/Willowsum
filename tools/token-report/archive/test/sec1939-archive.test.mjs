// Створено: 2026-12-18
// PRC-02, A11 (АН-13): security tests from the security review of PR #1939. Every value is synthetic and built from
// parts at run time; e-mails and addresses use reserved ranges. Each test failed on 9d86272 and passes with the fix.
// Run: node --test tools/token-report/archive/test/sec1939-archive.test.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { archivePr, prune } from "../archive.mjs";
import { parseRun } from "../index.mjs";
import { scrubText, scrubTranscript } from "../scrub.mjs";

const rep = (c, n) => c.repeat(n);
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "sec1939-"));
const cfg = (dir) => ({ archiveDir: dir, maxPartBytes: 5000, retentionDays: 30 });
const gh = () => ["gh", "p_", rep("a1B2", 9)].join("");
const body = () => rep("Qw7k", 6);
const leaks = (out, secret) => assert.ok(!out.includes(secret), "secret survived scrubbing");

describe("АН-13 sec: scrubber catches every secret form", () => {
  it("АН-13 sec: a secret under a secret-named JSON key is redacted whatever its shape", () => {
    const v = `${body()}!`;
    const r = scrubTranscript(JSON.stringify({ toolUseResult: { api_key: v, password: v, nested: [{ client_secret: v }] } }));
    assert.equal(r.ok, true);
    leaks(r.lines[0], body());
  });

  it("АН-13 sec: base64 of a token in tool output is redacted", () => {
    leaks(scrubText(`out: ${Buffer.from(gh()).toString("base64")}`), Buffer.from(gh()).toString("base64"));
  });

  it("АН-13 sec: a token wrapped across lines is redacted whole", () => {
    const t = gh();
    const out = scrubText(`${t.slice(0, 20)}\n    ${t.slice(20)}`);
    leaks(out, t.slice(0, 20));
    leaks(out, t.slice(20));
  });

  it("АН-13 sec: passwords with symbols or short values after a secret key are redacted", () => {
    for (const s of [`PGPASSWORD=${rep("Ab3!", 3)}`, `password: "${rep("Xy7!", 6)}"`, `pass_phrase=${rep("Ab3!", 4)}`]) leaks(scrubText(s), s.split(/[=:]\s*"?/)[1].replace(/"$/, ""));
  });

  it("АН-13 sec: credentials inside a connection URL are redacted", () => {
    const pw = rep("Zq8k", 3);
    leaks(scrubText(`postgres://app:${pw}@localhost:5432/db`), pw);
  });

  it("АН-13 sec: Authorization headers of any scheme and case are redacted", () => {
    const v = rep("abcd1234", 5);
    for (const h of [`Authorization: token ${v}`, `authorization: basic ${v}`, `authorization: Bearer ${v}`]) leaks(scrubText(h), v);
  });

  it("АН-13 sec: a bare Bearer or Basic credential without a header name is redacted, any case", () => {
    const v = rep("abcd1234", 5);
    for (const h of [`curl -H "Bearer ${v}"`, `send bearer ${v}`, `BASIC ${v}`]) leaks(scrubText(h), v);
  });

  it("АН-13 sec: an IPv4-mapped IPv6 address leaves no octets", () => {
    const out = scrubText("from ::ffff:203.0.113.9 ok");
    leaks(out, "113.9");
    leaks(out, "203.0");
  });

  it("АН-13 sec: other service tokens (Slack, Google, npm, GitLab, Stripe) are redacted", () => {
    const toks = [["xo", "xb-", rep("1234", 3), "-", rep("abcd", 6)], ["AI", "za", rep("Sy0_", 9)], ["np", "m_", rep("aB3d", 9)], ["gl", "pat-", rep("aB3d", 6)], ["sk", "_live_", rep("aB3d", 6)]].map((p) => p.join(""));
    for (const t of toks) leaks(scrubText(`x ${t} y`), t);
  });

  it("АН-13 sec: AWS temporary and fine-grained GitHub token kinds are redacted", () => {
    for (const t of [["AS", "IA", rep("Q", 16)], ["gh", "s_", rep("aB3d", 9)], ["github", "_pat_", rep("aB3d", 8)]].map((p) => p.join(""))) leaks(scrubText(`x ${t} y`), t);
  });

  it("АН-13 sec: scrubbing settles: a second pass over a scrubbed transcript changes nothing", () => {
    const v = `${body()}!`;
    const r = scrubTranscript(JSON.stringify({ a: `${gh()} ${Buffer.from(gh()).toString("base64")} password=${v} ::ffff:203.0.113.9`, api_key: v }));
    assert.equal(r.ok, true);
    assert.equal(scrubTranscript(r.lines[0]).lines[0], r.lines[0]);
  });
});

describe("АН-13 sec: paths stay inside the archive", () => {
  const log = () => {
    const f = path.join(tmp(), "a.jsonl");
    fs.writeFileSync(f, `${JSON.stringify({ type: "user", message: { content: "hi" } })}\n`);
    return f;
  };

  it("АН-13 sec: a role outside a|r|s|f|c is rejected and nothing is written (no traversal, no unarchived-s bypass)", () => {
    const dir = path.join(tmp(), "archive");
    fs.mkdirSync(dir);
    for (const role of ["/../../../../escape", "S", "security", ""]) {
      const { errors } = archivePr({ config: cfg(dir), pr: 1, merged: "2026-12-10", runs: [{ role, log: log() }] });
      assert.ok(errors.length > 0);
      assert.equal(parseRun(`role=${role},log=/x`), null);
    }
    assert.deepEqual(fs.readdirSync(dir), []);
    assert.equal(fs.existsSync(path.join(path.dirname(dir), "escape1-p1.jsonl.gz")), false);
  });

  it("АН-13 sec: re-archiving never deletes a path an old index lists outside parts/", () => {
    const dir = tmp();
    const victim = path.join(tmp(), "victim.txt");
    fs.writeFileSync(victim, "keep");
    fs.mkdirSync(path.join(dir, "index"));
    fs.writeFileSync(path.join(dir, "index", "pr-2.json"), JSON.stringify({ runs: [{ parts: [path.relative(dir, victim)] }] }));
    archivePr({ config: cfg(dir), pr: 2, merged: "2026-12-10", runs: [{ role: "a", log: log() }] });
    assert.ok(fs.existsSync(victim));
  });

  it("АН-13 sec: prune never follows a symlinked day directory out of the archive", () => {
    const dir = tmp();
    const outside = tmp();
    fs.writeFileSync(path.join(outside, "pr-1-a1-p1.jsonl.gz"), "keep"); // named like a part on purpose
    fs.mkdirSync(path.join(dir, "parts"), { recursive: true });
    fs.symlinkSync(outside, path.join(dir, "parts", "2020-01-01"));
    prune({ config: cfg(dir), today: "2026-12-18" });
    assert.ok(fs.existsSync(path.join(outside, "pr-1-a1-p1.jsonl.gz")));
  });

  it("АН-13 sec: a log line too big for one part is reported, not archived and not thrown", () => {
    const dir = tmp();
    const f = path.join(tmp(), "big.jsonl");
    fs.writeFileSync(f, `${JSON.stringify({ message: { content: Array.from({ length: 400 }, () => Math.random().toString(36)).join("") } })}\n`);
    const { index, errors } = archivePr({ config: { ...cfg(dir), maxPartBytes: 300 }, pr: 3, merged: "2026-12-10", runs: [{ role: "a", log: f }] });
    assert.equal(errors.length, 1);
    assert.equal(index.runs[0].archived, false);
    assert.equal(fs.existsSync(path.join(dir, "parts")), false);
  });

  it("АН-13 sec: prune keeps files that are not archive parts and their day directory", () => {
    const dir = tmp();
    fs.mkdirSync(path.join(dir, "parts", "2020-01-01"), { recursive: true });
    fs.writeFileSync(path.join(dir, "parts", "2020-01-01", "README.md"), "x");
    prune({ config: cfg(dir), today: "2026-12-18" });
    assert.ok(fs.existsSync(path.join(dir, "parts", "2020-01-01", "README.md")));
  });
});

describe("АН-13 sec: re-archiving through a symlinked day directory (confirmation round)", () => {
  it("АН-13 sec: re-archiving neither deletes nor writes through a symlinked day directory", () => {
    const dir = tmp();
    const outside = tmp();
    const name = "pr-2-a1-p1.jsonl.gz"; // named like a part on purpose
    fs.writeFileSync(path.join(outside, name), "keep");
    fs.mkdirSync(path.join(dir, "parts"), { recursive: true });
    fs.symlinkSync(outside, path.join(dir, "parts", "2026-12-10"));
    fs.mkdirSync(path.join(dir, "index"));
    const rel = `parts/2026-12-10/${name}`;
    fs.writeFileSync(path.join(dir, "index", "pr-2.json"), JSON.stringify({ runs: [{ id: "a1", archived: true, parts: [rel] }] }));
    const f = path.join(tmp(), "a.jsonl");
    fs.writeFileSync(f, `${JSON.stringify({ type: "user", message: { content: "hi" } })}\n`);
    const { errors } = archivePr({ config: cfg(dir), pr: 2, merged: "2026-12-10", runs: [{ role: "a", log: f }] });
    assert.equal(fs.readFileSync(path.join(outside, name), "utf8"), "keep");
    assert.ok(errors.length > 0);
  });
});
