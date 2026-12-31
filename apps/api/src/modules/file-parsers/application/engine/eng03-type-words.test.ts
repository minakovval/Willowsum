// Words of a column of types (ENG-03@engine FR 5, edge case 13): each open word is a field with its own row, the word
// orders its two variants and signs nothing. Every file here is invented.
import { describe, expect, it } from "vitest";

import { zlibUnzip } from "../../adapters/excel/unzip.ts";
import { sideOfType } from "../../domain/engine/direction/type-words.ts";
import { sideOfWord } from "../../domain/engine/direction/words.ts";
import { readEngineFile } from "./read-engine-file.ts";
import type { EngineAnswers, EngineInput, EngineReading } from "./types.ts";

const input: EngineInput = {
  uploadedOn: "2026-07-01",
  account: { id: "acc-1", currency: "UAH", holds: "money" },
};
const file = (lines: readonly string[]) => new TextEncoder().encode(lines.join("\n"));
const read = (bytes: Uint8Array, answers: EngineAnswers = {}) =>
  readEngineFile(bytes, input, answers, zlibUnzip);

const AMOUNTS = ["240.00", "84.50", "1260.30", "320.00", "55.10", "17.00"];
const day = (at: number) => `${13 + at}.05.2026`;
/** The words of the rows in turn, in a column of types. */
const typed = (words: readonly string[], amounts: readonly string[] = AMOUNTS) =>
  file([
    "Date;Description;Type;Amount",
    ...amounts.map((amount, at) => `${day(at)};Shop ${at};${words[at % words.length]};${amount}`),
  ]);

const blocking = (reading: EngineReading) => reading.open.filter(({ blocks }) => blocks);
const amounts = (reading: EngineReading) =>
  reading.tables.flatMap((table) => table.operations.map(({ amount }) => amount));
const given = (before: EngineAnswers, more: EngineAnswers): EngineAnswers => {
  const tables = { ...before.tables };
  for (const [key, own] of Object.entries(more.tables ?? {})) tables[key] = { ...tables[key], ...own };
  return { ...before, ...more, tables };
};

/** Takes the first variant of the amount, the only question before those of the direction. */
function directionCard(bytes: Uint8Array) {
  let answers: EngineAnswers = {};
  let reading = read(bytes, answers);
  if (blocking(reading)[0]?.field === "amount") {
    answers = blocking(reading)[0]!.variants[0]!.answers;
    reading = read(bytes, answers);
  }
  return { reading, answers, fields: blocking(reading) };
}

/** Every field as its row and the word with its first side. */
const asked = (fields: ReturnType<typeof blocking>) =>
  fields.map(({ field, example, variants }) => {
    expect(field).toBe("direction");
    expect(variants).toHaveLength(2);
    const [first] = variants[0]!.answers.tables!["1"]!.direction!.slice(-1);
    return [example, first!.field === "type" ? first!.type : first!.field, "value" in first! && first!.value];
  });

/** Takes the given variant of the first question until none is left. */
function finish(bytes: Uint8Array, at: 0 | 1): EngineReading {
  let { reading, answers } = directionCard(bytes);
  for (let step = 0; blocking(reading).length > 0; step++) {
    expect(step).toBeLessThan(10);
    const variant = blocking(reading)[0]!.variants[at]!;
    answers = given(answers, variant.answers);
    reading = read(bytes, answers);
    expect(reading.rejected).toEqual([]);
  }
  return reading;
}

