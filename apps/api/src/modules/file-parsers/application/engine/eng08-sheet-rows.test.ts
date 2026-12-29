// ENG-08@engine FR 11: in a workbook of several sheets the row told of a record is the row the «original» view shows.
// Every book here is invented.
import { describe, expect, it } from "vitest";

import { zlibUnzip } from "../../adapters/excel/unzip.ts";
import { book, row, text } from "../../domain/engine/excel/testing.ts";
import { readWorkbook } from "../../domain/engine/index.ts";
import { originalPage } from "../original-rows.ts";
import { parseStatement } from "../parse-statement.ts";
import { readEngineFile } from "./read-engine-file.ts";
import { statementOfEngine } from "./to-statement.ts";
import type { EngineInput, EngineReading } from "./types.ts";

const INPUT: EngineInput = { uploadedOn: "2026-07-01", account: { id: "a", currency: null, holds: "money" } };
const HEADER = ["Date", "Description", "Amount", "Balance"];

/** A sheet's rows from line 1; `[]` is a blank row. */
const sheet = (name: string, lines: readonly (readonly string[])[]) => ({
  name,
  rows: lines
    .map((cells, at) =>
      cells.length === 0
        ? ""
        : row(at + 1, ...cells.map((value, c) => text(`${"ABCDEF"[c]!}${at + 1}`, value))),
    )
    .join(""),
});

const OPENING = ["Opening balance", "", "", "1000.00"];
const AMOUNTS = [-1000, -500, 10000, -2000, -700, 1500, -300, -800];

/** `count` operations of one running balance of 1000.00, from the `from`-th; every one with its own words and sum. */
const operations = (tag: string, count: number, from = 0): string[][] => {
  let balance = 100000;
  return Array.from({ length: from + count }, (_, i) => {
    const amount = AMOUNTS[i % AMOUNTS.length]! - i;
    balance += amount;
    return [
      `2026-05-${String(13 + i).padStart(2, "0")}`,
      `Shop ${tag}${i}`,
      (amount / 100).toFixed(2),
      (balance / 100).toFixed(2),
    ];
  }).slice(from);
};

const PER_ACCOUNT = [
  sheet("Card A", [
    ["Statement of card A"],
    [],
    OPENING,
    HEADER,
    ...operations("a", 8),
    [],
    ["Printed for A"],
  ]),
  sheet("Card B", [
    ["Statement of card B"],
    ["Holder: Sample Person"],
    ["Period: May"],
    [],
    OPENING,
    HEADER,
    ...operations("b", 6),
    [],
    ...operations("b", 2, 6),
  ]),
];
const ONE_TABLE = [
  sheet("2025", [OPENING, HEADER, ...operations("a", 8), [], []]),
  sheet("2026", [["Yearly statement"], [], HEADER, ...operations("b", 6, 8), [], ...operations("b", 2, 14)]),
];
const SECOND_ONLY = [
  sheet("Summary", [["Closing figure", "974.50"]]),
  sheet("Operations", [["Statement"], [], OPENING, HEADER, ...operations("a", 8)]),
];
const FIRST_ALONE = [
  sheet("Operations", [["Statement"], [], [], OPENING, HEADER, ...operations("a", 8)]),
  sheet("Notes", [["Thank you"], ["Fees", "1.00"]]),
];

const SHAPES = [
  ["a sheet per account", PER_ACCOUNT],
  ["one table over several sheets", ONE_TABLE],
  ["the only table on the second sheet", SECOND_ONLY],
  ["the first sheet read alone", FIRST_ALONE],
] as const;

const read = (bytes: Uint8Array): EngineReading => readEngineFile(bytes, INPUT, {}, zlibUnzip);

/** The cells of every record of the engine, in file order. */
function recordsOf(bytes: Uint8Array): string[][] {
  const made = readWorkbook(bytes, zlibUnzip);
  if (made.kind !== "book") throw new Error("no book");
  return made.sheets.flatMap((one) => one.records.map((record) => [...record.cells]));
}

