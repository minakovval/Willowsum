import { readdirSync, readFileSync } from "node:fs";
import { Decimal } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";

import { PROFILES } from "../../../../../../scripts/lib/corpus/profiles.ts";
import {
  buildLedger,
  chooseReading,
  findTables,
  layoutOf,
  NothingToImportError,
  readingOf,
  readText,
  splitTable,
  type Reading,
  type ReadingOperation,
  type RecordLedger,
  type SplitCandidate,
  type TableRoles,
} from "../index.ts";

const readDate: TableRoles["readDate"] = (cell) =>
  /^\d{4}-\d{2}-\d{2}$/.test(cell) ? { kind: "value", value: cell } : { kind: "unreadable" };
const readFigure: TableRoles["readFigure"] = (cell) =>
  /^-?\d+(\.\d+)?$/.test(cell) ? { kind: "value", value: new Decimal(cell) } : { kind: "unreadable" };
const roles = (date: number, over: Partial<TableRoles> = {}): TableRoles => ({
  dateColumn: date,
  descriptionColumns: [date + 1],
  amountColumns: [date + 2],
  balanceColumn: null,
  stateColumn: null,
  balanceRecords: new Set(),
  totalRecords: new Set(),
  readDate,
  readFigure,
  readState: () => ({ pending: false, open: false }),
  ...over,
});

function candidates(text: string): readonly SplitCandidate[] {
  const found = splitTable(text);
  if (found.kind !== "split") throw new Error(found.reason);
  return found.candidates;
}

function readingFrom(candidate: SplitCandidate, tableRoles: TableRoles): Reading {
  const cells = candidate.records.map((record) => record.cells);
  const layouts = findTables(cells).map((table) => layoutOf(table, tableRoles));
  let ledger: RecordLedger;
  try {
    ledger = buildLedger(
      cells,
      layouts,
      candidate.records.map((record) => record.marks),
    );
  } catch (error) {
    if (!(error instanceof NothingToImportError)) throw error;
    ledger = error.ledger;
  }
  return readingOf(candidate.records, layouts, ledger);
}

/** The proof of a `;` text with the columns date, description, amount and, when asked, balance. */
const provenOf = (balance: boolean, ...lines: string[]) =>
  readingFrom(candidates(lines.join("\n"))[0]!, roles(0, { balanceColumn: balance ? 3 : null })).proven;

const op = (line: number, amount: string, over: Partial<ReadingOperation> = {}): ReadingOperation => ({
  line,
  date: "2026-03-01",
  amount: new Decimal(amount),
  description: `Shop ${line}`,
  pending: false,
  ...over,
});
const reading = (operations: ReadingOperation[], proven = false): Reading => ({ operations, proven });
const base = () => [op(1, "-1.50"), op(2, "-2")];
const other = () => [op(1, "-150"), op(2, "-2")];

