// Створено: 2026-12-04
// PRC-02, дашборд (security review of #1059): a plan name from --plan or from a record's «Рядок плану» is only a bare
// `poc-wave-N.md` / `wave-N.md` with N of 1–2 digits — no path, no suffix — and the SP line keeps the same bound.
// Synthetic fixtures only (in memory). Run: node --test tools/token-report
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { PLAN_FILE_NAME } from "../../pr-rules/lib/sp-line.mjs";
import { latestPlanName, planKey } from "../dashboard.mjs";
import { main } from "../lib.mjs";

const PRICES = { version: "t1", models: { "m-a": { input: 1, cacheWrite: 1, cacheRead: 1, output: 1 } } };

describe("PRC-02 дашборд: ім'я плану — лише голе ім'я файлу", () => {
  it("PLAN_FILE_NAME rejects a path, a suffix and a 3-digit wave number", () => {
    for (const n of ["wave-4.md/../../x.md", "wave-4.md.bak", "wave-4.md\n", "plans/wave-4.md", "wave-123.md", "poc-wave-100.md"]) {
      assert.equal(PLAN_FILE_NAME.test(n), false, n);
    }
    assert.equal(planKey("docs/plans/wave-4.md/../../x.md №1"), null);
    assert.equal(planKey("wave-123.md №1"), null);
    assert.equal(latestPlanName(["wave-4.md.bak", "wave-123.md", "wave-2.md"]), "wave-2.md");
  });
  it("--plan with a path after a valid name reads no file", () => {
    const read = [];
    const files = { "j.jsonl": "", "p.json": JSON.stringify(PRICES), "e.json": JSON.stringify({ events: [] }) };
    const code = main(["dashboard", "--jsonl", "j.jsonl", "--prices", "p.json", "--events", "e.json", "--plans", "plans", "--plan", "wave-4.md/../../secret.md"], {
      stdout: () => {},
      stderr: () => {},
      list: () => [],
      readFile: (p) => {
        read.push(p);
        if (p in files) return files[p];
        throw Object.assign(new Error("x"), { code: "ENOENT" });
      },
      gh: () => assert.fail("no gh"),
    });
    assert.equal(code, 1);
    assert.deepEqual(read.filter((p) => p.startsWith("plans/")), []);
  });
});
