import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { checkDefects, fixtureProblems, type Defect } from "./defects.ts";
import { REGISTRY } from "./engines.ts";

const api = fileURLToPath(new URL("../../../", import.meta.url));
const corpus = join(api, "import-corpus");

const dir = mkdtempSync(join(tmpdir(), "ws-defects-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
mkdirSync(join(dir, "defects"));
mkdirSync(join(dir, "test"));
writeFileSync(join(dir, "defects/a.csv"), "Date,Amount\n");
writeFileSync(
  join(dir, "test/new.test.ts"),
  ['it("reads the sum (#1)", () => {});', `it.${"skip"}("skipped (#1)", () => {});`].join("\n"),
);
const roots = { corpus: dir, api: dir };
const defect = (over: Partial<Defect> = {}): Defect => ({
  issue: 1,
  title: "a sum is read 1000 times larger",
  file: "defects/a.csv",
  ...over,
});
const tested = (name: string, file = "test/new.test.ts") => defect({ newEngineTest: { file, name } });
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
    ["a missing file", tested("reads the sum (#1)", "test/gone.test.ts")],
    ["a file that is no test", tested("reads the sum (#1)", "defects/a.csv")],
  ])("ENG-12@engine AC18: %s is no test of the new engine", (_, entry) => {
    expect(checkDefects([entry], roots, true).problems).toEqual([
      `${named}: its test of the new engine does not exist`,
    ]);
  });

  it("ENG-12@engine FR 15: until there is a new engine a defect may wait for its test, and is counted", () => {
    expect(checkDefects([defect()], roots, false)).toEqual({ problems: [], waiting: 1 });
  });

  it("ENG-12@engine FR 15: a defect outside the new engine needs a reason and a running test of today's", () => {
    const old = { file: "test/new.test.ts", name: "reads the sum (#1)" };
    const outside = (over: Partial<Defect>) =>
      defect({ outsideNewEngine: "another path", oldEngineTest: old, ...over });
    expect(checkDefects([outside({})], roots, true)).toEqual({ problems: [], waiting: 0, outside: [1] });
    for (const [over, problem] of [
      [{ outsideNewEngine: " " }, "no reason why it is outside the new engine"],
      [{ newEngineTest: old }, "both outside the new engine and tested by it"],
      [{ oldEngineTest: undefined }, "its test of today's engine does not exist"],
      [{ oldEngineTest: { ...old, name: "skipped (#1)" } }, "its test of today's engine does not exist"],
    ] as const)
      expect(checkDefects([outside(over as Partial<Defect>)], roots, true).problems).toEqual([
        `${named}: ${problem}`,
      ]);
  });

  it("ENG-12@engine FR 15: only the transfer mark of the history import is outside the new engine", () => {
    const list: unknown = JSON.parse(readFileSync(join(corpus, "fixed-defects.json"), "utf8"));
    expect(checkDefects(list, { corpus, api }, true).outside).toEqual([2296]);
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
    expect(fixtureProblems(list, corpus)).toEqual([]);
  });
});

/** Whether the listed test `t` of this source counts. Skips are spelled in pieces: these are texts, not tests. */
function counts(source: string): boolean {
  writeFileSync(join(dir, "test/probe.test.ts"), source);
  return checkDefects([tested("t", "test/probe.test.ts")], roots, true).problems.length === 0;
}
const SKIP = "sk" + "ip";
const TODO = "to" + "do";
const ONLY = "on" + "ly";
const test_ = `it("t", () => {});`;

describe("a test of the new engine really runs", () => {
  it.each([
    test_,
    `test("t", async () => {}, 5000);`,
    `it("t", { timeout: 5 }, () => {});`,
    `it("t", { ${SKIP}: false }, () => {});`,
    "it(`t`, function () {});",
    `describe("d", () => { describe.each([1])("e %i", () => { ${test_} }); });`,
    `it.each([1, 2])("t", (n) => {});`,
    `test.each(rows)("t", () => {});`,
    `it.for([[1]])("t", ([n], { expect }) => {});`,
    'it.each`a\n${1}`("t", () => {});',
    `it.concurrent("t", () => {});`,
    `it.${SKIP}("u", () => {});\n${test_}`,
    `const rows = [1];\nit.each(rows)("t", () => {});`,
    `describe("d", () => { const f = () => { return 1; }; ${test_} });`,
    `describe("d", () => { ${test_} return; });`,
  ])("ENG-12@engine FR 15: counts %j", (source) => {
    expect(counts(source)).toBe(true);
  });

  it.each([
    `// ${test_}`,
    `/*\n${test_}\n*/`,
    `const s = 'it("t", () => {});';`,
    `it.${SKIP}("t", () => {});`,
    `it.${TODO}("t");`,
    `it.fails("t", () => {});`,
    `it.${SKIP}If(true)("t", () => {});`,
    `it.runIf(false)("t", () => {});`,
    `it.${SKIP}.each([1])("t", () => {});`,
    `it.each([])("t", () => {});`,
    `it.each("t", () => {});`,
    `it("t");`,
    `it("t", { ${SKIP}: true }, () => {});`,
    `it("t", { todo: true }, () => {});`,
    `it("t", () => {}, { ${SKIP}: true });`,
    `it("t", options, () => {});`,
    `it("t", { ...options }, () => {});`,
    `describe.${SKIP}("d", () => { ${test_} });`,
    `describe.${TODO}("d", () => { ${test_} });`,
    `describe.${SKIP}("d", () => { describe("e", () => { ${test_} }); });`,
    `describe("d", { ${SKIP}: true }, () => { ${test_} });`,
    `describe.${SKIP}If(x)("d", () => { ${test_} });`,
    `describe.each([])("d", () => { ${test_} });`,
    `${test_}\nit.only("u", () => {});`,
    `${test_}\ndescribe.only("d", () => {});`,
    `${test_}\ndescribe("d", () => { test.${ONLY}("u", () => {}); });`,
    `${test_}\nit("u", { only: true }, () => {});`,
    `it("t", (ctx) => { ctx.${SKIP}(); });`,
    `it("t", ({ ${SKIP} }) => { ${SKIP}(); });`,
    `function never() { ${test_} }`,
    `if (false) { ${test_} }`,
    `it("u", () => {});`,
    `it("t", (ctx) => { ctx?.${SKIP}(); });`,
    `describe("d", () => { return; ${test_} });`,
    `describe("d", () => { if (x) return; ${test_} });`,
    `const rows = [];\nit.each(rows)("t", () => {});`,
    `const rows: number[] = [] as const;\ndescribe.each(rows)("d", () => { ${test_} });`,
    `it.each([...[]])("t", () => {});`,
  ])("ENG-12@engine AC18: does not count %j", (source) => {
    expect(counts(source)).toBe(false);
  });
});

