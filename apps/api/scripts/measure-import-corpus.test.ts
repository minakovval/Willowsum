// The guards of the measuring script's arguments: it stops before it reads or writes anything else.
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("./measure-import-corpus.ts", import.meta.url));
const run = (...args: string[]) => spawnSync(process.execPath, [script, ...args], { encoding: "utf8" });

describe("measure-import-corpus arguments", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "measure-corpus-"));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("does not take the next flag as an option's value", () => {
    const result = run("--out", "--today", "2025-12-31");
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("--out needs a value");
  });

  it("refuses a truth.json key that leads outside --files", () => {
    const truth = join(dir, "truth.json");
    writeFileSync(truth, JSON.stringify({ "../outside.csv": { rows: [] } }));
    const result = run("--truth", truth, "--files", dir, "--out", dir);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("outside --files");
  });
});
