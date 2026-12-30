// ENG-08@engine FR 5: telling the currency of a sum not chosen yet is work of the file too, so it has a bound of its
// own. Every file here is invented.
import { describe, expect, it } from "vitest";

import { findTables, newWork, searchTable } from "../../domain/engine/index.ts";

const CELLS = [
  ["Buchungstag", "Verwendungszweck", "Betrag", "Währung", "Saldo"],
  ...Array.from({ length: 6 }, (_, at) => [
    `${13 + at}.05.2026`,
    `Laden ${at}`,
    `-${at + 1}0,00`,
    "EUR",
    `${500 - at * 7},00`,
  ]),
];
const table = findTables(CELLS)[0]!;
const input = { cells: CELLS, table, uploadedOn: "2026-07-01", balanceMeans: "money" as const };

describe("ENG-08@engine FR 5: the bound of the currency told before the sum", () => {
  it("ENG-08@engine FR 5: every column the sum may be is taken off it", () => {
    const work = newWork();
    const before = work.told;
    expect(searchTable(input, work).unreadCurrency).toBe("EUR");
    expect(before - work.told).toBeGreaterThanOrEqual(CELLS.length - 1);
  });

  it("ENG-08@engine FR 5: past it no currency is told, and the rest of the reading is the same", () => {
    const { unreadCurrency, ...rest } = searchTable(input, newWork({ told: 0 }));
    const { unreadCurrency: told, ...whole } = searchTable(input, newWork());
    expect([unreadCurrency, told]).toEqual([null, "EUR"]);
    expect(JSON.stringify(rest)).toBe(JSON.stringify(whole));
  });
});
