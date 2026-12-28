import { describe, expect, it } from "vitest";
import { plain } from "../../auth/testing.tsx";
import { cardOf, mergedAnswers, type CardContext } from "./cardModel.ts";
import { fieldD, readingOf, readOf, variantsOf } from "./fixtures.testing.ts";

const context = (reading: ReturnType<typeof readingOf>): CardContext => ({
  locale: "uk",
  currency: "EUR",
  asked: reading.open.map(({ field, table }) => ({ field, table })),
  reopened: new Set(),
});
const labels = (reading: ReturnType<typeof readingOf>) =>
  cardOf(reading, context(reading))!.fields.map((f) => f.options.map((o) => o.label));

/** ENG-08@engine FR 2: what a card says, from invented readings. */
describe("ENG-08@engine: the words of a card", () => {
  it("ENG-08@engine FR2: two variants of a card never read the same — the part of the row that differs is added", () => {
    const read = (balance: string) => [{ ...readOf(1, "2024-04-03", "12.50"), balance }];
    const variants = [
      { answers: { tables: { "0": { roles: { balance: 3 } } } }, reads: read("100") },
      { answers: { tables: { "0": { roles: { balance: 4 } } } }, reads: read("90") },
    ];
    const [got] = labels(readingOf([{ field: "balance", variants }]));
    expect(new Set(got).size).toBe(2);
    expect(got![0]).toContain("100");
  });

  it("ENG-08@engine FR2: with nothing in the row to tell them apart the answer is worded, and in the last resort numbered", () => {
    const same = [readOf(1, "2024-04-03", "12.50")];
    const [worded] = labels(
      readingOf([
        {
          field: "money-or-debt",
          variants: [
            { answers: { tables: { "0": { moneyOrDebt: "money" } } }, reads: same },
            { answers: { tables: { "0": { moneyOrDebt: "debt" } } }, reads: same },
          ],
        },
      ]),
    );
    expect(new Set(worded).size).toBe(2);
    const [numbered] = labels(
      readingOf([{ field: "delimiter", variants: [{ answers: {} }, { answers: {} }] }]),
    );
    expect(numbered).toEqual(["Варіант 1", "Варіант 2"]);
  });

  it("ENG-08@engine FR2: no text names a role, a column letter or a field code, an unknown field included", () => {
    const reading = readingOf([{ field: "brand-new-field", variants: [] }]);
    const [field] = cardOf(reading, context(reading))!.fields;
    expect(field!.heading).toBe("Уточніть, як читати файл");
    expect(field!.options).toEqual([]);
    expect(field!.note?.to).toBe("rules");
    expect(JSON.stringify(field!.heading + field!.note!.text)).not.toContain("brand-new-field");
  });

  it("ENG-08@engine FR2: fields that share one list of rows are one question; different lists are a question each", () => {
    const shared = variantsOf(["dmy", "mdy"], ["as-marked", "reversed"]);
    const joint = readingOf([
      { field: "date-order", variants: shared },
      { field: "direction", variants: shared },
    ]);
    expect(cardOf(joint, context(joint))!.questions).toBe(1);
    const apart = readingOf([
      { field: "date-order", variants: [fieldD("dmy"), fieldD("mdy")] },
      { field: "direction", variants: variantsOf(["dmy"], ["as-marked", "reversed"]) },
    ]);
    const card = cardOf(apart, context(apart))!;
    expect(card.questions).toBe(2);
    const [spent, got] = card.fields[1]!.options.map((o) => plain(o.label));
    expect([spent, got]).toEqual(["витрата 12,50 €", "надходження 12,50 €"]);
  });

  it("IMP-05@engine AC6: while the number is unread the sum is not a second question of its own", () => {
    const number = [
      { answers: { tables: { "0": { number: "comma" } } }, reads: [] },
      { answers: { tables: { "0": { number: "dot" } } }, reads: [] },
    ];
    const reading = readingOf([
      { field: "number", variants: number, example: null },
      { field: "amount", variants: [], example: null },
    ]);
    const card = cardOf(reading, context(reading))!;
    expect(card.questions).toBe(1);
    expect(card.fields[0]!.note).toBeNull();
    expect(new Set(card.fields[0]!.options.map((o) => o.label)).size).toBe(2);
  });

  it("ENG-08@engine FR8: the answers of several filled fields are one request that keeps every direction", () => {
    expect(
      mergedAnswers([
        { tables: { "0": { dateOrder: "dmy", direction: [{ field: "table", value: "as-marked" }] } } },
        { tables: { "0": { number: "dot" } }, oldYear: 2001 },
      ]),
    ).toEqual({
      oldYear: 2001,
      tables: {
        "0": { dateOrder: "dmy", number: "dot", direction: [{ field: "table", value: "as-marked" }] },
      },
    });
  });
});