/** The problems of a listed test in a file of this path. */
function ran(file: string): readonly string[] {
  for (const at of [file, "other/x.csv", "files/x.csv"]) {
    mkdirSync(dirname(join(dir, at)), { recursive: true });
    writeFileSync(join(dir, at), test_);
  }
  return checkDefects([tested("t", file)], roots, true).problems;
}

describe("symbolic links and fixtures", () => {
  const linked = mkdtempSync(join(tmpdir(), "ws-links-"));
  afterAll(() => rmSync(linked, { recursive: true, force: true }));
  mkdirSync(join(linked, "defects"));
  symlinkSync(join(dir, "defects/a.csv"), join(linked, "defects/link.csv"));
  symlinkSync(join(dir, "defects"), join(linked, "through"));
  mkdirSync(join(linked, "test"));
  symlinkSync(join(dir, "test/new.test.ts"), join(linked, "test/link.test.ts"));
  symlinkSync(join(dir, "test"), join(linked, "src"));
  writeFileSync(join(linked, "defects/real.csv"), "Date,Amount\n");

  it.each(["defects/link.csv", "through/a.csv"])("ENG-12@engine FR 15: a fixture %s is refused", (file) => {
    expect(checkDefects([defect({ file })], { corpus: linked, api: dir }, false).problems).toEqual([
      `${named}: its file does not exist`,
    ]);
  });

  it.each(["test/link.test.ts", "src/new.test.ts"])("ENG-12@engine FR 15: a test %s is refused", (file) => {
    expect(
      checkDefects([tested("reads the sum (#1)", file)], { corpus: dir, api: linked }, true).problems,
    ).toEqual([`${named}: its test of the new engine does not exist`]);
  });

  it.each([
    "new.test.ts",
    "test/fixtures/x.test.ts",
    "test/.tmp/x.test.ts",
    "test/node_modules/x.test.ts",
    "scripts/x.it.test.ts",
    "test/x.s3.test.ts",
    "other/x.test.ts",
  ])("ENG-12@engine FR 15: a test in %s, which vitest never runs, is refused", (file) => {
    expect(ran(file)).toEqual([`${named}: its test of the new engine does not exist`]);
  });

  it.each(["src/a/x.test.ts", "scripts/x.test.ts", "test/x.it.test.ts", "src/x.s3.test.ts"])(
    "ENG-12@engine FR 15: a test in %s counts",
    (file) => {
      expect(ran(file)).toEqual([]);
    },
  );

  it("ENG-12@engine FR 7: a fixture outside defects/ and files/ is refused", () => {
    ran("test/x.test.ts");
    for (const file of ["other/x.csv", "defects/../other/x.csv"])
      expect(checkDefects([defect({ file })], roots, false).problems).toEqual([
        `${named}: its file does not exist`,
      ]);
    expect(checkDefects([defect({ file: "files/x.csv" })], roots, false).problems).toEqual([]);
  });

  const invented = { kind: "invented" } as const;
  it("ENG-12@engine FR 7: a fixture not marked as invented, or of no defect, is red and named", () => {
    const real = (over: Partial<Defect> = {}) => defect({ file: "defects/real.csv", ...over });
    const link = "defects/link.csv: a symbolic link";
    expect(fixtureProblems([real({ origin: invented })], linked)).toEqual([link]);
    expect(fixtureProblems([], linked)).toEqual([link, "defects/real.csv: no defect uses it"]);
    for (const origin of [undefined, "invented", { kind: "open-source" }])
      expect(fixtureProblems([real({ origin } as Partial<Defect>)], linked)).toEqual([
        link,
        "defects/real.csv: not marked as invented",
      ]);
    expect(fixtureProblems([real({ origin: invented }), real({ issue: 2 })], linked)).toEqual([
      link,
      "defects/real.csv: not marked as invented",
    ]);
  });
});
