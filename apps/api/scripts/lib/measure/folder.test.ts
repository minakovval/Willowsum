/** ENG-12@engine FR 2: the measure of a folder prints totals and names no file. SYNTHETIC rows. */
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";

const corpus = fileURLToPath(new URL("../../../import-corpus/files/", import.meta.url));
const script = fileURLToPath(new URL("../../measure-folder.ts", import.meta.url));
const made: string[] = [];
afterAll(() => made.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

/** A folder of two files of the set under names of their own; the second ends in a name, not a type. */
function folder(): string {
  const dir = mkdtempSync(join(tmpdir(), "measure-folder-"));
  made.push(dir);
  for (const [from, to] of [
    ["ae-dirham.csv", "hushbank-statement.csv"],
    ["au-no-header.csv", "export.quietbank"],
  ] as const) {
    cpSync(join(corpus, from), join(dir, to));
    const truth = JSON.parse(readFileSync(join(corpus, `${from}.expected.json`), "utf8")) as object;
    writeFileSync(join(dir, `${to}.expected.json`), JSON.stringify({ ...truth, file: to }));
  }
  return dir;
}

const run = (dir: string) => {
  const { status, stdout, stderr } = spawnSync(process.execPath, [script, dir], { encoding: "utf8" });
  return { status, said: stdout + stderr };
};

describe("ENG-12@engine FR 2: the measure of a folder", () => {
  it("ENG-12@engine FR 2: both engines' totals and rates, no file name, nothing written", () => {
    const dir = folder();
    const before = readdirSync(dir);
    const { status, said } = run(dir);
    expect(status).toBe(0);
    expect(said).toContain("Engine «today»");
    expect(said).toContain("Engine «next»");
    expect(said).toMatch(
      /next: status «Перевірено» .*every printed balance check agrees.*right variant first/,
    );
    expect(said).not.toMatch(/hushbank|quietbank|ae-dirham|au-no-header/i);
    expect(readdirSync(dir)).toEqual(before);
  });

  it("ENG-12@engine FR 2: a folder that cannot be measured is refused without naming a file", () => {
    const dir = folder();
    writeFileSync(join(dir, "hushbank-statement.csv.expected.json"), "{ hushbank");
    const { status, said } = run(dir);
    expect(status).toBe(1);
    expect(said).toContain("the measure did not run");
    expect(said).not.toMatch(/hushbank|quietbank/i);
  });

  it("ENG-12@engine FR 2: a folder with no file is refused, not measured as zeros", () => {
    const dir = mkdtempSync(join(tmpdir(), "measure-folder-"));
    made.push(dir);
    const { status, said } = run(dir);
    expect(status).toBe(1);
    expect(said).toContain("the measure did not run");
  });
});
