// Every file here is invented.
import { describe, expect, it } from "vitest";

import { zlibUnzip } from "../../adapters/excel/unzip.ts";
import { readEngineFile } from "./read-engine-file.ts";
import type { EngineAnswers, EngineInput } from "./types.ts";

const bytes = (lines: readonly string[]) => new TextEncoder().encode(lines.join("\n"));
const bare = (lines: readonly string[], input: EngineInput) =>
  readEngineFile(bytes(lines), input, {}, zlibUnzip);
const sumOf = (lines: readonly string[], input: EngineInput) =>
  bare(lines, input).open.find(({ field }) => field === "amount");
/** Read with the sum column, which a file without a balance asks, told alone: no answer about the sign. */
const read = (lines: readonly string[], input: EngineInput, answers: EngineAnswers = {}) => {
  const asked = sumOf(lines, input)?.variants[0]?.answers.tables ?? {};
  const [table = "1", own] = Object.entries(asked)[0] ?? [];
  const told = { ...(own?.roles && { roles: own.roles }), ...answers.tables?.["1"] };
  const tables = Object.keys(told).length > 0 ? { [table]: told } : {};
  return readEngineFile(bytes(lines), input, { ...answers, tables }, zlibUnzip);
};
type Reading = ReturnType<typeof read>;

const amountsOf = (reading: Reading) =>
  reading.tables.flatMap((table) => table.operations.map(({ amount }) => amount));

// #2888: sizes without signs and words nobody reads. One variant turns every amount and every printed balance.
describe("ENG-03@engine FR 5: on a money account the variant that keeps the printed balances comes first", () => {
  type Words = readonly [out: string, into: string];
  const UK: Words = ["Оплата", "Поповнення"];
  const EN: Words = ["Payment", "Deposit"];
  const SIZES = [346, 665, 603, 124, 217, 88, 940, 55, 431, 72, 518, 39, 260];
  /** Whole amounts of an invented file, so plain integers are exact here. */
  const statement = ([out, into]: Words, count: number, start = 50000) => {
    let balance = start;
    const lines = SIZES.slice(0, count).map((size, i) => {
      const comes = i % 2 === 1;
      balance += comes ? size : -size;
      return `${13 + i}.05.2026;Shop ${i};${comes ? into : out};${size}.00;${balance}.00`;
    });
    return [
      `Opening balance: ${start}.00 UAH`,
      `Closing balance: ${balance}.00 UAH`,
      "Date;Description;Type;Amount;Balance",
      ...lines,
    ];
  };
  const account = (holds: "money" | "debt"): EngineInput => ({
    uploadedOn: "2026-07-01",
    account: { id: "a", currency: "UAH", holds },
  });
  const unknown: EngineInput = { uploadedOn: "2026-07-01", account: null };
  const asked = (lines: readonly string[], input: EngineInput) =>
    bare(lines, input).open.find((field) => field.field === "amount" || field.field === "direction")!;
  const orderOf = (lines: readonly string[], input: EngineInput) =>
    asked(lines, input).variants.map(
      (variant) => Object.values(variant.answers.tables!)[0]!.direction![0]!.value,
    );

  it.each([
    { name: "4 operations", words: UK, count: 4, field: "amount" },
    { name: "4 operations, English words", words: EN, count: 4, field: "amount" },
    { name: "13 operations", words: UK, count: 13, field: "direction" },
    { name: "13 operations, English words", words: EN, count: 13, field: "direction" },
  ])("$name: the balances of the first variant are as printed", ({ words, count, field }) => {
    const lines = statement(words, count);
    const open = asked(lines, account("money"));
    expect(open.field).toBe(field);
    expect(open.blocks).toBe(true);
    expect(orderOf(lines, account("money"))).toEqual(["reversed", "as-marked"]);
    const [first, second] = open.variants;
    const below = (variant: typeof first) =>
      variant!.reads!.map((one) => (one as { balance: string }).balance.startsWith("-"));
    expect(below(first)).not.toContain(true);
    expect(below(second)).not.toContain(false);
    // Still a question: nothing is chosen for the person.
    expect(amountsOf(bare(lines, account("money"))).every((amount) => amount === null)).toBe(true);
    const balance = bare(lines, account("money")).open.find((one) => one.field === "balance");
    if (balance) expect(below(balance.variants[0])).not.toContain(true);
    const taken = readEngineFile(bytes(lines), account("money"), first!.answers, zlibUnzip);
    expect(amountsOf(taken).slice(0, 3)).toEqual(["-346", "665", "-603"]);
  });

  const told = (lines: readonly string[], input: EngineInput, moneyOrDebt: "money" | "debt") => {
    const reading = readEngineFile(bytes(lines), input, { tables: { "3": { moneyOrDebt } } }, zlibUnzip);
    const open = reading.open.find((one) => one.field === "amount" || one.field === "direction")!;
    return open.variants.map((variant) => variant.answers.tables!["3"]!.direction?.[0]?.value);
  };

  it.each([4, 13])("%i operations: a card and an account of unknown kind keep their order", (count) => {
    const lines = statement(UK, count);
    for (const input of [account("debt"), unknown]) {
      expect(told(lines, input, "debt")).toEqual(["as-marked", "reversed"]);
      expect(told(lines, input, "money")).toEqual(["as-marked", "reversed"]);
    }
  });

  it("an account with money told to hold a debt keeps the order of the search", () => {
    expect(told(statement(UK, 4), account("money"), "debt")).toEqual(["as-marked", "reversed"]);
  });

  it("an overdraft printed with a minus reads as printed, with nothing to choose", () => {
    const lines = statement(UK, 4, 100);
    const reading = read(lines, account("money"));
    expect(amountsOf(reading)).toEqual(["-346", "665", "-603", "124"]);
    expect(reading.tables[0]!.operations.map(({ balance }) => balance)).toEqual([
      "-246",
      "419",
      "-184",
      "-60",
    ]);
  });

  it("a file without a balance keeps its order", () => {
    const lines = statement(UK, 4)
      .slice(2)
      .map((line) => line.slice(0, line.lastIndexOf(";")));
    const values = (input: EngineInput) =>
      sumOf(lines, input)?.variants.map((variant) => variant.answers.tables);
    expect(values(account("money"))).toEqual(values(unknown));
  });
});
