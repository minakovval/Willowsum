// The guards of the measuring script's arguments (it stops before it reads or writes anything else) and the stage-0
// outcome of a few tiny files measured against their truth.
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { xls } from "../src/modules/file-storage/synthetic-files.ts";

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

/** Writes the files and their truth into a new folder, measures them in one view, returns the report and the outcomes. */
function measure(files: Record<string, string>, truth: Record<string, unknown[][]>, view = "product") {
  const dir = mkdtempSync(join(tmpdir(), "measure-rows-"));
  try {
    for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
    writeFileSync(
      join(dir, "truth.json"),
      JSON.stringify(Object.fromEntries(Object.entries(truth).map(([file, rows]) => [file, { rows }]))),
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
      "--view",
      view,
    );
    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
    const results = JSON.parse(readFileSync(join(dir, "results.json"), "utf8")) as {
      file: string;
      outcome: string;
      wrong: Record<string, number>;
    }[];
    return {
      wrongSigns: Object.fromEntries(results.map((r) => [r.file, r.wrong.sign])),
      report: readFileSync(join(dir, "REPORT.md"), "utf8"),
      outcomes: Object.fromEntries(results.map((r) => [r.file, r.outcome])),
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("measure-import-corpus second view: a sign and a currency", () => {
  it("puts in the sign of a row the engine does not confirm", () => {
    const files = { "sign.csv": "Date,Description,Amount\n2025-01-05,Coffee,3.50\n2025-01-06,Fuel,70.00\n" };
    const truth = {
      "sign.csv": [
        ["2025-01-05", "-3.50", "EUR"],
        ["2025-01-06", "-70.00", "EUR"],
      ],
    };
    expect(measure(files, truth).outcomes["sign.csv"]).toBe("flagged-wrong");
    expect(measure(files, truth, "answered").outcomes["sign.csv"]).toBe("asked-right");
  });

  it("puts in the currency of a row that has none", () => {
    const files = {
      "currency.csv": "Date,Description,Amount\n2025-01-05,Coffee,-3.50\n2025-01-06,Salary,70.00\n",
    };
    const truth = {
      "currency.csv": [
        ["2025-01-05", "-3.50", "EUR"],
        ["2025-01-06", "70.00", "USD"],
      ],
    };
    expect(measure(files, truth).outcomes["currency.csv"]).toBe("flagged-wrong");
    expect(measure(files, truth, "answered").outcomes["currency.csv"]).toBe("asked-right");
  });
});

describe("measure-import-corpus the tenth rule at its edge", () => {
  it("lets flags on exactly a tenth of the fields count (5, not 8)", () => {
    // Five rows are 20 fields; the two years of the Buddhist era put a flag on two dates, one of them needless.
    const files = {
      "edge.csv":
        "Date,Description,Amount\n2025-01-05,Coffee,-3.50\n2025-01-06,Salary,20.00\n2025-01-07,Rent,-70.00\n" +
        "2568-01-08,Fuel,-7.00\n2568-01-09,Tea,-8.00\n",
    };
    const truth = {
      "edge.csv": [
        ["2025-01-05", "-3.50", "EUR"],
        ["2025-01-06", "20.00", "EUR"],
        ["2025-01-07", "-70.00", "EUR"],
        ["2025-01-08", "-7.00", "EUR"],
        ["2025-01-10", "-8.00", "EUR"],
      ],
    };
    expect(measure(files, truth).outcomes["edge.csv"]).toBe("flagged-wrong");
  });

  it("lets flags on just over a tenth of the fields count for nothing (8, not 5)", () => {
    // Nine rows are 36 fields; four dates carry a flag (more than 3.6), three of them needless.
    const day = (n: number) => `2025-01-0${n}`;
    const files = {
      "over.csv":
        "Date,Description,Amount\n" +
        [1, 2, 3, 4, 5, 6, 7, 8, 9]
          .map(
            (n) =>
              `${n > 5 ? day(n).replace("2025", "2568") : day(n)},Shop ${n},${n === 2 ? "" : "-"}${n}.50\n`,
          )
          .join(""),
    };
    const truth = {
      "over.csv": [1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => [
        n === 9 ? "2025-01-10" : day(n),
        `${n === 2 ? "" : "-"}${n}.50`,
        "EUR",
      ]),
    };
    expect(measure(files, truth).outcomes["over.csv"]).toBe("silent-money");
  });
});

describe("measure-import-corpus second view: the sign of a card is one answer for the file", () => {
  // The title line has the delimiter too: without one the upload check refuses the file, and nothing is read.
  const card =
    "Card: **** **** **** 1234,,\nDate,Description,Amount\n2025-01-05,Coffee,3.50\n2025-01-06,Books,20.00\n2025-01-07,Fuel,70.00\n";
  const rows = (...signs: string[]) => [
    ["2025-01-05", `${signs[0]}3.50`, "EUR"],
    ["2025-01-06", `${signs[1]}20.00`, "EUR"],
    ["2025-01-07", `${signs[2]}70.00`, "EUR"],
  ];

  it("flips every row when that mends more rows than it spoils", () => {
    const files = { "all.csv": card, "most.csv": card, "few.csv": card };
    const truth = {
      "all.csv": rows("-", "-", "-"),
      "most.csv": rows("-", "-", ""),
      "few.csv": rows("-", "", ""),
    };
    const { outcomes, wrongSigns } = measure(files, truth, "answered");
    expect(wrongSigns).toEqual({ "all.csv": 0, "most.csv": 1, "few.csv": 1 });
    expect(outcomes["all.csv"]).toBe("asked-right");
    // The row that was right is now wrong, and nothing warns about it.
    expect(outcomes["most.csv"]).toBe("silent-money");
    // Flipping would spoil more than it mends: the file stays as read, the wrong row with no warning.
    expect(outcomes["few.csv"]).toBe("silent-money");
  });
});

describe("measure-import-corpus a pending row with no date that the product leaves out", () => {
  const csv = "Date,Description,Amount\n2025-01-05,Coffee,-3.50\n2025-01-07,Rent,-700.00\n";
  const two = [
    ["2025-01-05", "-3.50", "EUR"],
    ["2025-01-07", "-700.00", "EUR"],
  ];

  it("counts toward completeness, and the report names the files and operations", () => {
    const truth = {
      "pending.csv": [...two, [null, "-8.99", "EUR", "processing"], [null, "-37.80", "EUR", "processing"]],
    };
    const { outcomes, report } = measure({ "pending.csv": csv }, truth);
    expect(outcomes["pending.csv"]).toBe("clean");
    expect(report).toContain("Пропущені рядки «в обробці» без дати (лише повнота): файлів 1, операцій 2.");
  });

  it("still gives 8 to a done row left out, and to a pending one that has a date", () => {
    const files = { "done.csv": csv, "dated.csv": csv };
    const truth = {
      "done.csv": [...two, ["2025-01-08", "-8.99", "EUR"]],
      "dated.csv": [...two, ["2025-01-08", "-8.99", "EUR", "processing"]],
    };
    const { outcomes } = measure(files, truth);
    expect(outcomes["done.csv"]).toBe("silent-money");
    expect(outcomes["dated.csv"]).toBe("silent-money");
  });
});

describe("measure-import-corpus an operation the truth calls broken", () => {
  const row = ["2025-01-05", "-3.50", "EUR"];
  const csv = (second: string) => `Date,Description,Amount\n2025-01-05,Coffee,-3.50\n${second}\n`;
  const broken = (date: string | null, amount: string | null, field: string) => [
    date,
    amount,
    "EUR",
    "",
    "",
    { broken: field },
  ];

  it("is right when the product shows the row as unread", () => {
    const { outcomes } = measure(
      { "shown.csv": csv("not a date,Salary,-75.00") },
      { "shown.csv": [row, broken(null, "-75.00", "date")] },
    );
    expect(outcomes["shown.csv"]).toBe("clean");
  });

  it("gives 8 when the product writes the row, flagged or not, or says nothing about it", () => {
    const files = {
      "written.csv": csv("2025-01-06,Salary,-75.00"),
      "flagged.csv": csv("2568-01-06,Salary,-75.00"),
      "absent.csv": "Date,Description,Amount\n2025-01-05,Coffee,-3.50\n",
    };
    const truth = {
      "written.csv": [row, broken("2025-01-06", null, "amount")],
      "flagged.csv": [row, broken(null, "-75.00", "date")],
      "absent.csv": [row, broken("2025-01-06", null, "amount")],
    };
    const { outcomes } = measure(files, truth);
    expect(outcomes).toEqual({
      "written.csv": "silent-money",
      "flagged.csv": "silent-money",
      "absent.csv": "silent-money",
    });
  });
});

describe("measure-import-corpus an unread row that is not the missing operation", () => {
  const row = ["2025-01-05", "-3.50", "EUR"];
  const csv = "Date,Description,Amount\n2025-01-05,Coffee,-3.50\nnot a date,Closing note,-55.00\n";

  it("gives 8 to a broken operation passed over beside an unread note", () => {
    const files = { "broken-date.csv": csv, "broken-amount.csv": `${csv}2025-01-06,Tea,-2.00\n` };
    const { outcomes } = measure(files, {
      "broken-date.csv": [row, [null, "-75.00", "EUR", "", "", { broken: "date" }]],
      "broken-amount.csv": [
        row,
        ["2025-01-06", "-2.00", "EUR"],
        ["2025-01-09", null, "EUR", "", "", { broken: "amount" }],
      ],
    });
    expect(outcomes).toEqual({
      "broken-date.csv": "silent-money",
      "broken-amount.csv": "silent-money",
    });
  });

  it("finds the broken row among other unread ones, whatever the sign read", () => {
    const files = {
      "both.csv": `${csv}2025-01-06,Tea,-2.00\n2025-01-07,Rent,-7.00\nnot a date,Salary,75.00\n`,
    };
    const truth = {
      "both.csv": [
        row,
        ["2025-01-06", "-2.00", "EUR"],
        ["2025-01-07", "-7.00", "EUR"],
        [null, "-75.00", "EUR", "", "", { broken: "date" }],
        [null, "-55.00", "EUR", "", "", { broken: "date" }],
      ],
    };
    expect(measure(files, truth).outcomes["both.csv"]).toBe("clean");
  });
});

describe("measure-import-corpus the fee lines of the report", () => {
  const op = (date: string, amount: string, fee: string | null, feeInAmount: boolean | null) => [
    date,
    amount,
    "EUR",
    "",
    "",
    { fee, feeInAmount },
  ];
  const rows = (inAmount: boolean) => [
    op("2025-01-05", "-3.50", "-0.50", inAmount),
    op("2025-01-06", "20.00", "0", null),
    op("2025-01-07", "-70.00", "-1.00", inAmount),
  ];
  const withFee =
    "Date,Description,Amount,Fee\n2025-01-05,Coffee,-3.50,0.50\n2025-01-06,Salary,20.00,0\n2025-01-07,Rent,-70.00,1.00\n";
  const noFee =
    "Date,Description,Amount\n2025-01-05,Coffee,-3.50\n2025-01-06,Salary,20.00\n2025-01-07,Rent,-70.00\n";

  it("counts the files with a fee outside the amount and those where the product does not show it", () => {
    const { report, outcomes } = measure(
      { "shown.csv": withFee, "hidden.csv": noFee },
      { "shown.csv": rows(false), "hidden.csv": rows(false) },
    );
    expect(report).toContain("Комісія поза сумою (довідково): файлів 2, з них продукт її не показує в 1.");
    expect(report).toContain("feeInAmount = true), а продукт відняв би її від суми: 0.");
    // The lines inform: the outcome is the one of the rows.
    expect(outcomes["hidden.csv"]).toBe("clean");
  });

  it("counts the operations whose fee is in the amount and the product would take off again (#2270)", () => {
    const { report } = measure({ "twice.csv": withFee }, { "twice.csv": rows(true) });
    expect(report).toContain("Комісія поза сумою (довідково): файлів 0, з них продукт її не показує в 0.");
    expect(report).toContain("feeInAmount = true), а продукт відняв би її від суми: 2.");
  });

  it("refuses a feeInAmount that is not true, false or null", () => {
    const dir = mkdtempSync(join(tmpdir(), "measure-fee-"));
    try {
      writeFileSync(join(dir, "a.csv"), noFee);
      writeFileSync(
        join(dir, "truth.json"),
        JSON.stringify({
          "a.csv": { rows: [["2025-01-05", "-3.50", "EUR", "", "", { feeInAmount: "no" }]] },
        }),
      );
      const result = run("--truth", join(dir, "truth.json"), "--files", dir, "--out", dir);
      expect(result.stderr).toContain("feeInAmount");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("measure-import-corpus a truth it cannot trust", () => {
  const refused = (cells: unknown[], ...options: string[]) => {
    const dir = mkdtempSync(join(tmpdir(), "measure-extra-"));
    try {
      writeFileSync(join(dir, "a.csv"), "Date,Description,Amount\n2025-01-05,Coffee,-3.50\n");
      writeFileSync(join(dir, "truth.json"), JSON.stringify({ "a.csv": { rows: [cells] } }));
      const out = options.length > 0 ? options : ["--out", dir];
      const result = run("--truth", join(dir, "truth.json"), "--files", dir, ...out);
      return { status: result.status, stderr: result.stderr };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };

  it.each([
    ["an unknown field name", { brokn: "date" }, "unknown extra field «brokn»"],
    ["the row's own state", { status: "processing", date: null }, "unknown extra field «status»"],
    ["an empty broken", { broken: "" }, "broken is «date», «amount» or null"],
    ["another broken", { broken: "currency" }, "broken is «date», «amount» or null"],
    ["a list", ["date"], "are an object"],
    ["a fee that is no number", { fee: "1,50", feeInAmount: true }, "fee is a decimal string"],
  ])("refuses extra fields with %s", (_, extra, message) => {
    const { status, stderr } = refused(["2025-01-05", "-3.50", "EUR", "", "", extra]);
    expect(status).not.toBe(0);
    expect(stderr).toContain(message);
  });

  it("asks for --out with --truth, so another set's file names do not land in this repository", () => {
    const { status, stderr } = refused(["2025-01-05", "-3.50", "EUR"], "--today", "2025-12-31");
    expect(status).not.toBe(0);
    expect(stderr).toContain("--truth needs --out");
  });
});

describe("measure-import-corpus a file the product refuses before reading", () => {
  const csv = "Date,Description,Amount\n2025-01-05,Coffee,-3.50\n2025-01-06,Salary,1000.00\n";
  // A control byte in a cell: the upload check takes it for no CSV, the CSV reader reads the rows all the same.
  const control = csv.replace("Coffee", "Coffee\u000c");
  const rows = [
    ["2025-01-05", "-3.50", "EUR"],
    ["2025-01-06", "1000.00", "EUR"],
  ];
  type Row = { file: string; outcome: string; refusedBefore?: string; readingOutcome?: string };
  let dir: string;
  let report: string;
  let results: Record<string, Row>;
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "measure-refused-"));
    writeFileSync(join(dir, "plain.csv"), csv);
    writeFileSync(join(dir, "control.csv"), control);
    writeFileSync(join(dir, "old.xls"), xls());
    // A wrong amount in the truth of the refused CSV: its reading is an error, which the report's lines must not count.
    const truth = {
      "plain.csv": { rows },
      "control.csv": { rows: [rows[0], ["2025-01-06", "100.00", "EUR"]] },
      "old.xls": { rows },
    };
    writeFileSync(join(dir, "truth.json"), JSON.stringify(truth));
    const result = run("--truth", join(dir, "truth.json"), "--files", dir, "--out", dir);
    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
    report = readFileSync(join(dir, "REPORT.md"), "utf8");
    results = Object.fromEntries(
      (JSON.parse(readFileSync(join(dir, "results.json"), "utf8")) as Row[]).map((r) => [r.file, r]),
    );
  });
  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("gives 6 to an old .xls the upload takes and the statement parse refuses, with no reading", () => {
    expect(results["old.xls"]).toMatchObject({ outcome: "refused", refusedBefore: "FORMAT_NOT_PARSED" });
    expect(results["old.xls"]).not.toHaveProperty("readingOutcome");
  });

  it("gives 6 to a file the upload check refuses, and keeps the outcome of its reading apart", () => {
    expect(results["control.csv"]).toMatchObject({
      outcome: "refused",
      refusedBefore: "UNSUPPORTED_FORMAT",
      readingOutcome: "silent-money",
    });
  });

  it("leaves an ordinary CSV as it was", () => {
    expect(results["plain.csv"]?.outcome).toBe("clean");
    expect(results["plain.csv"]).not.toHaveProperty("refusedBefore");
  });

  it("counts a refused file once, under 6, and names the refusals in their own lines", () => {
    expect(report).toContain("| 6 не прочитано | 2 |");
    expect(report).toContain("| 8 тиха помилка в грошах чи фактах | 0 |");
    expect(report).toContain("хибна сума: 0,");
    expect(report).toContain(
      "Продукт відмовляє до читання (вище це «6 не прочитано»): файлів 2 (FORMAT_NOT_PARSED: 1, UNSUPPORTED_FORMAT: 1). Їхніх рядків: 4, у лічильники помилок вище вони не входять.",
    );
    expect(report).toContain(
      "Якби продукт прийняв відмовлені під час завантаження (файлів 1), читання дало б: 8 тиха помилка в грошах чи фактах: 1.",
    );
  });
});
