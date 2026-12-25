// Security edges of money or debt (ENG-05 FR 7): a money account never turns printed spending into income in silence.
// Synthetic rows only.
import { Decimal } from "@willowsum/domain-kernel";
import { expect, it } from "vitest";

import type { BalanceMeaning, DirectionRow } from "../direction/decide.ts";
import { answerOwed, decideOwed, type OwedInput } from "./decide.ts";

const dec = (text: string) => new Decimal(text);
const row = (amount: string, balance: Decimal | null, type: string | null = null): DirectionRow => ({
  cells: [{ value: dec(amount), sign: amount.startsWith("-") ? "minus" : null, word: null }],
  type,
  balance,
});
const input = (rows: readonly DirectionRow[], more: Partial<OwedInput> = {}): OwedInput => ({
  rows,
  headers: ["Amount"],
  opening: null,
  closing: null,
  headerContradicts: false,
  dateColumns: [[rows.map((_, i) => new Date(Date.UTC(2026, 0, i + 1)).toISOString().slice(0, 10))]],
  others: [],
  chosen: "money",
  lines: [],
  descriptions: rows.map(() => null),
  ...more,
});
/** [amount, change of the balance, type] */
function chained(rows: readonly (readonly [string, string, string?])[]): DirectionRow[] {
  let balance = dec("1000");
  return rows.map(([amount, change, type]) => row(amount, (balance = balance.plus(change)), type ?? null));
}
const SPENT = ["-10", "-20", "30", "-40", "50", "-60", "-70", "-80"];
const plainFile = () => chained(SPENT.map((amount) => [amount, amount] as const));

it.each(["before", "after"])(
  "ENG-05@engine FR 7, edge case 14: minus rows %s the printed balances do not become income",
  (where) => {
    const minus = Array.from({ length: 20 }, (_, i) => row(`-${i + 1}`, null));
    const paid = chained(
      ["100", "200", "30", "150", "120", "110", "90", "80"].map((a) => [a, `-${a}`] as const),
    );
    const owed = decideOwed(input(where === "before" ? [...minus, ...paid] : [...paid, ...minus]));
    expect(owed.signs).toEqual(["expense-rows-come-in"]);
    expect(owed.balanceMeans!.basis).toBe("open");
    expect(owed.direction.rows.every((r) => r.amount === null)).toBe(true);
  },
);

it("ENG-05@engine FR 7: «Debit» in a column of types that raises the balance is a sign", () => {
  const rows = chained([
    ["35", "-35", "Credit"],
    ["30", "-30", "Credit"],
    ["34", "-34", "Credit"],
    ["27", "-27", "Credit"],
    ["28", "28", "Fee"],
    ["33", "33", "Debit"],
    ["19", "19", "Debit"],
  ]);
  const owed = decideOwed(input(rows));
  expect(owed.signs).toEqual(["expense-rows-come-in"]);
  expect(owed.question!.field).toBe("money-or-debt");
});

it.each([
  ["minimum-payment", "Обов\u02bcязковий платіж 100"],
  ["credit-limit", "кредитний л\u0069міт 5000"],
  ["credit-limit", "LIMITE DE CREDIT 5000"],
  ["credit-limit", "ΠΙΣΤΩΤΙΚΟ ΟΡΙΟ"],
  ["credit-limit", "Cre\u00addit limit"],
  ["credit-limit", "\uff23redit limit"],
])("ENG-05@engine FR 7: %s in «%s», however it is typed", (sign, line) => {
  expect(decideOwed(input(plainFile(), { lines: [line] })).signs).toEqual([sign]);
});

it("ENG-05@engine FR 7: a purchase word without its accents is one too; «solde du mois» is no debt", () => {
  const bought = chained(["5", "12", "33", "7", "81", "19", "6"].map((a) => [a, a] as const));
  const descriptions = bought.map(() => "PLATNOSC KARTA 12");
  expect(decideOwed(input(bought, { descriptions })).signs).toEqual(["purchase-rows-come-in"]);
  expect(decideOwed(input(plainFile(), { lines: ["Solde du mois", "Solde du compte"] })).signs).toEqual([]);
});

it("ENG-05@engine FR 7: a long run of accents is read in linear time", () => {
  const line = `a${"\u0301".repeat(80_000)}${"\u0323".repeat(80_000)}`;
  const started = performance.now();
  decideOwed(input(plainFile(), { lines: [line], descriptions: SPENT.map(() => line) }));
  expect(performance.now() - started).toBeLessThan(5_000);
}, 600_000);

it("ENG-05@engine FR 7: the answer is about the figure shown, and only money or debt", () => {
  const rows = plainFile();
  const open = decideOwed(input(rows, { chosen: null }));
  rows.forEach((r, i) => (rows[i] = { ...r, balance: r.balance!.negated() }));
  expect(answerOwed(open, "money").balanceMeans!.value).toBe("money");
  expect(() => answerOwed(open, "other" as BalanceMeaning)).toThrow("cannot be taken");
});

// Rows shown as spending in one way must not outvote those shown in another: a majority is counted for each.
it("ENG-05@engine FR 7, edge case 14: minus rows that raise the balance are a sign beside typed debits", () => {
  const rows = chained([
    ["12", "-12", "Debit"],
    ["-5.50", "5.50", "Adjustment"],
    ["20", "-20", "Debit"],
    ["41", "-41", "Debit"],
    ["7", "-7", "Debit"],
    ["-20", "20", "Adjustment"],
    ["30", "-30", "Debit"],
    ["-11", "11", "Adjustment"],
    ["99", "-99", "Debit"],
  ]);
  const owed = decideOwed(input(rows));
  expect(owed.signs).toEqual(["expense-rows-come-in"]);
  expect(owed.direction.rows.every((r) => r.amount === null)).toBe(true);
});

it("ENG-05@engine FR 7: typed debits that raise the balance are a sign beside minus rows that lower it", () => {
  const rows = chained([
    ["-10", "-10", "Transfer"],
    ["-7", "-7", "Transfer"],
    ["41", "41", "Debit"],
    ["30", "30", "Debit"],
    ["-42", "-42", "Transfer"],
    ["20", "20", "Debit"],
    ["-31", "-31", "Transfer"],
    ["99", "99", "Debit"],
    ["-15", "-15", "Transfer"],
  ]);
  expect(decideOwed(input(rows)).signs).toEqual(["expense-rows-come-in"]);
});

it.each([
  ["expense-rows-come-in", null],
  ["purchase-rows-come-in", "POS SHOP"],
])("ENG-05@engine FR 7: %s is not hidden by rows that are asked about anyway", (sign, bought) => {
  const type = bought ? "Kind" : "Debit";
  // «+» beside «Debit» contradicts it: those rows stay open and say nothing for the others.
  const signs = [
    ["+12", "Debit"],
    ["99", "Refund"],
    ["+13", "Debit"],
    ["30", type],
    ["7", "Refund"],
    ["+14", "Debit"],
    ["8", "Refund"],
    ["+15", "Debit"],
    ["41", type],
    ["5.50", "Refund"],
    ["+16", "Debit"],
    ["21", type],
  ] as const;
  const rows = chained(
    signs.map(([amount, name]) => [amount, name === "Refund" ? `-${amount}` : amount, name] as const),
  ).map((r, i) =>
    signs[i]![0].startsWith("+") ? { ...r, cells: [{ ...r.cells[0]!, sign: "plus-sign" as const }] } : r,
  );
  const descriptions = rows.map((r) => (r.type === "Refund" ? null : bought));
  expect(decideOwed(input(rows, { descriptions })).signs).toEqual([sign]);
});
