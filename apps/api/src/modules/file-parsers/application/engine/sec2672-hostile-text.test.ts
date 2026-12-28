// Hostile text of #2672: every file here is invented.
import { Decimal } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";

import { zlibUnzip } from "../../adapters/excel/unzip.ts";
import { narrowed, widened } from "../../domain/engine/index.ts";
import { findFigures, type FigureRecord } from "../../domain/engine/table/totals.ts";
import { readEngineFile } from "./read-engine-file.ts";

const read = (text: string) =>
  readEngineFile(
    new TextEncoder().encode(text),
    { uploadedOn: "2026-07-01", account: { id: "acc-1", currency: null, holds: "money" } },
    {},
    zlibUnzip,
  );

describe("ENG-01@engine FR 6: an invisible character printed in an aligned file", () => {
  const pad = (cell: string, width: number) =>
    cell + " ".repeat(width - cell.length - (cell.match(/[\u3040-\u9fff]/g)?.length ?? 0));
  const file = (mark: string) => {
    let cents = 100000;
    const rows = [-1000, -500, 10000, -2000, -700, 1500, -300, -800].map((amount, at) => {
      cents += amount;
      const figure = (amount / 100).toFixed(2);
      const printed = at === 5 ? `1${mark}5.00` : figure;
      const payee = at % 2 ? "Shop" : "東京電力";
      return `${pad(`${13 + at}.05.2026`, 12)}${pad(payee, 20)}${pad(printed, 12)}${(cents / 100).toFixed(2)}`;
    });
    const header = `${pad("Date", 12)}${pad("Payee", 20)}${pad("Amount", 12)}Balance`;
    return [header, ...rows].join("\n");
  };

  const neverJoins = (mark: string) => {
    const reading = read(file(mark));
    expect(reading.tables.flatMap((t) => t.operations.map((o) => o.amount))).not.toContain("15");
    expect(reading.open.some(({ blocks }) => blocks)).toBe(true);
  };

  it("ENG-01@engine FR 6: U+200B between digits never joins them", () => neverJoins("\u200b"));
  it("ENG-01@engine FR 6: U+2064 between digits never joins them", () => neverJoins("\u2064"));

  it("ENG-02@engine FR 1: a cut for wide characters is not proven, though its balances fit", () => {
    let cents = 100000;
    const line = (date: string, payee: string, debit: string, credit: string, balance: string) =>
      `${pad(date, 12)}${pad(payee, 20)}${pad(debit, 9)}${pad(credit, 9)}${balance}`;
    const rows = [-1000, -500, 10000, -2000, -700, 1500, -300, -800].map((amount, at) => {
      cents += amount;
      const figure = (Math.abs(amount) / 100).toFixed(2);
      const [debit, credit] = amount < 0 ? [figure, ""] : ["", figure];
      return line(
        `${13 + at}.05.2026`,
        at % 2 ? "Shop" : "東京電力株式会社",
        debit,
        credit,
        (cents / 100).toFixed(2),
      );
    });
    const opening = line("12.05.2026", "Opening balance", "", "", "1000.00");
    const header = line("Date", "Payee", "Debit", "Credit", "Balance");
    const reading = read([header, opening, ...rows].join("\n"));
    expect(reading.tables.flatMap((t) => t.operations)).toHaveLength(8);
    expect(reading.status.status).toBe("unverified");
  });

  it("ENG-01@engine FR 6: the source text comes back whole", () => {
    for (const text of ["東  1\u20645", "東\u2064  京", "\u2064東  \u{1f600}\u2064"]) {
      expect(narrowed(widened(text)!)).toBe(text);
    }
  });
});

describe("ENG-01@engine FR 7: long words outside every table", () => {
  it("ENG-01@engine FR 7: are looked at in time that grows with the size", () => {
    const line = `${"a".repeat(32_000)}1;${"b".repeat(32_000)}1\n`;
    const rows = "Date;Payee;Amount\n01.03.2026;Shop;-4.00\n02.03.2026;Shop;-5.00\n";
    const from = performance.now();
    expect(read(`${rows}\n${line.repeat(16)}`).refused).toBeNull();
    expect(performance.now() - from).toBeLessThan(3000);
  }, 60_000);
});

describe("ENG-02@engine FR 6: «New Balance» between operations", () => {
  const record = (
    index: number,
    amount: string,
    wording: FigureRecord["wording"] = "other",
  ): FigureRecord => ({
    index,
    wording,
    known: null,
    sound: true,
    amount: new Decimal(amount),
    balance: null,
    dated: true,
    pending: false,
  });

  it.each([true, false])(
    "ENG-02@engine FR 6: equal to the expected balance is asked (column: %s)",
    (column) => {
      const records = [
        record(0, "100", "balance"),
        record(1, "10"),
        record(2, "20"),
        record(3, "130", "maybe-balance"),
        record(4, "5"),
      ];
      expect(findFigures(records, column).findings.get(3)).toBe("balance-or-operation");
    },
  );
});
