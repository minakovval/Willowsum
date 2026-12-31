// ENG-03@engine FR 5: an answer for a word of a type never signs a row against its printed balance or plus. Every file
// here is invented.
import { describe, expect, it } from "vitest";
import { zlibUnzip } from "../src/modules/file-parsers/adapters/excel/unzip.ts";
import { readEngineFile } from "../src/modules/file-parsers/application/engine/read-engine-file.ts";
import type { EngineAnswers, EngineInput } from "../src/modules/file-parsers/application/engine/types.ts";

const input: EngineInput = {
  uploadedOn: "2026-07-01",
  account: { id: "acc-1", currency: "UAH", holds: "money" },
};
const VALUES = [240, 84, 1260, 320, 55, 17, 113, 57, 291, 43, 178, 69];
const file = (lines: readonly string[]) => new TextEncoder().encode(lines.join("\n"));
const day = (at: number) => `${String(at + 1).padStart(2, "0")}.05.2026`;

/** Takes the first variant of every question that has one: what a person in a hurry does. */
function finish(bytes: Uint8Array) {
  let answers: EngineAnswers = {};
  let reading = readEngineFile(bytes, input, answers, zlibUnzip);
  let asked = 0;
  for (; asked < 30; asked++) {
    const more = reading.open.find(({ blocks }) => blocks)?.variants[0]?.answers;
    if (!more) break;
    const tables = { ...answers.tables };
    for (const [key, own] of Object.entries(more.tables ?? {})) tables[key] = { ...tables[key], ...own };
    answers = { ...answers, ...more, tables };
    reading = readEngineFile(bytes, input, answers, zlibUnzip);
  }
  const operations = reading.tables.flatMap((table) => table.operations);
  return { asked, amounts: operations.map((o) => o.amount), texts: operations.map((o) => o.text) };
}

describe("sec2866: a type answer and what the file prints", () => {
  it.each([
    [
      ["Transfer", "Payment", "Transfer", "Deposit"],
      [1, -1, -1, 1],
    ],
    [
      ["Payment", "Fee", "Payment"],
      [-1, -1, 1],
    ],
    [
      ["Netflix", "Payment", "Payment"],
      [-1, -1, 1],
    ],
  ])("a type that goes both ways beside a proving balance signs no row against it: %j", (words, signs) => {
    let balance = 50_000;
    const rows = Array.from({ length: 20 }, (_, at) => {
      const value = VALUES[at % VALUES.length]!;
      balance += signs[at % signs.length]! * value;
      return `${day(at)};Shop ${at};${words[at % words.length]};${value}.00;${balance}.00`;
    });
    const { amounts } = finish(file(["Date;Description;Type;Amount;Balance", ...rows]));
    expect(amounts.slice(1)).toEqual(
      rows.slice(1).map((_, i) => String(signs[(i + 1) % signs.length]! * VALUES[(i + 1) % VALUES.length]!)),
    );
  });

  it("a printed plus is not turned by the answer for its type", () => {
    const rows = VALUES.map(
      (value, at) =>
        `${day(at)};Shop ${at};${at % 2 ? "Payment" : "Transfer"};${at % 4 ? "" : "+"}${value}.00`,
    );
    const { amounts } = finish(file(["Date;Description;Type;Amount", ...rows]));
    expect(amounts).toEqual(VALUES.map((value, at) => (at % 4 ? `-${value}` : String(value))));
  });

  it("a column with two typed rows of many is no type column: the rows are not asked one by one", () => {
    const rows = Array.from(
      { length: 28 },
      (_, at) => `${day(at)};Shop ${at};${at === 5 ? "Fee" : at === 9 ? "Deposit" : ""};${100 + at}.00`,
    );
    expect(finish(file(["Date;Description;Type;Amount", ...rows])).asked).toBeLessThan(4);
  });

  /** Whether the column of the given header is read as the one of the directions. */
  const isType = (lines: readonly string[], header: string) => {
    const reading = readEngineFile(file(lines), input, {}, zlibUnzip);
    const table = readEngineFile(
      file(lines),
      input,
      reading.open.find(({ blocks, variants }) => blocks && variants[0])?.variants[0]?.answers ?? {},
      zlibUnzip,
    ).tables[0]!;
    return table.columns.find((column) => column.header === header)!.role === "direction";
  };
  const typed = (words: readonly string[], minusAt = -1) => [
    "Date;Description;Type;Amount",
    ...Array.from(
      { length: 28 },
      (_, at) =>
        `${day(at)};Shop ${at};${words[at % words.length]};${at === minusAt ? "-" : ""}${100 + at}.00`,
    ),
  ];

  it("only words of types in at least half of the rows, beside no minus, make a column of types", () => {
    expect(isType(typed(["Sale", "Return"]), "Type")).toBe(true);
    expect(isType(typed(["Netflix", "Coffee", "Rent", "Payment"]), "Type")).toBe(false);
    expect(isType(typed(["Sale", "Return"], 3), "Type")).toBe(false);
  });

  it("beside two columns of direction words that are not told apart no third one is chosen", () => {
    const lines = Array.from({ length: 28 }, (_, at) => {
      const [one, two, type] = at % 2 ? ["příjem", "bevétel", "Return"] : ["výdaj", "kiadás", "Sale"];
      return `${day(at)};Shop ${at};${one};${two};${type};${100 + at}.00`;
    });
    expect(isType(["Date;Description;One;Two;Type;Amount", ...lines], "Type")).toBe(false);
  });

  it.each([
    ["the only words of the file", ["Payment", "Rent", "Payment", "Fee"]],
    ["words of types alone", ["Оплата", "Комісія"]],
  ])("the description of an operation is not lost to the column of types: %s", (_, words) => {
    const rows = VALUES.map((value, at) => `${day(at)};${words[at % words.length]};${value}.00`);
    const { texts } = finish(file(["Date;Description;Amount", ...rows]));
    expect(texts).toEqual(VALUES.map((_value, at) => words[at % words.length]));
  });
});
