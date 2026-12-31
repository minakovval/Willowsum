// What the card asks about the direction can always be answered (ENG-03@engine FR 5). Words and signs only order the
// variants: they sign nothing. Every file here is invented.
import { describe, expect, it } from "vitest";

import { zlibUnzip } from "../../adapters/excel/unzip.ts";
import { readEngineFile } from "./read-engine-file.ts";
import type { EngineAnswers, EngineInput, EngineOpenField, EngineReading } from "./types.ts";

const input: EngineInput = {
  uploadedOn: "2026-07-01",
  account: { id: "acc-1", currency: "UAH", holds: "money" },
};
const file = (lines: readonly string[]) => new TextEncoder().encode(lines.join("\n"));
const read = (bytes: Uint8Array, answers: EngineAnswers = {}): EngineReading =>
  readEngineFile(bytes, input, answers, zlibUnzip);

const AMOUNTS = ["240.00", "84.50", "1260.30", "320.00", "55.10", "17.00"];
const day = (at: number) => `${13 + at}.05.2026`;
/** The words of the rows in turn, in a column of types. */
const typed = (words: readonly string[], header = "Date;Description;Type;Amount") =>
  file([
    header,
    ...AMOUNTS.map((amount, at) => `${day(at)};Shop ${at};${words[at % words.length]};${amount}`),
  ]);

const blocking = (reading: EngineReading) => reading.open.filter(({ blocks }) => blocks);
const amounts = (reading: EngineReading) =>
  reading.tables.flatMap((table) => table.operations.map(({ amount }) => amount));
const question = (field: EngineOpenField) =>
  JSON.stringify([field.field, field.example, field.variants.map((v) => v.answers)]);
const given = (before: EngineAnswers, more: EngineAnswers): EngineAnswers => {
  const tables = { ...before.tables };
  for (const [key, own] of Object.entries(more.tables ?? {})) tables[key] = { ...tables[key], ...own };
  return { ...before, ...more, tables };
};

/** Takes every variant of the first question, and of each question after it; returns every finished reading. */
function everyWay(
  bytes: Uint8Array,
  answers: EngineAnswers = {},
  asked: readonly string[] = [],
): EngineReading[] {
  const reading = read(bytes, answers);
  expect(reading.rejected).toEqual([]);
  const [next] = blocking(reading);
  if (!next) return [reading];
  expect(next.variants.length).toBeGreaterThan(0);
  expect(asked).not.toContain(question(next));
  return next.variants.flatMap((variant) =>
    everyWay(bytes, given(answers, variant.answers), [...asked, question(next)]),
  );
}

describe("a direction question takes every variant it offers", () => {
  const card = "4111111111111111";
  it.each([
    ["Payment and Refund", typed(["Payment", "Refund"])],
    ["Purchase and Refund", typed(["Refund", "Purchase"])],
    ["Оплата і Повернення", typed(["Оплата", "Повернення"], "Дата;Опис;Тип операції;Сума")],
    ["three words", typed(["Purchase", "Refund", "Payment"])],
    ["a word that holds a card number", typed([`Payment ${card}`, "Refund"])],
    ["a row without a word", typed(["Payment", "Refund", ""])],
    ["a neutral word", typed(["Payment", "Refund", "Neutral"])],
    [
      "comma amounts, type last",
      file([
        "Date;Amount;Description;Type",
        ...AMOUNTS.map(
          (amount, at) =>
            `${day(at)};${amount.replace(".", ",")};Shop ${at};${at % 2 ? "Refund" : "Payment"}`,
        ),
      ]),
    ],
  ])("ENG-03@engine FR 5: %s, each answer is accepted and moves the card on", (_, bytes) => {
    const finished = everyWay(bytes);
    for (const reading of finished) {
      expect(amounts(reading)).toHaveLength(AMOUNTS.length);
      expect(amounts(reading)).not.toContain(null);
    }
    // Both sides of the first row can be had.
    expect(new Set(finished.map((reading) => amounts(reading)[0]!.startsWith("-")))).toEqual(
      new Set([true, false]),
    );
  });

  it("ENG-03@engine FR 5: each open word of the type column is a field with its own row", () => {
    const bytes = typed(["Purchase", "Refund", "Payment"]);
    let reading = read(bytes);
    while (blocking(reading)[0]?.field === "amount")
      reading = read(bytes, blocking(reading)[0]!.variants[0]!.answers);
    const fields = blocking(reading);
    expect(fields.map(({ field, example }) => [field, example])).toEqual([
      ["direction", 1],
      ["direction", 2],
      ["direction", 3],
    ]);
    expect(fields.map(({ variants }) => variants.map((v) => v.answers.tables!["1"]!.direction))).toEqual(
      [
        ["Purchase", "out", "in"],
        ["Refund", "out", "in"],
        ["Payment", "out", "in"],
      ].map(([type, first, second]) => [
        [{ field: "type", type, value: first }],
        [{ field: "type", type, value: second }],
      ]),
    );
    // The words sign nothing.
    expect(amounts(reading)).toEqual(AMOUNTS.map(() => null));
  });

  it("ENG-03@engine FR 5: a type word that holds a card number never leaves in an answer", () => {
    const bytes = typed([`Payment ${card}`, "Refund"]);
    let reading = read(bytes);
    while (blocking(reading)[0]?.field === "amount")
      reading = read(bytes, blocking(reading)[0]!.variants[0]!.answers);
    expect(blocking(reading)).toHaveLength(2);
    expect(JSON.stringify(reading.open)).not.toContain(card);
  });
});

/** The two variants of the one question of the card: each settles the amount column and the direction. */
function directionCard(bytes: Uint8Array) {
  const reading = read(bytes);
  expect(blocking(reading)).toHaveLength(1);
  // Nothing is signed before the person answers.
  expect(amounts(reading).every((amount) => amount === null)).toBe(true);
  const [first, second] = blocking(reading)[0]!.variants;
  const taken = (variant: typeof first) => amounts(read(bytes, variant!.answers));
  return { first: taken(first), second: taken(second) };
}

describe("signs and header words order the two variants", () => {
  it.each(["Дата;Опис;Сума", "Date;Description;Amount"])(
    "ENG-03@engine FR 5: only income has a sign (%s), the unsigned rows are expenses first",
    (header) => {
      const bytes = file([
        header,
        ...AMOUNTS.map((amount, at) => `${day(at)};Shop ${at};${at % 3 === 0 ? "+" : ""}${amount}`),
      ]);
      const { first, second } = directionCard(bytes);
      expect(first).toEqual(["240", "-84.5", "-1260.3", "320", "-55.1", "-17"]);
      expect(second).toEqual(["-240", "84.5", "1260.3", "-320", "55.1", "17"]);
    },
  );

  it.each(["Сума витрати", "Витрати", "Expense amount"])(
    "ENG-03@engine FR 5: the header «%s» puts the expense first",
    (header) => {
      const bytes = file([
        `Date;Description;${header}`,
        ...AMOUNTS.map((amount, at) => `${day(at)};Shop ${at};${amount}`),
      ]);
      const { first, second } = directionCard(bytes);
      expect(first!.every((amount) => amount!.startsWith("-"))).toBe(true);
      expect(second!.some((amount) => amount!.startsWith("-"))).toBe(false);
    },
  );

  it("ENG-03@engine FR 5: a header that names no expense keeps the income first", () => {
    const bytes = file(["Date;Description;Amount", ...AMOUNTS.map((a, at) => `${day(at)};Shop ${at};${a}`)]);
    expect(directionCard(bytes).first!.some((amount) => amount!.startsWith("-"))).toBe(false);
  });
});
