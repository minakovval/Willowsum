// The guards of the measuring script's arguments (it stops before it reads or writes anything else) and the stage-0
// outcome of a few tiny files measured against their truth.
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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

describe("measure-import-corpus outcomes", () => {
  const csv =
    "Date,Description,Amount\n2025-01-05,Coffee,-3.50\n2025-01-06,Salary,1000.00\n2025-01-07,Rent,-700.00\n";
  const rows = [
    ["2025-01-05", "-3.50", "EUR"],
    ["2025-01-06", "1000.00", "EUR"],
    ["2025-01-07", "-700.00", "EUR"],
  ];
  const withRow = (i: number, row: string[]) => rows.map((r, j) => (j === i ? row : r));
  let dir: string;
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "measure-outcomes-"));
    const truth: Record<string, { rows: string[][] }> = {
      "right.csv": { rows },
      "wrong-amount.csv": { rows: withRow(2, ["2025-01-07", "-70.00", "EUR"]) },
      "pending-lost.csv": { rows: withRow(1, ["2025-01-06", "1000.00", "EUR", "processing"]) },
      "booked-date.csv": { rows: withRow(2, ["2025-01-07", "-700.00", "EUR", "", "2025-01-08"]) },
    };
    for (const name of Object.keys(truth)) writeFileSync(join(dir, name), csv);
    writeFileSync(join(dir, "truth.json"), JSON.stringify(truth));
    const result = run(
      "--truth",
      join(dir, "truth.json"),
      "--files",
      dir,
      "--out",
      dir,
      "--today",
      "2025-12-31",
    );
    expect(result.status).toBe(0);
  });
  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  const outcome = (file: string) =>
    (JSON.parse(readFileSync(join(dir, "results.json"), "utf8")) as { file: string; outcome: string }[]).find(
      (r) => r.file === file,
    )?.outcome;

  it("gives 1 to a file read right with no question", () => {
    expect(outcome("right.csv")).toBe("clean");
  });

  it("gives 8 to a wrong amount with no flag on it", () => {
    expect(outcome("wrong-amount.csv")).toBe("silent-money");
  });

  it("counts a lost «pending» state toward completeness, not as an error", () => {
    expect(outcome("pending-lost.csv")).toBe("clean");
  });

  it("compares the date with the booking date when the truth gives one", () => {
    expect(outcome("booked-date.csv")).toBe("silent-money");
  });
});
