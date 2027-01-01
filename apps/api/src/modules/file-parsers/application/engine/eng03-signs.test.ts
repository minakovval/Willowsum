// Every file here is invented.
import { describe, expect, it } from "vitest";

import { zlibUnzip } from "../../adapters/excel/unzip.ts";
import { readEngineFile } from "./read-engine-file.ts";
import { engineChecksOf } from "./review-rule.ts";
import type { EngineAnswers, EngineInput } from "./types.ts";

const current: EngineInput = {
  uploadedOn: "2026-07-01",
  account: { id: "a", currency: "EUR", holds: "money" },
};
const bytes = (lines: readonly string[]) => new TextEncoder().encode(lines.join("\n"));
const bare = (lines: readonly string[], input: EngineInput = current) =>
  readEngineFile(bytes(lines), input, {}, zlibUnzip);
const sumOf = (lines: readonly string[], input?: EngineInput) =>
  bare(lines, input).open.find(({ field }) => field === "amount");
/** Read with the sum column, which a file without a balance asks, told alone: no answer about the sign. */
const read = (lines: readonly string[], input: EngineInput = current, answers: EngineAnswers = {}) => {
  const asked = sumOf(lines, input)?.variants[0]?.answers.tables ?? {};
  const [table = "1", own] = Object.entries(asked)[0] ?? [];
  const told = { ...(own?.roles && { roles: own.roles }), ...answers.tables?.["1"] };
  const tables = Object.keys(told).length > 0 ? { [table]: told } : {};
  return readEngineFile(bytes(lines), input, { ...answers, tables }, zlibUnzip);
};
type Reading = ReturnType<typeof read>;

const HEADER = "Date;Description;Amount";
const rows = (amounts: readonly string[], words = "Item") =>
  amounts.map((amount, i) => `2026-06-${13 + i};${words} ${i};${amount}`);
const MIXED = ["-10.00", "-5.00", "100.00", "-20.00", "-7.00", "15.00", "-3.00", "-8.00"];
const file = (amounts: readonly string[] = MIXED, header = HEADER) => [header, ...rows(amounts)];

const asks = (reading: Reading) => reading.open.some(({ field }) => field === "direction");
const amountsOf = (reading: Reading) =>
  reading.tables.flatMap((table) => table.operations.map(({ amount }) => amount));
const closed = (reading: Reading) => reading.tables[0]!.bySign === true;

