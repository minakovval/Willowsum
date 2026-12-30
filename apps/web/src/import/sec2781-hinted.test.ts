import { describe, expect, it } from "vitest";
import { cardOf } from "./engine/cardModel.ts";
import type { Answers, Reading } from "./engine/readingApi.ts";
import { fieldA, fieldD, memoryOf, readingOf } from "./engine/test/fixtures.ts";

/** Synthetic readings: which remembered answers that stand on hints the card may say and send (ENG-09@engine FR 3). */
const own = (answer: object, table = "0"): Answers => ({ tables: { [table]: answer } }) as Answers;
const SIGN = { direction: [{ field: "table", value: "as-marked" }] };
const DATE = { field: "date-order", variants: [fieldD("dmy"), fieldD("mdy")] };
const AMOUNT = { field: "amount", variants: [fieldA("2", "20"), fieldA("3", "18.4")] };
const held = (field: string, answers: Answers, more: object = {}) => ({
  field,
  mark: "as-previous",
  answers,
  ...more,
});
const dated = held("date-order", fieldD("mdy").answers);
const hint = (answers: Answers = own(SIGN), more: object = {}) =>
  held("direction", answers, { afterHints: true, ...more });
const said = (reading: Reading) =>
  cardOf(reading, {
    locale: "uk",
    currency: "EUR",
    asked: reading.open.map(({ field, table }) => ({ field, table })),
    reopened: new Set(),
  })!.hinted.map((h) => h.answers);

describe("ENG-09@engine FR 3: a hinted answer is offered only when the card says all of it", () => {
  it("ENG-09@engine FR 3: the control — a sign on a filled date is offered", () => {
    expect(said(readingOf([DATE], memoryOf(dated, hint())))).toEqual([own(SIGN)]);
  });

  it("ENG-09@engine FR 3: none while the table has a blocking field the card does not ask yet", () => {
    const number = {
      field: "number",
      variants: [
        { ...fieldD("dmy"), answers: own({ number: "comma" }) },
        { ...fieldD("mdy"), answers: own({ number: "dot" }) },
      ],
    };
    const reading = readingOf(
      [number, { field: "amount", variants: [] }],
      memoryOf(held("number", own({ number: "comma" })), hint()),
    );
    expect(said(reading)).toEqual([]);
  });

  it.each(["conflict", "format-changed", "differs-this-time"])(
    "ENG-09@engine FR 3, FR 4: none with the mark %s",
    (mark) => {
      expect(said(readingOf([DATE], memoryOf(dated, hint(own(SIGN), { mark }))))).toEqual([]);
    },
  );

  it("ENG-09@engine FR 3: none for a field that is open: its own question says it", () => {
    expect(
      said(readingOf([DATE, AMOUNT], memoryOf(dated, held("amount", own(SIGN), { afterHints: true })))),
    ).toEqual([]);
  });

  it.each([
    ["a state", { states: [{ value: "Completed", meaning: "passed" }] }],
    ["a record", { recordClasses: [{ record: 2, value: "total" }] }],
  ])("ENG-09@engine FR 3: none for %s: the words do not name which one", (_what, answer) => {
    expect(said(readingOf([DATE], memoryOf(dated, hint(own(answer)))))).toEqual([]);
  });

  it.each([
    ["a column and no balance", { amount: 2, balance: null }],
    ["both columns", { amount: 1, balance: 2 }],
    ["money out and in apart", { amount: { out: 1, in: 2 } }],
  ])("ENG-09@engine FR 3: offered for %s: the card says every column", (_what, roles) => {
    const amount = held("amount", own({ roles }), { afterHints: true });
    expect(said(readingOf([DATE], memoryOf(dated, amount, hint())))).toEqual([own({ roles }), own(SIGN)]);
  });

  it.each([
    ["a role with no words", { amount: 2, note: 1 }],
    ["half of a pair", { amount: { out: 1 } }],
    ["a pair with a third column", { amount: { out: 1, in: 2, fee: 0 } }],
  ])("ENG-09@engine FR 3: none for %s: not all of it is said", (_what, roles) => {
    const amount = held("amount", own({ roles }), { afterHints: true });
    expect(said(readingOf([DATE], memoryOf(dated, amount, hint())))).toEqual([]);
  });

  it("ENG-09@engine FR 3: none when another hint of the table cannot be said: the sign stands on its column", () => {
    const amount = held("amount", own({ roles: { amount: 2, note: 1 } }), { afterHints: true });
    expect(said(readingOf([DATE], memoryOf(dated, amount, hint())))).toEqual([]);
  });
});