describe("ENG-02@engine FR 2: which reading of a file, or a question", () => {
  it("ENG-02@engine FR 2: the same operations with another delimiter or order raise no question", () => {
    const same = reading([...base()].reverse());
    expect(chooseReading([reading(base()), same])).toEqual({
      kind: "decided",
      reading: 0,
      reason: "same-operations",
    });
    expect(chooseReading([reading(base())])).toMatchObject({ reading: 0, reason: "only-one" });
  });

  it("ENG-02@engine FR 2: equal amounts of another scale are the same", () => {
    const scaled = reading([op(1, "-1.5"), op(2, "-2.00")]);
    expect(chooseReading([reading(base()), scaled])).toMatchObject({ reason: "same-operations" });
  });

  it("ENG-02@engine FR 2: the best-placed reading does not win without a proof", () => {
    expect(chooseReading([reading(base()), reading(other()), reading(base())])).toMatchObject({
      kind: "open",
      variants: [0, 1],
    });
  });

  it("ENG-02@engine FR 2: the one proven set of operations is taken, wherever it stands", () => {
    expect(chooseReading([reading(other()), reading(base()), reading(base(), true)])).toEqual({
      kind: "decided",
      reading: 2,
      reason: "proven",
    });
    // Among readings with the same operations the proven one has nothing left unread to ask about.
    expect(chooseReading([reading(base()), reading(base(), true)])).toMatchObject({
      reading: 1,
      reason: "same-operations",
    });
  });

  it("ENG-02@engine FR 2: two different proven sets are open", () => {
    expect(chooseReading([reading(base(), true), reading(other(), true)])).toMatchObject({
      kind: "open",
      variants: [0, 1],
      example: { line: 1 },
    });
  });

  it.each([
    ["a counted duplicate", [...base(), op(2, "-2")], 2],
    ["only the description", [op(1, "-1.50"), op(2, "-2", { description: "Shop" })], 2],
    ["only the date", [op(1, "-1.50"), op(2, "-2", { date: null })], 2],
    ["only the pending mark", [op(1, "-1.50"), op(2, "-2", { pending: true })], 2],
    ["one operation fewer", [op(1, "-1.50")], 2],
  ])("ENG-02@engine FR 2: a difference in %s is a question", (_, operations, line) => {
    expect(chooseReading([reading(base()), reading(operations)])).toMatchObject({
      kind: "open",
      example: { line },
    });
  });

  it("ENG-02@engine FR 2: a reading without operations is no variant unless its balances prove that", () => {
    expect(chooseReading([reading([]), reading(base())])).toEqual({
      kind: "decided",
      reading: 1,
      reason: "only-one-with-operations",
    });
    expect(chooseReading([reading([], true), reading(base())])).toMatchObject({
      kind: "decided",
      reading: 0,
      reason: "proven",
    });
    expect(chooseReading([reading([]), reading([])])).toEqual({ kind: "none", provenEmpty: false });
    expect(chooseReading([reading([], true)])).toEqual({ kind: "none", provenEmpty: true });
    expect(chooseReading([])).toEqual({ kind: "none", provenEmpty: false });
  });

  it("ENG-02@engine FR 2: 100 000 records in six readings are compared in linear time", () => {
    const many = () => Array.from({ length: 100_000 }, (_, i) => op(i + 1, `-${i}.50`));
    const last = [...many().slice(0, -1), op(100_000, "-1")];
    const readings = [many(), many(), many(), many(), many(), last].map((ops) => reading(ops));
    const start = performance.now();
    expect(chooseReading(readings)).toMatchObject({ kind: "open", example: { line: 100_000 } });
    expect(performance.now() - start).toBeLessThan(10_000);
  }, 30_000);
});

describe("ENG-02@engine FR 2: a proof is an equality of the file's own numbers", () => {
  const a = "2026-03-01;Rent;-10";
  const b = "2026-03-02;Food;-20";
  const c = "2026-03-03;Fuel;-30";

  it("ENG-02@engine FR 2: a running balance that holds over the operations, oldest or newest first", () => {
    const rows = [`${a};90`, `${b};70`, `${c};40`];
    expect(provenOf(true, ...rows)).toBe(true);
    expect(provenOf(true, ...[...rows].reverse())).toBe(true);
    expect(provenOf(true, `${a};90`, `${b};70`, `${c};41`)).toBe(false);
    // One equality is a coincidence.
    expect(provenOf(true, `${a};90`, `${b};70`)).toBe(false);
  });

  it("ENG-02@engine FR 2: opening and closing balances around the operations", () => {
    const opening = "2026-03-01;Opening balance;100";
    expect(provenOf(false, opening, a, b, "2026-03-03;Closing balance;70")).toBe(true);
    expect(provenOf(false, opening, a, b, "2026-03-03;Closing balance;60")).toBe(false);
    expect(provenOf(false, opening, a, b)).toBe(false);
  });

  it("ENG-02@engine FR 2: a total of at least two records, but not of one or of some of them", () => {
    expect(provenOf(false, a, b, ";Total;-30")).toBe(true);
    expect(provenOf(false, a, ";Total;-10")).toBe(false);
    expect(provenOf(false, a, b, ";Total;-31")).toBe(false);
    expect(provenOf(false, a, b, ";Total;-30", c)).toBe(false);
  });

  it("ENG-02@engine FR 2: a total of one direction, printed without its sign", () => {
    expect(provenOf(false, a, b, ";Total debits;30")).toBe(true);
  });

  it("ENG-02@engine FR 2: a total does not prove amounts that the printed balances contradict", () => {
    const records = candidates(
      "2026-03-01;Shop;-20;-22;78\n2026-03-02;Cafe;-25;-28;50\n2026-03-03;Rent;-30;-38;12\n;Total;-75;;12",
    )[0]!;
    const [original, booked] = [2, 3].map((column) =>
      readingFrom(records, roles(0, { amountColumns: [column], balanceColumn: 4 })),
    );
    expect(chooseReading([original!, booked!]).kind).toBe("open");
  });

  it("ENG-02@engine FR 2: rows of another delimiter below two equal balances are no empty period", () => {
    const readings = candidates(
      [
        "2026-03-01,Opening balance,500",
        "2026-03-31,Closing balance,500",
        "2026-03-02;Shop;-20",
        "2026-03-04;Back;20",
        "2026-03-05;Cafe;-7",
      ].join("\n"),
    ).map((candidate) => readingFrom(candidate, roles(0)));
    expect(readings.some(({ operations, proven }) => proven && operations.length === 0)).toBe(false);
    const choice = chooseReading(readings);
    expect(choice.kind === "decided" && readings[choice.reading]!.operations.length).toBe(3);
  });

  it("ENG-02@engine FR 2: a record left unrecognised takes the proof away", () => {
    expect(provenOf(false, a, b, ";Total;-30", "2026-03-03;Broken;x")).toBe(false);
  });

  it("ENG-02@engine FR 2: equal balances and no operation prove an empty period", () => {
    const opening = "2026-03-01;Opening balance;500";
    expect(provenOf(false, opening, "2026-03-31;Closing balance;500")).toBe(true);
    expect(provenOf(false, opening, "2026-03-31;Closing balance;400")).toBe(false);
  });
});