describe("a type column in plain words", () => {
  it.each([
    [
      ["Витрата", "Дохід"],
      ["out", "in"],
    ],
    [
      ["Payment", "Deposit"],
      ["out", "in"],
    ],
    [
      ["Sale", "Return"],
      ["out", "in"],
    ],
    [
      ["Оплата", "Поповнення"],
      ["out", "in"],
    ],
    [
      ["Achat", "Dépôt"],
      ["out", "in"],
    ],
    [
      ["Auszahlung", "Einzahlung"],
      ["out", "in"],
    ],
    [
      ["Wpłata", "Zakup"],
      ["in", "out"],
    ],
    [
      ["Refund", "Transfer"],
      ["in", "out"],
    ],
  ])("ENG-03@engine FR 5: %j is two fields, the known side first", (words, sides) => {
    const bytes = typed(words);
    const { reading, fields } = directionCard(bytes);
    expect(asked(fields)).toEqual(words.map((word, at) => [at + 1, word, sides[at]]));
    expect(amounts(reading)).toEqual(AMOUNTS.map(() => null));
    const done = finish(bytes, 0);
    expect(amounts(done).map((amount) => amount!.startsWith("-"))).toEqual(
      AMOUNTS.map((_, at) => sides[at % 2] === "out"),
    );
    expect(amounts(finish(bytes, 1))).not.toContain(null);
  });

  it("ENG-03@engine edge case 13: Sale, Return and Payment are three fields, each with its own row", () => {
    const bytes = typed(["Sale", "Return", "Payment"], AMOUNTS.slice(0, 3));
    expect(asked(directionCard(bytes).fields)).toEqual([
      [1, "Sale", "out"],
      [2, "Return", "in"],
      [3, "Payment", "out"],
    ]);
    expect(amounts(finish(bytes, 0))).toEqual(["-240", "84.5", "-1260.3"]);
  });

  it("ENG-03@engine FR 5: an unknown word beside known ones is asked and can be answered", () => {
    const bytes = typed(["Витрата", "Дохід", "Витрата", "Zorb", "Дохід", "Zorb"]);
    expect(asked(directionCard(bytes).fields)).toEqual([
      [1, "Витрата", "out"],
      [2, "Дохід", "in"],
      [4, "Zorb", "out"],
    ]);
    expect(amounts(finish(bytes, 0))).not.toContain(null);
    expect(amounts(finish(bytes, 1))).not.toContain(null);
  });

  it("ENG-03@engine FR 5: one known word of two is enough, the unknown one is a field too", () => {
    const { fields } = directionCard(typed(["Зняття", "Прихідний"]));
    expect(asked(fields).map(([, word]) => word)).toEqual(["Зняття", "Прихідний"]);
    expect(asked(fields)[0]![2]).toBe("out");
  });

  it("ENG-03@engine FR 5: a column of descriptions with a type word in it is no type column", () => {
    const bytes = typed(["Netflix", "Payment", "Coffee", "Netflix", "Rent", "Coffee"]);
    const { fields } = directionCard(bytes);
    expect(fields.filter(({ field }) => field === "direction")).toEqual([]);
  });

  it("ENG-03@engine FR 5: beside a minus the types are no fields of their own", () => {
    const bytes = typed(["Витрата", "Дохід"], ["-240.00", "84.50", "-1260.30", "320.00"]);
    const reading = read(bytes);
    expect(JSON.stringify(reading.open)).not.toContain('"field":"type"');
  });

  it("ENG-02@engine FR 6: rows named by a type word and a total keep their class", () => {
    const bytes = file([
      "Date;Description;Amount",
      "13.05.2026;Оплата;240.00",
      "14.05.2026;Повернення;84.50",
      "15.05.2026;Комісія;17.00",
      ";Разом;341.50",
    ]);
    const reading = directionCard(bytes).reading;
    expect(reading.tables[0]!.operations).toHaveLength(3);
  });

  it("ENG-03@engine FR 5: the words of types are no direction words anywhere else", () => {
    for (const word of ["витрата", "дохід", "deposit", "sale", "return", "payment", "transfer", "оплата"])
      expect(sideOfWord(word)).toBeNull();
    expect(sideOfType("Transfer")).toBeNull();
    expect(sideOfType("Zorb")).toBeNull();
  });
});

/** Balances that move by the amounts, `signs` saying which way each row goes. */
const balanced = (words: readonly string[], values: readonly number[], signs: readonly number[]) => {
  let balance = 50_000;
  return file([
    "Date;Description;Type;Amount;Balance",
    ...values.map((value, at) => {
      balance += signs[at % signs.length]! * value;
      return `${day(at)};Shop ${at};${words[at % words.length]};${value}.00;${balance}.00`;
    }),
  ]);
};

describe("a type column beside a balance", () => {
  it.each([
    ["type words", ["Sale", "Return"]],
    ["a refund column of unknown words", ["Zorb", "Zorb", "Refund"]],
  ])(
    "ENG-03@engine FR 5: without an evidential chain %s are asked with variants that can be taken",
    (_, words) => {
      const bytes = balanced(words, [10, 5, 20, 7, 3, 9], [-1, 1, -1]);
      const { fields } = directionCard(bytes);
      expect(fields.length).toBeGreaterThan(0);
      for (const field of fields) expect(field.variants.length).toBeGreaterThan(0);
      expect(amounts(finish(bytes, 0))).not.toContain(null);
      expect(amounts(finish(bytes, 1))).not.toContain(null);
    },
  );

  it("ENG-03@engine FR 5: where the chain proves the direction only the unchecked first row is asked", () => {
    const bytes = balanced(["Sale", "Return", "Fee"], [113, 57, 291, 43, 178, 69, 334, 91], [-1, 1, -1]);
    const { reading, fields } = directionCard(bytes);
    // No balance stands before the first row: its link checks nothing.
    expect(asked(fields)).toEqual([[1, "row", "out"]]);
    expect(amounts(reading)).toEqual([null, "57", "-291", "-43", "178", "-69", "-334", "91"]);
  });
});

describe("a type column never turns what the file proves or prints", () => {
  it("ENG-03@engine FR 5: a type the balances move both ways keeps every proven row", () => {
    const words = ["Transfer", "Payment"];
    const bytes = balanced(words, [113, 57, 291, 43, 178, 69, 334, 91], [1, -1, -1, -1, 1, -1, -1, -1]);
    const { reading } = directionCard(bytes);
    expect(amounts(reading)).toEqual([null, "-57", "-291", "-43", "178", "-69", "-334", "-91"]);
  });

  it("ENG-03@engine FR 5: a printed plus is not turned by a type", () => {
    const bytes = typed(["Transfer", "Transfer", "Payment"], ["+500.00", "84.50", "120.00", "+300.00"]);
    expect(JSON.stringify(directionCard(bytes).reading.open)).not.toContain('"field":"type"');
    const done = amounts(finish(bytes, 0));
    expect([done[0], done[3]]).toEqual(["500", "300"]);
  });
});
