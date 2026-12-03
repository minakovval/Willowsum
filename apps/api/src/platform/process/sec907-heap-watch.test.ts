import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const ISOLATED = new URL("./isolated.ts", import.meta.url).href;
const HOG = new URL("../../../test/fixtures/file-storage/hog-worker.ts", import.meta.url).href;

/**
 * Security review of PR #907 (ARC-06@PoC FR 4): the parse memory limit holds even when a process-wide
 * `--max-old-space-size` overrides the worker's `resourceLimits`. The child process gets that flag explicitly, so the
 * test does not depend on the runner's NODE_OPTIONS (CI has none, and there `resourceLimits` alone pass the memory
 * tests of file-storage and file-parsers whether the heap watch exists or not).
 */
describe("sec907: runIsolated ends a worker past its heap limit under a process-wide heap flag", () => {
  it("ARC-06@PoC FR 4: a 64 MB hog under --max-old-space-size=4096 ends as memory, well before its time limit", () => {
    // A script file, not `-e`: the worker inherits the parent's execArgv, and `--input-type` would end it at start.
    const dir = mkdtempSync(join(tmpdir(), "sec907-"));
    try {
      const script = join(dir, "run.mjs");
      writeFileSync(
        script,
        [
          `const { runIsolated } = await import(${JSON.stringify(ISOLATED)});`,
          "const started = Date.now();",
          `const outcome = await runIsolated(new URL(${JSON.stringify(HOG)}), {}, [], { memoryMb: 64, timeoutMs: 30000 });`,
          "process.stdout.write(JSON.stringify({ outcome, ms: Date.now() - started }));",
        ].join("\n"),
      );
      const run = spawnSync(process.execPath, ["--max-old-space-size=4096", script], {
        encoding: "utf8",
        env: { ...process.env, NODE_OPTIONS: "" },
        timeout: 45_000,
      });
      expect(run.status, run.stderr).toBe(0);
      const { outcome, ms } = JSON.parse(run.stdout) as { outcome: unknown; ms: number };
      expect(outcome).toEqual({ ok: false, failure: "memory" });
      expect(ms).toBeLessThan(20_000);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);
});
