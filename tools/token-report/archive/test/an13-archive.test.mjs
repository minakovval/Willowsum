// Створено: 2026-12-18
// PRC-02, A11 (АН-13, Q-076): archive of agent logs. Synthetic transcripts only; secret-shaped strings are built from
// parts so that no real-looking literal sits in the repository; e-mails use reserved domains (NFR-15 FR 23).
// Run: node --test tools/token-report/archive/test/an13-archive.test.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import zlib from "node:zlib";
import { archivePr, check, checkConfig, prune, splitParts } from "../archive.mjs";
import { main } from "../index.mjs";
import { scrubText, scrubTranscript } from "../scrub.mjs";

const rep = (c, n) => c.repeat(n);
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "a11-"));
const line = (text, extra = {}) => JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text }], ...extra } });
const cfg = (dir, over = {}) => ({ archiveDir: dir, maxPartBytes: 5000, retentionDays: 365, ...over });
const gunzipLines = (f) => zlib.gunzipSync(fs.readFileSync(f)).toString().trim().split("\n");

const SAMPLES = {
  "github-token": `ghp_${rep("a1B2", 9)}`,
  "anthropic-key": `sk-ant-api03-${rep("Zy9_", 8)}`,
  "api-key": `sk-${rep("q7Lm", 8)}`,
  bearer: `Authorization: Bearer ${rep("tK3x", 8)}`,
  jwt: `eyJ${rep("a", 12)}.eyJ${rep("b", 12)}.${rep("c", 12)}`,
  "aws-key-id": `AKIA${rep("Q", 16)}`,
  ocid: `ocid1.tenancy.oc1..${rep("a", 20)}`,
  "key-fingerprint": Array.from({ length: 16 }, (_, i) => (i * 15 + 3).toString(16).padStart(2, "0")).join(":"),
  email: "ivan.test@example.com",
  ipv4: "203.0.113.45",
  ipv6: "2001:db8::8a2e:370:7334",
  "secret-value": `db_password="${rep("f0e1", 8)}"`,
};

// Built at run time so the file holds no literal key marker (secret scanners).
const DASH = "-".repeat(5);

describe("АН-13 scrubbing", () => {
  for (const [kind, sample] of Object.entries(SAMPLES)) {
    it(`АН-13 scrub: ${kind} is replaced by a typed placeholder`, () => {
      const out = scrubText(`before ${sample} after`);
      assert.match(out, new RegExp(`\\[REDACTED:${kind}\\]`));
      assert.ok(out.startsWith("before ") && out.endsWith(" after"));
    });
  }

  it("АН-13 scrub: a private key block is removed whole, also when the END line is missing", () => {
    const body = `${rep("MIIE", 20)}\n${rep("vQIB", 20)}`;
    const full = scrubText(`x ${DASH}BEGIN RSA PRIVATE KEY${DASH}\n${body}\n${DASH}END RSA PRIVATE KEY${DASH} y`);
    assert.equal(full, "x [REDACTED:private-key] y");
    assert.ok(!scrubText(`${DASH}BEGIN PRIVATE KEY${DASH}\n${body}`).includes("MIIE"));
  });

  it("АН-13 scrub: a secret split across JSON-escaped text is found after decoding", () => {
    const key = `${DASH}BEGIN OPENSSH PRIVATE KEY${DASH}\\n${rep("b3Bl", 10)}\\n${DASH}END OPENSSH PRIVATE KEY${DASH}`;
    const tok = `ghp_\\u0061${rep("b", 35)}`; // the first letter written as a JSON unicode escape
    const raw = `{"type":"user","message":{"content":"k=${key}","note":"say \\"${tok}\\" now"}}`;
    const r = scrubTranscript(raw);
    assert.equal(r.ok, true);
    assert.ok(!r.lines[0].includes("b3Bl") && !r.lines[0].includes(rep("b", 35)));
    assert.match(r.lines[0], /REDACTED:private-key/);
    assert.match(r.lines[0], /REDACTED:github-token/);
  });

  it("АН-13 scrub: secrets in object keys are scrubbed too", () => {
    const r = scrubTranscript(JSON.stringify({ [SAMPLES.email]: 1 }));
    assert.ok(!r.lines[0].includes("example.com"));
  });

  it("АН-13 scrub: plain text, times and versions are left alone", () => {
    const t = "build at 12:30:45 with node 22.1.0 and port 8080, hash ok";
    assert.equal(scrubText(t), t);
  });

  it("АН-13 scrub: a file that cannot be parsed is an error and gives no lines (fail closed)", () => {
    const r = scrubTranscript(`${line("ok")}\n{broken`);
    assert.equal(r.ok, false);
    assert.match(r.error, /line 2/);
  });

  it("АН-13 scrub: a second pass over scrubbed text changes nothing", () => {
    const once = scrubText(Object.values(SAMPLES).join(" | "));
    assert.equal(scrubText(once), once);
  });
});