describe("ENG-02@engine edge case 3: no balances, no totals, two delimiters with other operations", () => {
  it("ENG-02@engine edge case 3: both variants are shown on the example of one line", () => {
    const text = Array.from(
      { length: 4 },
      (_, i) => `2026-03-0${i + 1},Rent ${i},-1${i},memo;2026-03-0${i + 1};Food ${i};-2${i}`,
    ).join("\n");
    const found = candidates(text).filter((c) => c.plausible);
    expect(found.map((c) => c.delimiter).sort()).toEqual([",", ";"]);
    const readings = found.map((c) => readingFrom(c, roles(c.delimiter === "," ? 0 : 1)));
    expect(readings.map((r) => [r.operations.length, r.proven])).toEqual([
      [4, false],
      [4, false],
    ]);
    const choice = chooseReading(readings);
    if (choice.kind !== "open") throw new Error(choice.kind);
    expect(choice.example.line).toBe(1);
    expect(
      choice.example.reads.map((read) => `${read!.description} ${read!.amount.toString()}`).sort(),
    ).toEqual(["Food 0 -20", "Rent 0 -10"]);
  });
});

describe("ENG-02@engine FR 2: the delimiter over the working corpus", () => {
  // Not the whole of AC 1: its 155-file comparison set is not in the repository, and the end of its chain needs the
  // date and number readers. These are the working text files whose generator profile records the delimiter.
  it("ENG-02@engine FR 2: no file has one plausible reading with another delimiter than the reference", () => {
    const folder = new URL("../../../../../../import-corpus/files/", import.meta.url);
    let checked = 0;
    for (const name of readdirSync(folder)) {
      if (!name.endsWith(".expected.json")) continue;
      const expected = JSON.parse(readFileSync(new URL(name, folder), "utf8")) as {
        file: string;
        group: string;
      };
      if (expected.group !== "working") continue;
      const profile = PROFILES.find(({ id }) => expected.file.startsWith(`${id}.`));
      if (profile?.layout.kind !== "csv") continue;
      const text = readText(readFileSync(new URL(expected.file, folder)));
      if (text.kind !== "text") continue;
      // The plausible readings, or all of them when none is: one plausible reading is then the only one here.
      const delimiters = candidates(text.text).map((c) => c.delimiter);
      expect({ name, delimiters }).toMatchObject({
        delimiters: expect.arrayContaining([profile.layout.delimiter]) as unknown,
      });
      checked++;
    }
    expect(checked).toBeGreaterThanOrEqual(70);
  }, 30_000);
});
