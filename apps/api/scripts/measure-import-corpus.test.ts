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

describe("measure-import-corpus questions and the tenth rule", () => {
  // Day and month both ≤ 12: nothing settles the order, so the engine asks once for the file (date-order).
  const ambiguous =
    "Date,Description,Amount\n03/04/2025,Coffee,-3.50\n05/06/2025,Salary,1000.00\n07/08/2025,Rent,-700.00\n";
  const other = [
    ["2025-03-04", "-3.50", "EUR"],
    ["2025-05-06", "1000.00", "EUR"],
    ["2025-07-08", "-700.00", "EUR"],
  ];
  const mixed = [other[0]!, ["2025-06-05", "1000.00", "EUR"], ["2025-08-07", "-700.00", "EUR"]];
  const account =
    "Date,Account,Description,Amount\n2025-01-05,DE89370400440532013000,Coffee,-3.50\n" +
    "2025-01-06,DE89370400440532013000,Salary,1000.00\n2025-01-07,DE89370400440532013000,Rent,-700.00\n";
  const truth: Record<string, { rows: string[][] }> = {
    "account.csv": {
      rows: [
        ["2025-01-05", "-3.50", "EUR"],
        ["2025-01-06", "1000.00", "EUR"],
        ["2025-01-07", "-700.00", "EUR"],
      ],
    },
    "other-order.csv": { rows: other },
    "mixed-order.csv": { rows: mixed },
  };
  let dir: string;
  const outcomes: Record<string, Record<string, string>> = {};
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "measure-questions-"));
    writeFileSync(join(dir, "account.csv"), account);
    writeFileSync(join(dir, "other-order.csv"), ambiguous);
    writeFileSync(join(dir, "mixed-order.csv"), ambiguous);
    writeFileSync(join(dir, "truth.json"), JSON.stringify(truth));
    for (const view of ["product", "answered"]) {
      const result = run("--truth", join(dir, "truth.json"), "--files", dir, "--out", dir, "--view", view);
      expect(result.status).toBe(0);
      outcomes[view] = Object.fromEntries(
        (
          JSON.parse(readFileSync(join(dir, "results.json"), "utf8")) as { file: string; outcome: string }[]
        ).map((r) => [r.file, r.outcome]),
      );
    }
  });
  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("gives 3 to a right file with one account in a column: the import waits for the account decision", () => {
    expect(outcomes.product!["account.csv"]).toBe("asked-right");
  });

  it("lets flags count when every flagged field is wrong (5), and not when flags cover more than a tenth needlessly (8)", () => {
    expect(outcomes.product!["other-order.csv"]).toBe("flagged-wrong");
    expect(outcomes.product!["mixed-order.csv"]).toBe("silent-money");
  });

  it("in the second view puts in the right date order for the whole file", () => {
    expect(outcomes.answered!["other-order.csv"]).toBe("asked-right");
    // One order cannot make both readings right: the row left wrong has no warning.
    expect(outcomes.answered!["mixed-order.csv"]).toBe("silent-money");
  });

  it("refuses an unknown view", () => {
    const result = run("--view", "best");
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("--view is product or answered");
  });
});

describe("measure-import-corpus second view: the right answer and nothing more", () => {
  // «1,234» reads as 1.234 or 1234: the engine asks per row (amount); KWD has three decimals, so both readings fit.
  const amounts =
    'Date,Description,Amount\n2025-01-05,Coffee,"-1,234"\n2025-01-06,Salary,"2,500"\n2025-01-07,Rent,"-3,750"\n';
  // Day and month both ≤ 12: the engine reads day first and asks once for the file (date-order).
  const dates =
    "Date,Description,Amount\n03/04/2025,Coffee,-3.50\n05/06/2025,Salary,1000.00\n07/08/2025,Rent,-700.00\n";
  const truth: Record<string, { rows: string[][] }> = {
    "negative-reading.csv": {
      rows: [
        ["2025-01-05", "-1234", "KWD"],
        ["2025-01-06", "2500", "KWD"],
        ["2025-01-07", "-3750", "KWD"],
      ],
    },
    "no-reading.csv": {
      rows: [
        ["2025-01-05", "-12.34", "KWD"],
        ["2025-01-06", "25.00", "KWD"],
        ["2025-01-07", "-37.50", "KWD"],
      ],
    },
    "engine-order.csv": {
      rows: [
        ["2025-04-03", "-3.50", "EUR"],
        ["2025-06-05", "1000.00", "EUR"],
        ["2025-08-07", "-700.00", "EUR"],
      ],
    },
  };
  let dir: string;
  const outcomes: Record<string, Record<string, string>> = {};
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "measure-answers-"));
    writeFileSync(join(dir, "negative-reading.csv"), amounts);
    writeFileSync(join(dir, "no-reading.csv"), amounts);
    writeFileSync(join(dir, "engine-order.csv"), dates);
    writeFileSync(join(dir, "truth.json"), JSON.stringify(truth));
    for (const view of ["product", "answered"]) {
      const result = run("--truth", join(dir, "truth.json"), "--files", dir, "--out", dir, "--view", view);
      expect(result.status).toBe(0);
      outcomes[view] = Object.fromEntries(
        (
          JSON.parse(readFileSync(join(dir, "results.json"), "utf8")) as { file: string; outcome: string }[]
        ).map((r) => [r.file, r.outcome]),
      );
    }
  });
  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("puts in the reading of a cell printed with a minus", () => {
    expect(outcomes.product!["negative-reading.csv"]).toBe("flagged-wrong");
    expect(outcomes.answered!["negative-reading.csv"]).toBe("asked-right");
  });

  it("leaves an amount no reading gives wrong, and the asked field warns no more", () => {
    expect(outcomes.product!["no-reading.csv"]).toBe("flagged-wrong");
    expect(outcomes.answered!["no-reading.csv"]).toBe("silent-money");
  });

  it("keeps the engine's date order when it is the right one", () => {
    expect(outcomes.answered!["engine-order.csv"]).toBe("asked-right");
  });
});

