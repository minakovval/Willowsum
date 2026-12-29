// Security review of #2749 (ENG-07 FR 2, FR 4): what may explain a balance on a date. Invented data.
import { Decimal } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";

import type { RecordLedger } from "../ledger.ts";
import { figureLines } from "./figures.ts";
import { statusOf, type ReadingStatusInput } from "./reading.ts";

type Row = readonly [date: string, amount: string, balance?: string];
interface Spec {
  readonly above?: readonly string[];
  readonly rows: readonly Row[];
  readonly below?: readonly string[];
  readonly means?: ReadingStatusInput["balanceMeans"];
  readonly reason?: string;
  /** The operation that reads as a balance line and is one only by an answer of the person. */
  readonly answered?: number;
}
const d = (value: string) => new Decimal(value);

/** The status of a statement of operations with lines above and below; every line not an operation is unread. */
function told({ above = [], rows, below = [], means = "money", reason = "no-date", answered }: Spec) {
  const cells = [
    ...above.map((line) => line.split(";")),
    ...rows.map(([date, amount], i) => [i === answered ? "Balance" : "Shop", date, amount]),
    ...below.map((line) => line.split(";")),
  ];
  const at = above.length;
  const operations = rows.map(([date, amount, balance], i) => ({
    record: at + i,
    date,
    amount: d(amount),
    balance: balance === undefined ? null : d(balance),
    currency: "EUR",
  }));
  const records = cells.slice(at).map((_, i) => ({
    index: at + i,
    class: i < rows.length && i !== answered ? "operation" : "unrecognised",
    reason: i < rows.length ? "date-and-amount" : reason,
    marks: [],
    date: null,
    continuationOf: null,
    amount: null,
    balance: null,
  }));
  const outside = [...cells.keys()].filter((i) => i < at || i >= at + rows.length || i - at === answered);
  return statusOf({
    cells,
    reading: {
      ledger: { records, failedChecks: [] } as unknown as RecordLedger,
      operations,
      chronological: operations.map(({ record }) => record),
    },
    lines: figureLines(cells, outside),
    amountColumns: [2],
    marked: false,
    mark: "dot",
    setAside: [],
    account: null,
    balanceMeans: means,
    previous: null,
    breaks: null,
    difference: null,
  } as ReadingStatusInput).status;
}

const TURNOVERS = ["Total debits;;30.00", "Total credits;;50.00"];
const PLAIN: Row[] = [
  ["2026-05-14", "-10.00"],
  ["2026-05-15", "50.00"],
  ["2026-05-16", "-20.00"],
];
const CHAINED: Row[] = [
  ["2026-05-14", "-10.00", "990.00"],
  ["2026-05-15", "50.00", "1040.00"],
  ["2026-05-16", "-20.00", "1020.00"],
];
const OPENING = "Opening balance;;1000.00";
const CLOSING = "Closing balance;;1020.00";
const on = (date: string, value: string) => `Balance;${date};${value}`;

describe("security review of #2749", () => {
  it("ENG-07@engine FR 2: an opening figure no check compared explains nothing", () => {
    const above = [...TURNOVERS, OPENING];
    expect(told({ above, rows: PLAIN, means: null })).toBe("verified");
    expect(told({ above, rows: PLAIN, means: null, below: [on("13.05.2026", "1000.00")] })).toBe(
      "unverified",
    );
  });

  it("ENG-07@engine FR 2: balances of rows in no proven chain explain nothing", () => {
    const rows: Row[] = [PLAIN[0]!, ["2026-05-15", "50.00", "77.00"], PLAIN[2]!];
    expect(told({ above: TURNOVERS, rows })).toBe("verified");
    for (const value of ["77.00", "127.00"]) {
      expect(told({ above: TURNOVERS, rows, below: [on("15.05.2026", value)] })).toBe("unverified");
    }
  });

  it("ENG-07@engine FR 4: a debt printed before its row takes the amount off", () => {
    const rows: Row[] = [
      ["2026-05-14", "-10.00", "1000.00"],
      ["2026-05-15", "50.00", "1010.00"],
      ["2026-05-16", "-20.00", "960.00"],
    ];
    const above = [OPENING, "Closing balance;;980.00"];
    const status = (value: string) => told({ above, rows, means: "debt", below: [on("15.05.2026", value)] });
    expect(status("960.00")).toBe("verified");
    expect(status("1060.00")).toBe("unverified");
  });

  it("ENG-07@engine FR 2: the same size with the other sign explains nothing", () => {
    const sized = (value: string) =>
      told({ above: [OPENING, CLOSING], rows: CHAINED, below: [on("17.05.2026", value)] });
    expect(sized("1020.00")).toBe("verified");
    expect(sized("-1020.00")).toBe("unverified");
  });

  it("ENG-07@engine FR 2: a total nothing adds up to is doubted, a line with no number of money is not", () => {
    const status = (reason: string) =>
      told({ above: [OPENING, CLOSING], rows: CHAINED, below: [on("17.05.2026", "-50.00")], reason });
    expect(status("total-does-not-match")).toBe("unverified");
    expect(status("no-amount")).toBe("verified");
  });

  it("ENG-07@engine FR 2: a balance line the person made an operation is no lost one", () => {
    expect(told({ above: [OPENING, CLOSING], rows: CHAINED, answered: 1 })).toBe("verified");
  });

  // N1: the number of one end on a day that is not that end's is no balance of that day.
  it.each([
    ["the opening balance after the last operation", "17.05.2026", "1000.00"],
    ["the opening balance on a day among the operations", "15.05.2026", "1000.00"],
    ["the closing balance on a day among the operations", "15.05.2026", "1020.00"],
  ])("ENG-07@engine FR 2: %s explains nothing", (_, date, value) => {
    for (const above of [[OPENING], [OPENING, CLOSING]]) {
      expect(told({ above, rows: CHAINED, below: [on(date, value)] })).toBe("unverified");
    }
  });

  it("ENG-07@engine FR 4: each end still explains its own days", () => {
    const status = (date: string, value: string) =>
      told({ above: [OPENING, CLOSING], rows: CHAINED, below: [on(date, value)] });
    expect(status("13.05.2026", "1000.00")).toBe("verified");
    expect(status("14.05.2026", "1000.00")).toBe("verified");
    expect(status("16.05.2026", "1020.00")).toBe("verified");
    expect(status("17.05.2026", "1020.00")).toBe("verified");
  });
});
