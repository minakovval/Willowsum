// ===== FILE: tools/token-report/archive/test/sec1962-scrub.test.mjs =====
// Створено: 2026-12-18
// PRC-02, A11 part 1 (АН-13): tests from the security review of PR #1962 for guards in scrub.mjs that no test killed.
// Every value is synthetic and built from parts at run time.
// Run: node --test tools/token-report/archive/test/sec1962-scrub.test.mjs
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { scrubText, scrubTranscript } from "../scrub.mjs";

const rep = (c, n) => c.repeat(n);
const raw = () => `${rep("Qw7k", 3)}!`;
const leaks = (out, secret) => assert.ok(!out.includes(secret), "secret survived scrubbing");

describe("АН-13 sec: secret-named keys and wrapped tokens (PR #1962 mutants)", () => {
  it("АН-13 sec: a value under a token, auth, proxy-authorization or cookie key is redacted whatever its shape", () => {
    for (const k of ["token", "auth", "Proxy-Authorization", "cookie"]) {
      const r = scrubTranscript(JSON.stringify({ headers: { [k]: raw() } }));
      assert.equal(r.ok, true);
      leaks(r.lines[0], raw());
    }
  });

  it("АН-13 sec: a secret value that only starts with a placeholder is still redacted", () => {
    const r = scrubTranscript(JSON.stringify({ password: `[REDACTED:x] ${raw()}` }));
    assert.equal(r.ok, true);
    leaks(r.lines[0], raw());
  });

  it("АН-13 sec: a JWT, an AWS key id and a service token wrapped across lines are redacted whole", () => {
    const toks = [
      ["ey", "J", rep("a", 12), ".ey", "J", rep("b", 12), ".", rep("c", 12)],
      ["AK", "IA", rep("Q", 16)],
      ["gl", "pat-", rep("aB3d", 6)],
    ].map((p) => p.join(""));
    for (const t of toks) {
      const out = scrubText(`${t.slice(0, 6)}\n    ${t.slice(6)}`);
      leaks(out, t.slice(6));
    }
  });
});
