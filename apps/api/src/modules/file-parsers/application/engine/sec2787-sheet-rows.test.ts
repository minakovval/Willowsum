// ENG-08@engine FR 11 (security review of #2787): a row number names one record, whatever the sheets are called.
// Every book here is invented.
import { describe, expect, it, vi } from "vitest";

import { zlibUnzip } from "../../adapters/excel/unzip.ts";
import { partsOf, row, text, zip } from "../../domain/engine/excel/testing.ts";
import { parseStatement } from "../parse-statement.ts";
import { originalPage } from "../original-rows.ts";
import type * as workbookDelimited from "../workbook-delimited.ts";
import { readEngineFile } from "./read-engine-file.ts";
import { statementOfEngine } from "./to-statement.ts";
import type { EngineInput } from "./types.ts";

const old = vi.hoisted(() => ({ refuses: false }));
vi.mock("../workbook-delimited.ts", async (original) => {
  const real = await original<typeof workbookDelimited>();
  const oldRowsOf: typeof real.oldRowsOf = (...given) => {
    if (old.refuses) throw new Error("not read");
    return real.oldRowsOf(...given);
  };
  return { ...real, oldRowsOf };
});

const INPUT: EngineInput = { uploadedOn: "2026-07-01", account: { id: "a", currency: null, holds: "money" } };
const AMOUNTS = [-1000, -500, 10000, -2000, -700, 1500, -300, -800];

/** One statement of eight operations, each with its own words and sum. */
function sheet(mark: string, tag: string, cents: number) {
  let balance = 100000;
  const lines = [
    ["Opening balance", "", "", "1000.00"],
    ["Date", "Description", "Amount", "Balance"],
    ...AMOUNTS.map((base, i) => {
      const amount = base - cents - i;
      balance += amount;
      return [`2026-05-${13 + i}`, `Shop ${tag}${i}`, (amount / 100).toFixed(2), (balance / 100).toFixed(2)];
    }),
  ];
  return {
    name: mark,
    rows: lines
      .map((cells, at) => row(at + 1, ...cells.map((v, c) => text(`${"ABCD"[c]!}${at + 1}`, v))))
      .join(""),
  };
}

/** The names as they stand in the XML of the workbook. */
function named(first: string, second: string): Uint8Array {
  const parts = partsOf({ sheets: [sheet("FIRST", "a", 0), sheet("SECOND", "b", 5000)] });
  return zip(
    parts.map((part) =>
      part.name === "xl/workbook.xml"
        ? { ...part, content: String(part.content).replace("FIRST", first).replace("SECOND", second) }
        : part,
    ),
  );
}

describe("ENG-08@engine FR 11: two operations never share a row number", () => {
  for (const [what, first, second] of [
    ["two sheets of one name", "Card", "Card"],
    ["two names that are one once stored", "Card &#xD800;", "Card &#xD801;"],
  ] as const) {
    it(`ENG-08@engine FR 11: ${what} — every operation keeps its own number`, () => {
      const bytes = named(first, second);
      const reading = readEngineFile(bytes, INPUT, {}, zlibUnzip);
      expect(reading.refused).toBeNull();
      const { events } = statementOfEngine(parseStatement(bytes), reading, "money").parsed.events;
      const read = events.filter((event) => event.legs.length > 0);
      expect(read.length).toBe(16);
      expect(new Set(events.map((event) => event.row)).size).toBe(events.length);
      // The first sheet's operations are the ones shown at their numbers.
      const page = originalPage(bytes, {}, 1);
      for (const event of read.filter((one) => one.description!.startsWith("Shop a")))
        expect(page.rows.find((one) => one.row === event.row)?.cells.join(";")).toContain(event.description!);
    });
  }

  it("ENG-08@engine FR 11: a book the old reading refuses is numbered in file order", () => {
    old.refuses = true;
    try {
      const reading = readEngineFile(named("Card A", "Card B"), INPUT, {}, zlibUnzip);
      const operations = reading.tables.flatMap((table) => table.operations);
      expect(operations.length).toBe(16);
      for (const { record, row: line } of operations) expect(line).toBe(record + 1);
    } finally {
      old.refuses = false;
    }
  });

  it("ENG-05@engine FR 10: the checks say how the rows are numbered", () => {
    const checksOf = (bytes: Uint8Array) =>
      statementOfEngine(parseStatement(bytes), readEngineFile(bytes, INPUT, {}, zlibUnzip), "money").parsed
        .checks.engine!;
    expect(checksOf(named("Card A", "Card B")).numbering).toBe("sheets");
    expect(checksOf(zip(partsOf({ sheets: [sheet("Card", "a", 0)] })))).not.toHaveProperty("numbering");
  });
});
