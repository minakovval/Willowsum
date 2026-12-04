import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { LOAD_LIBRARY_SCRIPT, loadImportLibrary } from "./load-library-step.ts";

/**
 * IMP-10@PoC FR 3, AC10 (#1124, #1125): the stacks that stand for a deployed app run the deploy's library load before
 * their processes start. The step's own outcomes, with stand-in scripts (no database): the load's last line on
 * success; a failed or unstartable load rejects, so the stack never starts without its library.
 */
const dir = mkdtempSync(path.join(tmpdir(), "ws-imp10-step-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const script = (name: string, body: string) => {
  const file = path.join(dir, name);
  writeFileSync(file, body);
  return file;
};
const env = { PATH: process.env["PATH"] ?? "" };

describe("IMP-10@PoC FR 3: the library load step of the local and end-to-end stacks", () => {
  it("IMP-10@PoC FR 3: the step runs the deploy's own script, scripts/load-import-library.ts", () => {
    expect(path.relative(path.join(import.meta.dirname, ".."), LOAD_LIBRARY_SCRIPT)).toBe(
      "load-import-library.ts",
    );
  });

  it("IMP-10@PoC FR 3: a load that succeeds resolves with its summary line", async () => {
    const ok = script(
      "ok.mjs",
      'console.log("created synthetic.csv v1 (published)");\nconsole.log("library: 1 created, 0 replaced, 0 unchanged");\n',
    );
    await expect(loadImportLibrary(env, ok)).resolves.toBe("library: 1 created, 0 replaced, 0 unchanged");
  });

  it("IMP-10@PoC FR 6: a load that fails rejects with its exit code and the end of its output", async () => {
    const bad = script(
      "bad.mjs",
      'console.error("synthetic.json: FINGERPRINT_REQUIRED fingerprint");\nconsole.error("Library not loaded: nothing was changed.");\nprocess.exit(1);\n',
    );
    await expect(loadImportLibrary(env, bad)).rejects.toThrow(
      /exit 1\):\nsynthetic\.json: FINGERPRINT_REQUIRED fingerprint\nLibrary not loaded: nothing was changed\./,
    );
  });

  it("IMP-10@PoC FR 3: a load killed by a signal rejects too", async () => {
    const killed = script("killed.mjs", 'process.kill(process.pid, "SIGKILL");\n');
    await expect(loadImportLibrary(env, killed)).rejects.toThrow(/exit null/);
  });

  it("IMP-10@PoC FR 3: a node that cannot start rejects with «did not start»", async () => {
    await expect(loadImportLibrary(env, LOAD_LIBRARY_SCRIPT, path.join(dir, "no-node"))).rejects.toThrow(
      /^The import library load did not start: /,
    );
  });

  it("IMP-10@PoC FR 3: a script that does not exist rejects; nothing resolves", async () => {
    await expect(loadImportLibrary(env, path.join(dir, "missing.mjs"))).rejects.toThrow(
      /The import library load failed \(exit 1\)/,
    );
  });
});