describe("measure-import-corpus unread rows and rows paired by amount", () => {
  const rows = [
    ["2025-01-05", "-3.50", "EUR"],
    ["2025-01-06", "1000.00", "EUR"],
    ["2025-01-07", "-700.00", "EUR"],
  ];
  let dir: string;
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "measure-unread-"));
    // The second row has no date: the product does not write it and names it in the error file. Its amount is wrong too,
    // and the date flag is not about the amount: the row's own warning covers it.
    writeFileSync(
      join(dir, "unread.csv"),
      "Date,Description,Amount\n2025-01-05,Coffee,-3.50\n,Salary,1200.00\n2025-01-07,Rent,-700.00\n",
    );
    // An extra row on top and a wrong date: the salary is paired with its own row by the amount, not with the refund.
    writeFileSync(
      join(dir, "shifted.csv"),
      "Date,Description,Amount\n2025-01-04,Refund,50.00\n2025-01-05,Coffee,-3.50\n2025-01-09,Salary,1000.00\n2025-01-07,Rent,-700.00\n",
    );
    writeFileSync(
      join(dir, "truth.json"),
      JSON.stringify({ "unread.csv": { rows }, "shifted.csv": { rows } }),
    );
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
  const result = (file: string) =>
    (
      JSON.parse(readFileSync(join(dir, "results.json"), "utf8")) as {
        file: string;
        outcome: string;
        wrong: Record<string, number>;
        questions: string[];
      }[]
    ).find((r) => r.file === file);

  it("counts every wrong field of a row the product shows as unread as warned (5)", () => {
    expect(result("unread.csv")?.wrong.amount).toBe(1);
    expect(result("unread.csv")?.questions).toContain("рядок:не прочитано");
    expect(result("unread.csv")?.outcome).toBe("flagged-wrong");
  });

  it("pairs a row with a wrong date by its amount", () => {
    expect(result("shifted.csv")?.wrong).toMatchObject({ date: 1, amount: 0, extra: 1 });
    expect(result("shifted.csv")?.outcome).toBe("silent-money");
  });
});

describe("measure-import-corpus an unread row when the flags count for nothing", () => {
  // The corpus file id-debit-kredit.csv: more than a tenth of its fields carry a flag and not every flagged field is wrong,
  // so the flags count for nothing; the rows the product shows as unread stay covered all the same.
  const corpus = fileURLToPath(new URL("../import-corpus/files/", import.meta.url));
  it("keeps an unread row covered whole under the tenth rule (5, not 8)", () => {
    const dir = mkdtempSync(join(tmpdir(), "measure-unread-tenth-"));
    try {
      const file = "id-debit-kredit.csv";
      writeFileSync(join(dir, file), readFileSync(join(corpus, file)));
      const expected = JSON.parse(readFileSync(join(corpus, `${file}.expected.json`), "utf8")) as {
        rows: { date: string; amount: string; currency: string }[];
      };
      const rows = expected.rows.map((r) => [r.date, r.amount, r.currency]);
      writeFileSync(join(dir, "truth.json"), JSON.stringify({ [file]: { rows } }));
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
      const [r] = JSON.parse(readFileSync(join(dir, "results.json"), "utf8")) as {
        outcome: string;
        silentRows: number;
        questions: string[];
      }[];
      expect(r?.questions).toContain("рядок:не прочитано");
      expect(r?.silentRows).toBe(0);
      expect(r?.outcome).toBe("flagged-wrong");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("measure-import-corpus a right row the product does not write", () => {
  it("makes the file an error with a warning (5), not «правильно із зайвою позначкою» (2)", () => {
    const dir = mkdtempSync(join(tmpdir(), "measure-unread-right-"));
    try {
      // Read right, but the product takes HRK only before 2023-01-01: no row is written, each is in the error file.
      writeFileSync(
        join(dir, "hrk.csv"),
        "Date,Description,Amount\n2025-01-05,Coffee,-3.50\n2025-01-06,Salary,1000.00\n",
      );
      const rows = [
        ["2025-01-05", "-3.50", "HRK"],
        ["2025-01-06", "1000.00", "HRK"],
      ];
      writeFileSync(join(dir, "truth.json"), JSON.stringify({ "hrk.csv": { rows } }));
      expect(
        run("--truth", join(dir, "truth.json"), "--files", dir, "--out", dir, "--today", "2025-12-31").status,
      ).toBe(0);
      const [r] = JSON.parse(readFileSync(join(dir, "results.json"), "utf8")) as {
        outcome: string;
        questions: string[];
      }[];
      expect(r?.questions).toContain("рядок:не прочитано");
      expect(r?.outcome).toBe("flagged-wrong");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
