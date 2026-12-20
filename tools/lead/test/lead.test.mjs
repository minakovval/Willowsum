// Створено: 2026-12-19 · Оновлено: 2026-12-20
// tools/lead: the coordinator's merge scripts. Offline: syntax, no fixed paths, the session-trailer guard. Run: node --test 'tools/lead/**/*.test.mjs'
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const DIR = fileURLToPath(new URL("..", import.meta.url));
const files = readdirSync(DIR).filter((f) => /\.(sh|mjs)$/.test(f));
const shells = files.filter((f) => f.endsWith(".sh"));

describe("tools/lead scripts", () => {
  it("ship every script", () => {
    for (const f of ["mq.sh", "mg.sh", "go2.sh", "syncgo.sh", "ml.sh", "sconf.sh", "env.sh", "ci-sup.mjs", "batch.mjs", "state-merged.mjs", "pr-tokens.sh"]) {
      assert.ok(files.includes(f), f);
    }
  });
  for (const f of shells) {
    it(`${f} passes bash -n`, () => {
      const r = spawnSync("bash", ["-n", `${DIR}${f}`], { encoding: "utf8" });
      assert.equal(r.status, 0, r.stderr);
    });
  }
  for (const f of ["ci-sup.mjs", "batch.mjs", "lib/batch.mjs", "state-merged.mjs"]) {
    it(`${f} passes node --check`, () => {
      const r = spawnSync(process.execPath, ["--check", `${DIR}${f}`], { encoding: "utf8" });
      assert.equal(r.status, 0, r.stderr);
    });
  }
  it("hard-code no absolute /tmp/ or /home/ path and no session id", () => {
    for (const f of files) {
      const text = readFileSync(`${DIR}${f}`, "utf8");
      assert.doesNotMatch(text, /\/tmp\/|\/home\/|\/claude-0\/|session_[0-9A-Za-z]{8,}/, f);
    }
  });
  it("ml.sh fails with a clear message when CLAUDE_SESSION_URL is unset", () => {
    const env = { ...process.env };
    delete env.CLAUDE_SESSION_URL;
    const r = spawnSync("bash", [`${DIR}ml.sh`, "1"], { encoding: "utf8", env, timeout: 10_000 });
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /CLAUDE_SESSION_URL is not set/);
  });
});