describe("ENG-03@engine FR 5: one column with both signs on a money account", () => {
  it("ENG-05@engine FR 7: a current account is not asked about, a minus is an expense", () => {
    const reading = read(file());
    expect(asks(reading)).toBe(false);
    expect(amountsOf(reading)).toEqual(["-10", "-5", "100", "-20", "-7", "15", "-3", "-8"]);
    expect(closed(reading)).toBe(true);
    expect(reading.tables[0]!.facts?.direction).toBeUndefined();
  });

  it("ENG-03@engine FR 5: the card of the sum column offers no choice of the sign", () => {
    expect(sumOf(file())!.variants).toHaveLength(1);
    expect(
      sumOf(file(), { ...current, account: { ...current.account!, holds: "debt" } })!.variants,
    ).toHaveLength(2);
  });

  it("ENG-03@engine FR 5: nothing is proven by it: not «Перевірено», and the rows are looked at", () => {
    const reading = read(file());
    expect(reading.status.status.startsWith("verified")).toBe(false);
    expect(engineChecksOf(reading, false).review).not.toBeNull();
    expect(engineChecksOf(reading, true).review).not.toBeNull();
  });

  it("ENG-03@engine FR 5: printed totals that add up still give no «Перевірено»", () => {
    const reading = read([...file(), ";Total income;115.00", ";Total expenses;53.00"]);
    expect(reading.status.status.startsWith("verified")).toBe(false);
  });

  it("ENG-03@engine FR 5: the answer «reversed» is taken", () => {
    const reading = read(file(), current, {
      tables: { "1": { direction: [{ field: "table", value: "reversed" }] } },
    });
    expect(reading.rejected).toEqual([]);
    expect(amountsOf(reading)).toEqual(["10", "5", "-100", "20", "7", "-15", "3", "8"]);
    expect(closed(reading)).toBe(false);
  });

  it("ENG-03@engine FR 5: a new account the person chose is one with money", () => {
    const reading = read(file(), { uploadedOn: "2026-07-01", account: null, newAccountHolds: "money" });
    expect(asks(reading)).toBe(false);
  });

  it.each<{ readonly name: string; readonly lines: readonly string[]; readonly of?: EngineInput }>([
    { name: "a card", lines: file(), of: { ...current, account: { ...current.account!, holds: "debt" } } },
    { name: "no account type known", lines: file(), of: { uploadedOn: "2026-07-01", account: null } },
    { name: "a line of a credit limit", lines: ["Credit limit: 2000.00", ...file()] },
    { name: "only minuses", lines: file(MIXED.map((a) => `-${a.replace("-", "")}`)) },
    { name: "only pluses", lines: file(MIXED.map((a) => a.replace("-", "+"))) },
    { name: "a header that names expenses", lines: file(MIXED, "Date;Description;Expenses") },
    { name: "marks of DR and CR", lines: file(["10.00 DR", "5.00 DR", "-100.00 CR", "20.00 DR"]) },
    {
      name: "purchases with a plus",
      lines: [HEADER, ...rows(["10.00", "12.00", "-100.00"], "Card payment")],
    },
    {
      name: "as many purchases with a plus as with a minus",
      lines: [HEADER, ...rows(["10.00", "-12.00"], "Purchase")],
    },
  ])("ENG-05@engine FR 7: $name: the question stays", ({ lines, of }) => {
    const reading = read(lines, of);
    expect(asks(reading)).toBe(true);
    expect(closed(reading)).toBe(false);
  });

  it.each([
    { name: "marks D and C", words: ["D", "D", "C", "D"] },
    { name: "words nobody reads", words: ["Оплата", "Оплата", "Поповнення", "Оплата"] },
    { name: "words read only in part", words: ["Debit", "Abc", "Credit", "Xyz"] },
    { name: "marks D and C beside a phrase", words: ["D", "D", "C", "Monthly plan charge"] },
    { name: "one word of a side among others", words: ["Debit", "Abc", "Bcd", "Cde"] },
    { name: "three types", words: ["Оплата", "Оплата", "Поповнення", "Комісія"] },
    { name: "three types in English", words: ["Payment", "Payment", "Deposit", "Fee"] },
    { name: "types and a phrase", words: ["Payment", "Fee", "Deposit", "Monthly plan charge"] },
  ])("ENG-05@engine FR 7: a type column, $name: the question stays", ({ words }) => {
    const lines = ["10.00", "5.00", "-100.00", "20.00"].map(
      (amount, i) => `2026-06-${13 + i};Item ${i};${words[i]};${amount}`,
    );
    const reading = read(["Date;Description;Type;Amount", ...lines]);
    expect(asks(reading)).toBe(true);
    expect(closed(reading)).toBe(false);
  });

  it.each(["Balance amount", "Залишок, сума"])(
    "ENG-05@engine FR 7: a broken balance headed «%s», left out by the person, leaves the question",
    (header) => {
      const lines = rows(MIXED).map((line, i) => `${line};${500 + ((i * 137) % 311)}.00`);
      const reading = readEngineFile(
        bytes([`${HEADER};${header}`, ...lines]),
        current,
        { tables: { "1": { roles: { amount: 2, balance: null } } } },
        zlibUnzip,
      );
      expect(asks(reading)).toBe(true);
      expect(closed(reading)).toBe(false);
    },
  );

  it("ENG-03@engine FR 5: most purchases with a minus do not ask", () => {
    const reading = read([HEADER, ...rows(["-10.00", "-12.00", "100.00"], "Card payment")]);
    expect(asks(reading)).toBe(false);
  });

  const withBalances = (balances: readonly number[]) => [
    "Date;Description;Amount;Balance",
    ...rows(MIXED).map((line, i) => `${line};${balances[i]!.toFixed(2)}`),
  ];
  const running = (flip: number) => {
    let balance = 1000;
    return MIXED.map((amount) => (balance += flip * Number(amount)));
  };

  it("ENG-03@engine FR 5: balances that go against the signs: not taken by the sign", () => {
    const reading = read(withBalances(running(-1)));
    expect(closed(reading)).toBe(false);
  });

  it("ENG-03@engine FR 5: a chain that breaks leaves the question", () => {
    const balances = running(1);
    balances[3]! += 111;
    balances[5]! -= 57;
    const reading = read(withBalances(balances));
    expect(closed(reading)).toBe(false);
    expect(asks(reading)).toBe(true);
  });

  it("ENG-03@engine FR 5: printed opening and closing balances that do not add up leave the question", () => {
    const reading = read([";Opening balance;1000.00", ...file(), ";Closing balance;1500.00"]);
    expect(closed(reading)).toBe(false);
  });

  it("ENG-09@engine FR 3: asked about where account memory speaks of the direction", () => {
    const reading = read(file(), { ...current, askSigns: true });
    expect(asks(reading)).toBe(true);
    expect(closed(reading)).toBe(false);
  });

  it("ENG-03@engine FR 5: a file of several accounts is asked about", () => {
    const lines = [
      "Date;Description;Amount;Account",
      ...rows(MIXED).map((line, i) => `${line};${i < 4 ? "UA111" : "UA222"}`),
    ];
    // The card of the sum column offers the sign as well: what follows the answer is what was offered.
    expect(sumOf(lines)!.variants).toHaveLength(2);
    const reading = read(lines);
    expect(closed(reading)).toBe(false);
  });
});
