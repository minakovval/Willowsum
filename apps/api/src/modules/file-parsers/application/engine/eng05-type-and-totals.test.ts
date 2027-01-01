// What in a file says that «minus is money out» may be wrong: a type column in any words, and printed totals. Invented.
import { describe, expect, it } from "vitest";

import { zlibUnzip } from "../../adapters/excel/unzip.ts";
import { readEngineFile } from "./read-engine-file.ts";

const AMOUNTS = ["10.00", "5.00", "-30.00", "20.00", "-7.00"];
const read = (lines: readonly string[], amount: number) => {
  const header = lines.findIndex((line) => line.startsWith("Date;"));
  return readEngineFile(
    new TextEncoder().encode(lines.join("\n")),
    { uploadedOn: "2026-07-01", account: { id: "a", currency: "EUR", holds: "money" } },
    { tables: { [String(header + 1)]: { roles: { amount, balance: null } } } },
    zlibUnzip,
  );
};
const bySign = (reading: ReturnType<typeof read>) => reading.tables.some((table) => table.bySign);
const typed = (header: string, words: readonly string[]) =>
  read(
    [
      `Date;Description;${header};Amount`,
      ...AMOUNTS.map((amount, i) => `2026-06-${13 + i};Item ${"abcde"[i]};${words[i]};${amount}`),
    ],
    3,
  );
const PLAIN = AMOUNTS.map((amount, i) => `2026-06-${13 + i};Item ${"abcde"[i]};${amount}`);

describe("ENG-05@engine FR 7: a type column in words the engine does not know", () => {
  it.each([
    ["phrases", "Type", ["Direct debit", "Standing order", "Money in", "Direct debit", "Money in"]],
    [
      "long words",
      "Тип операції",
      ["Перерахування", "Перерахування", "Зарахування", "Списання", "Зарахування"],
    ],
    [
      "another order of words",
      "Type of transaction",
      ["Direct debit", "Standing order", "Money in", "Direct debit", "Money in"],
    ],
    ["a short name", "Txn type", ["Direct debit", "Standing order", "Money in", "Direct debit", "Money in"]],
    ["a colon", "Type:", ["Direct debit", "Standing order", "Money in", "Direct debit", "Money in"]],
    ["codes", "Transaction type", ["1", "1", "2", "1", "2"]],
    [
      "two phrases under another name",
      "Info",
      ["Direct debit", "Direct debit", "Money in", "Direct debit", "Money in"],
    ],
    [
      "two phrases, one of them once",
      "Info",
      ["Direct debit", "Direct debit", "Money in", "Direct debit", "Direct debit"],
    ],
    [
      "two phrases in different letter case",
      "Info",
      ["Direct debit", "DIRECT DEBIT", "Money in", "Direct debit", "money in"],
    ],
    ["two codes under another name", "Info", ["1", "1", "2", "1", "2"]],
    ["a type and a code", "Type/Code", ["Direct debit", "Standing order", "Money in", "Direct debit", "Fee"]],
    ["a side in short", "D/C", ["Out of it", "Out of it", "Into it", "Sent on", "Into it"]],
    [
      "a German name",
      "Buchungsart",
      ["Lastschrift", "Dauerauftrag", "Gutschrift", "Lastschrift", "Gutschrift"],
    ],
    ["repeating phrases", "Transaction", ["Sent on", "Sent on", "Into it", "Sent on", "Into it"]],
  ])("%s: the question stays", (_, header, words) => {
    const reading = typed(header, words);
    expect(bySign(reading)).toBe(false);
    expect(reading.open.some(({ field }) => field === "direction")).toBe(true);
  });

  it.each([
    ["the type of a card", "Card type", ["Gold card", "Blue card", "Red card", "Gold card", "Blue card"]],
    ["descriptions", "Transaction", ["Shop one", "Shop two", "Work", "Shop three", "Book gift"]],
    ["one type in every row", "Type", ["Card row", "Card row", "Card row", "Card row", "Card row"]],
  ])("%s: nothing is asked", (_, header, words) => {
    expect(bySign(typed(header, words))).toBe(true);
  });
});

describe("ENG-05@engine FR 7: printed totals", () => {
  const totals = (debit: string, credit: string) =>
    read([`Total debits;${debit}`, `Total credits;${credit}`, "Date;Description;Amount", ...PLAIN], 2);

  it("that fit only «plus is money out»: the question stays", () => {
    const reading = totals("35.00", "37.00");
    expect(bySign(reading)).toBe(false);
    expect(reading.open.some(({ field }) => field === "direction")).toBe(true);
  });

  it("that fit «minus is money out»: nothing is asked", () => {
    const reading = totals("37.00", "35.00");
    expect(bySign(reading)).toBe(true);
    expect(reading.status.status).not.toBe("mismatch");
  });
});
