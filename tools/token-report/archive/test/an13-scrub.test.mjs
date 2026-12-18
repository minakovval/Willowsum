// Створено: 2026-12-18
// PRC-02, A11 part 1 (АН-13, Q-076): the scrubbing layer of the agent-log archive. Synthetic values only; secret-shaped
// strings are built from parts so that no real-looking literal sits in the repository; e-mails and addresses use
// reserved ranges (NFR-15 FR 23).
// Run: node --test tools/token-report/archive/test/an13-scrub.test.mjs
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { scrubText, scrubTranscript } from "../scrub.mjs";

const rep = (c, n) => c.repeat(n);
const line = (text, extra = {}) => JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text }], ...extra } });
const gh = () => ["gh", "p_", rep("a1B2", 9)].join("");
const body = () => rep("Qw7k", 6);
const leaks = (out, secret) => assert.ok(!out.includes(secret), "secret survived scrubbing");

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