/** The cells the «original» view shows at `line`, without the added account column; null past its end. */
function shown(bytes: Uint8Array, line: number): string[] | null {
  const page = originalPage(bytes, {}, Math.ceil(line / 50));
  const found = page.rows.find((one) => one.row === line);
  if (!found) return null;
  return found.cells.filter((_, c) => c !== page.sheetColumn);
}

const trimmed = (cells: readonly string[]) => {
  const out = [...cells];
  while (out.length > 0 && out.at(-1) === "") out.pop();
  return out;
};

const linesOfReading = (reading: EngineReading) => [
  ...reading.tables.flatMap((table) => table.operations),
  ...reading.report,
];

describe("ENG-08@engine FR 11: a row of a workbook is numbered as the original view shows it", () => {
  for (const [shape, sheets] of SHAPES) {
    it(`ENG-08@engine FR 11: ${shape} — every operation and report line shows its own cells`, () => {
      const bytes = book({ sheets });
      const records = recordsOf(bytes);
      const reading = read(bytes);
      expect(reading.refused).toBeNull();
      const operationsRead = reading.tables.flatMap((table) => table.operations);
      expect(operationsRead.length).toBeGreaterThanOrEqual(4);
      const total = originalPage(bytes, {}, 1).lines;
      for (const { record, row: line } of linesOfReading(reading)) {
        const own = trimmed(records[record]!);
        if (line <= total) expect([record, trimmed(shown(bytes, line)!)]).toEqual([record, own]);
      }
      for (const operation of operationsRead) {
        // An operation the old view holds is shown there; one it does not hold is past its end.
        const cells = trimmed(records[operation.record]!);
        const holds = Array.from({ length: total }, (_, i) => trimmed(shown(bytes, i + 1)!)).some(
          (one) => JSON.stringify(one) === JSON.stringify(cells),
        );
        expect([operation.record, operation.row <= total]).toEqual([operation.record, holds]);
      }
      const numbers = new Map(linesOfReading(reading).map(({ record, row: line }) => [record, line]));
      expect(new Set(numbers.values()).size).toBe(numbers.size);
    });
  }

  it("ENG-07@engine FR 11: a question's row of a later sheet points at its own row", () => {
    const dated = (tag: string) => operations(tag, 4).map(([, ...rest], i) => [`0${1 + i}/05/2026`, ...rest]);
    const bytes = book({
      sheets: [
        sheet("Card A", [["Statement of card A"], [], HEADER, ...dated("a")]),
        sheet("Card B", [["Statement of card B"], [], HEADER, ...dated("b")]),
      ],
    });
    const records = recordsOf(bytes);
    const reading = read(bytes);
    // The records a question names: the server lists them in `lines` with these `row`s.
    const named = new Set([
      ...reading.blocks.flatMap((block) => block.example ?? []),
      ...reading.open.flatMap((field) => [
        ...(field.example === null ? [] : [field.example]),
        ...field.variants
          .flatMap((v) => (v.reads ?? []) as ({ record: number } | null)[])
          .flatMap((r) => (r ? [r.record] : [])),
      ]),
    ]);
    const asked = linesOfReading(reading).filter(({ record }) => named.has(record));
    expect(asked.some(({ record }) => records[record]!.join().includes("Shop b"))).toBe(true);
    for (const { record, row: line } of asked)
      expect(trimmed(shown(bytes, line)!)).toEqual(trimmed(records[record]!));
  });

  it("ENG-08@engine FR 10: the old reading's words stay with their own operation on every sheet", () => {
    const bytes = book({ sheets: PER_ACCOUNT });
    const made = statementOfEngine(parseStatement(bytes), read(bytes), "money");
    for (const event of made.parsed.events.events.filter((one) => one.legs.length > 0))
      expect(shown(bytes, event.row)!.join(";")).toContain(event.description!);
  });
});