describe("АН-13 archive", () => {
  const setup = () => {
    const dir = tmp();
    const logs = tmp();
    const write = (name, lines) => {
      const f = path.join(logs, name);
      fs.writeFileSync(f, `${lines.join("\n")}\n`);
      return f;
    };
    return { dir, write };
  };
  const usage = { id: "m1", usage: { input_tokens: 10, cache_creation_input_tokens: 20, cache_read_input_tokens: 30, output_tokens: 5 } };

  it("АН-13 archive: a scrubbed gzip part and an index with numbers are written for the PR", () => {
    const { dir, write } = setup();
    const f = write("a.jsonl", [line(`mail ${SAMPLES.email}`, usage)]);
    const { index, errors } = archivePr({ config: cfg(dir), pr: 7, merged: "2026-12-10", runs: [{ role: "a", log: f, ms: 1000 }] });
    assert.deepEqual(errors, []);
    const part = path.join(dir, index.runs[0].parts[0]);
    assert.ok(part.endsWith(".jsonl.gz"));
    assert.ok(!gunzipLines(part)[0].includes("example.com"));
    assert.deepEqual(index.runs[0].tokens, { input: 10, cacheWrite: 20, cacheRead: 30, output: 5 });
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir, "index", "pr-7.json"), "utf8")).merged, "2026-12-10");
  });

  it("АН-13 archive: a security-review run is not archived but its numbers and verdict are", () => {
    const { dir, write } = setup();
    const f = write("s.jsonl", [line("SECRET-FINDING-TEXT", usage)]);
    const { index, errors } = archivePr({ config: cfg(dir), pr: 8, merged: "2026-12-10", runs: [{ role: "s", log: f, ms: 5000, verdict: "Ready" }] });
    assert.deepEqual(errors, []);
    const e = index.runs[0];
    assert.equal(e.archived, false);
    assert.equal(e.skipped, "security-review");
    assert.equal(e.verdict, "Ready");
    assert.equal(e.tokens.output, 5);
    assert.equal(e.ms, 5000);
    assert.equal(fs.existsSync(path.join(dir, "parts")), false);
    assert.ok(!fs.readFileSync(path.join(dir, "index", "pr-8.json"), "utf8").includes("SECRET-FINDING"));
  });

  it("АН-13 archive: an unparseable log is reported, not archived, and the PR stays incomplete", () => {
    const { dir, write } = setup();
    const bad = write("bad.jsonl", ["{nope"]);
    const { index, errors } = archivePr({ config: cfg(dir), pr: 9, merged: "2026-12-10", runs: [{ role: "a", log: bad }] });
    assert.equal(errors.length, 1);
    assert.equal(index.runs[0].archived, false);
    assert.equal(fs.existsSync(path.join(dir, "parts")), false);
    assert.equal(check({ config: cfg(dir), day: "2026-12-10", prs: [9] }).missing.length, 1);
  });

  it("АН-13 archive: a missing log file is reported", () => {
    const { dir } = setup();
    const { errors } = archivePr({ config: cfg(dir), pr: 9, merged: "2026-12-10", runs: [{ role: "a", log: path.join(dir, "none.jsonl") }] });
    assert.match(errors[0], /cannot read/);
  });

  it("АН-13 parts: a log larger than the limit is split into parts each at most the limit, lossless", () => {
    const { dir, write } = setup();
    const lines = Array.from({ length: 60 }, (_, i) => line(`${i} ${Math.random().toString(36).repeat(8)}${Math.random().toString(36).repeat(8)}`));
    const f = write("big.jsonl", lines);
    const c = cfg(dir, { maxPartBytes: 1500 });
    const { index, errors } = archivePr({ config: c, pr: 10, merged: "2026-12-10", runs: [{ role: "a", log: f }] });
    assert.deepEqual(errors, []);
    const parts = index.runs[0].parts;
    assert.ok(parts.length > 1);
    for (const p of parts) assert.ok(fs.statSync(path.join(dir, p)).size <= 1500);
    assert.equal(parts.flatMap((p) => gunzipLines(path.join(dir, p))).length, 60);
  });

  it("АН-13 parts: one line that cannot fit the limit is an error, nothing is written for it", () => {
    const big = line(Array.from({ length: 400 }, () => Math.random().toString(36)).join(""));
    assert.equal(splitParts([big], 300).ok, false);
  });

  it("АН-13 parts: archiving a PR again replaces its earlier parts", () => {
    const { dir, write } = setup();
    const f = write("a.jsonl", [line("one")]);
    const run = [{ role: "a", log: f }];
    archivePr({ config: cfg(dir), pr: 11, merged: "2026-12-10", runs: run });
    archivePr({ config: cfg(dir), pr: 11, merged: "2026-12-11", runs: run });
    assert.equal(fs.existsSync(path.join(dir, "parts", "2026-12-10", "pr-11-a1-p1.jsonl.gz")), false);
    assert.ok(fs.existsSync(path.join(dir, "parts", "2026-12-11", "pr-11-a1-p1.jsonl.gz")));
  });

  it("АН-13 config: limits and the clone path come from the config and are validated", () => {
    assert.deepEqual(checkConfig(cfg("/x")), []);
    assert.equal(checkConfig({ archiveDir: "/x", maxPartBytes: 0, retentionDays: 1.5 }).length, 2);
    assert.equal(checkConfig({ maxPartBytes: 1, retentionDays: 1 }).length, 1);
  });
});

