import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { checkDefects, type Defect } from "./defects.ts";
import { REGISTRY } from "./engines.ts";

const api = fileURLToPath(new URL("../../../", import.meta.url));
const corpus = join(api, "import-corpus");

const dir = mkdtempSync(join(tmpdir(), "ws-defects-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
mkdirSync(join(dir, "defects"));
writeFileSync(join(dir, "defects/a.csv"), "Date,Amount\n");
writeFileSync(
  join(dir, "new.test.ts"),
  ['it("reads the sum (#1)", () => {});', 'it.skip("skipped (#1)", () => {});'].join("\n"),
);
const roots = { corpus: dir, api: dir };
const defect = (over: Partial<Defect> = {}): Defect => ({
  issue: 1,
  title: "a sum is read 1000 times larger",
  file: "defects/a.csv",
  newEngineTest: null,
  ...over,
});
const tested = (name: string, file = "new.test.ts") => defect({ newEngineTest: { file, name } });
const named = "defect #1 «a sum is read 1000 times larger»";

describe("the fixed defects", () => {
  it("ENG-12@engine AC18: with a new engine, a fixed defect without its test is red and named", () => {
    expect(checkDefects([defect()], roots, true)).toEqual({
      problems: [`${named}: no test of the new engine`],
      waiting: 1,
    });
    expect(checkDefects([tested("reads the sum (#1)")], roots, true)).toEqual({ problems: [], waiting: 0 });
  });

  it.each([
    ["a test of another name", tested("reads the sum")],
    ["a skipped test", tested("skipped (#1)")],
    ["a missing file", tested("reads the sum (#1)", "gone.test.ts")],
    ["a file that is no test", tested("reads the sum (#1)", "defects/a.csv")],
  ])("ENG-12@engine AC18: %s is no test of the new engine", (_, entry) => {
    expect(checkDefects([entry], roots, true).problems).toEqual([
      `${named}: its test of the new engine does not exist`,
    ]);
  });

  it("ENG-12@engine FR 15: until there is a new engine a defect may wait for its test, and is counted", () => {
    expect(checkDefects([defect()], roots, false)).toEqual({ problems: [], waiting: 1 });
  });

  it("ENG-12@engine FR 15: an issue is listed once, with a title and a file that exists", () => {
    expect(checkDefects([defect(), defect()], roots, false).problems).toEqual([
      `${named}: the issue is listed twice`,
    ]);
    for (const file of ["defects/gone.csv", "defects", "../a.csv"])
      expect(checkDefects([defect({ file })], roots, false).problems).toEqual([
        `${named}: its file does not exist`,
      ]);
    expect(checkDefects([defect({ title: " " })], roots, false).problems).toEqual([
      "defect list, entry 1: no issue number or no title",
    ]);
    expect(checkDefects({}, roots, false).problems).toEqual(["the defect list is not an array"]);
  });

  it("ENG-12@engine FR 15: the committed list is valid for the engines of the registry", () => {
    const list: unknown = JSON.parse(readFileSync(join(corpus, "fixed-defects.json"), "utf8"));
    expect(checkDefects(list, { corpus, api }, REGISTRY.next !== null).problems).toEqual([]);
  });
});