describe("АН-13 prune and check", () => {
  const fixture = () => {
    const dir = tmp();
    const logs = tmp();
    const f = path.join(logs, "a.jsonl");
    fs.writeFileSync(f, `${line("hello")}\n`);
    const c = cfg(dir, { retentionDays: 30 });
    for (const [pr, day] of [[1, "2026-01-01"], [2, "2026-11-20"], [3, "2026-12-18"]]) archivePr({ config: c, pr, merged: day, runs: [{ role: "a", log: f }] });
    return { dir, c };
  };

  it("АН-13 prune: deletes only parts older than the retention days from the config", () => {
    const { dir, c } = fixture();
    const { removed } = prune({ config: c, today: "2026-12-18" });
    assert.deepEqual(removed, [path.join("parts", "2026-01-01", "pr-1-a1-p1.jsonl.gz")]);
    assert.ok(fs.existsSync(path.join(dir, "parts", "2026-11-20", "pr-2-a1-p1.jsonl.gz")));
    assert.ok(fs.existsSync(path.join(dir, "parts", "2026-12-18", "pr-3-a1-p1.jsonl.gz")));
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir, "index", "pr-1.json"), "utf8")).runs[0].pruned, true);
  });

  it("АН-13 prune: a part exactly at the limit is kept", () => {
    const { c } = fixture();
    assert.equal(prune({ config: c, today: "2026-12-20" }).removed.length, 1); // 2026-11-20 is 30 days before 12-20
    assert.equal(prune({ config: { ...c, retentionDays: 30 }, today: "2026-12-20" }).removed.length, 0);
  });

  it("АН-13 check: reports a PR merged that day without an archive entry", () => {
    const { c } = fixture();
    const r = check({ config: c, day: "2026-12-18", prs: [3, 4] });
    assert.deepEqual(r.missing.map((m) => m.pr), [4]);
  });

  it("АН-13 CLI: archive, check, prune work end to end and exit codes tell the result", () => {
    const dir = tmp();
    const cf = path.join(tmp(), "cfg.json");
    fs.writeFileSync(cf, JSON.stringify(cfg(dir, { retentionDays: 30 })));
    const log = path.join(tmp(), "a.jsonl");
    fs.writeFileSync(log, `${line("hi")}\n`);
    const out = [];
    const o = (s) => out.push(s);
    const e = () => {};
    assert.equal(main(["archive", "--config", cf, "--pr", "5", "--merged", "2026-12-18", "--run", `role=a,log=${log},ms=10`], o, e), 0);
    assert.equal(main(["check", "--config", cf, "--day", "2026-12-18", "--prs", "5"], o, e), 0);
    assert.equal(main(["check", "--config", cf, "--day", "2026-12-18", "--prs", "5,6"], o, e), 1);
    assert.equal(main(["prune", "--config", cf, "--today", "2027-03-01"], o, e), 0);
    assert.equal(main(["archive", "--config", cf, "--pr", "5"], o, e), 2);
    assert.equal(main(["prune"], o, e), 2);
    const bad = path.join(tmp(), "bad.jsonl");
    fs.writeFileSync(bad, "{x\n");
    assert.equal(main(["archive", "--config", cf, "--pr", "6", "--merged", "2026-12-18", "--run", `role=a,log=${bad}`], o, e), 1);
  });
});

describe("АН-13 re-run safety (reviewer patch)", () => {
  it("a re-run whose log is unreadable keeps the earlier archived parts and entry", () => {
    const d = tmp();
    const log = path.join(d, "a.jsonl");
    fs.writeFileSync(log, `${line("hello")}\n`);
    const c = cfg(path.join(d, "arc"));
    const first = archivePr({ config: c, pr: 7, merged: "2026-12-01", runs: [{ role: "a", log }] });
    const rel = first.index.runs[0].parts[0];
    const again = archivePr({ config: c, pr: 7, merged: "2026-12-01", runs: [{ role: "a", log: `${log}.missing` }] });
    assert.equal(again.errors.length, 1);
    assert.ok(fs.existsSync(path.join(c.archiveDir, rel)));
    assert.equal(again.index.runs[0].archived, true);
  });
});
