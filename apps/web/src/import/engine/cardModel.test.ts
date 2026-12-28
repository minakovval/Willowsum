import { describe, expect, it } from "vitest";
import { plain } from "../../auth/testing.tsx";
import { cardOf, mergedAnswers, type CardContext } from "./cardModel.ts";
import type { OpenField } from "./readingApi.ts";
import { fieldD, memoryOf, readingOf, readOf, variantsOf } from "./test/fixtures.ts";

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

  it.each([
    ["money-or-debt", { moneyOrDebt: "money" }, { moneyOrDebt: "debt" }, ["це гроші на рахунку", "це борг"]],
    [
      "state",
      { states: [{ value: "X", meaning: "passed" }] },
      { states: [{ value: "X", meaning: "void" }] },
      ["операція пройшла", "скасована"],
    ],
  ] as const)(
    "ENG-08@engine FR2: after the date order is answered, the options of %s say its own answers",
    (field, one, other, words) => {
      const variants = [one, other].map((own) => ({
        answers: { tables: { "0": { dateOrder: "dmy" as const, ...own } } },
      })) as OpenField["variants"];
      const [got] = labels(readingOf([{ field, variants }]));
      expect(got).toEqual(words);
    },
  );

  it("ENG-08@engine FR2: a field no row shows does not ask the rows' question twice", () => {
    const shared = variantsOf(["dmy", "mdy"], ["as-marked", "reversed"]);
    const state = (["passed", "pending"] as const).map((meaning) => ({
      answers: { tables: { "0": { states: [{ value: "X", meaning }] } } },
    }));
    const reading = readingOf([
      { field: "date-order", variants: shared },
      { field: "state", variants: state },
      { field: "amount", variants: shared },
    ]);
    const card = cardOf(reading, context(reading))!;
    expect(card.fields.map((f) => [f.key, f.options.length])).toEqual([
      ["row", 4],
      ["0:state", 2],
    ]);
    expect(card.questions).toBe(2);
  });

  it.each([
    ["1.25", "JPY", "1,25 ¥"],
    ["100", "JPY", "100 ¥"],
    ["12.5", "EUR", "12,50 €"],
    ["…9012.50", "EUR", "…9012.50"],
    ["…1111", "EUR", "…1111"],
  ])("ENG-08@engine FR2: the sum %s in %s is said as «%s», and nothing throws", (sum, currency, said) => {
    const variants = (["dmy", "mdy"] as const).map((order) => ({
      answers: { tables: { "0": { dateOrder: order } } },
      reads: [{ ...readOf(1, order === "dmy" ? "2024-04-03" : "2024-03-04", sum), currency, balance: sum }],
    }));
    const reading = readingOf([
      { field: "date-order", variants },
      { field: "direction", variants },
    ]);
    expect(plain(cardOf(reading, context(reading))!.fields[0]!.options[0]!.label)).toContain(said);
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

  const dates = [{ field: "date-order", variants: [fieldD("dmy"), fieldD("mdy")] }];
  const fieldOf = (reading: ReturnType<typeof readingOf>) => cardOf(reading, context(reading))!.fields[0]!;

  it.each(["as-previous", "format-changed", "conflict"] as const)(
    "ENG-08@engine FR8: a remembered field marked %s stays open and carries the sentence of the variant with those answers",
    (mark) => {
      // The same answers with the keys in another order.
      const answers = { tables: { "0": { dateOrder: "mdy" as const } } };
      const reading = readingOf(dates, memoryOf({ field: "date-order", mark, answers }));
      const field = fieldOf(reading);
      expect(field.remembered).toMatchObject({ mark, answers });
      expect(field.remembered!.lines).toEqual(field.options[1]!.lines);
      expect(field.options).toHaveLength(2);
    },
  );

  it("ENG-08@engine FR8: remembered answers no variant has are said in words; unknown ones are named as the previous file's", () => {
    const words = (answers: Parameters<typeof memoryOf>[0]["answers"]) =>
      fieldOf(
        readingOf(dates, memoryOf({ field: "date-order", mark: "as-previous", answers })),
      ).remembered!.lines.map((line) => line.map((s) => s.text).join(""));
    expect(words({ tables: { "0": { number: "dot" } } })).toEqual(["крапка відокремлює копійки"]);
    expect(words({ tables: { "0": { year: 2024 } } })).toEqual(["відповідь із попереднього файлу"]);
  });

  it("ENG-08@engine FR8: a row two fields share is filled only when both are remembered, and one conflict marks it", () => {
    const shared = variantsOf(["dmy", "mdy"], ["as-marked", "reversed"]);
    const fields = [
      { field: "date-order", variants: shared },
      { field: "direction", variants: shared },
    ];
    const answers = shared[2]!.answers;
    const date = { field: "date-order", mark: "as-previous" as const, answers };
    const sign = { field: "direction", mark: "format-changed" as const, answers };
    const row = (...known: Parameters<typeof memoryOf>) => fieldOf(readingOf(fields, memoryOf(...known)));
    expect(row(date).remembered).toBeNull();
    expect(row(date, sign).remembered).toMatchObject({ mark: "format-changed", answers });
    expect(row(date, sign).remembered!.lines).toEqual(row().options[2]!.lines);
    expect(row({ ...date, mark: "conflict" }).remembered).toMatchObject({ mark: "conflict" });
  });

  it("ENG-08@engine FR8: after a partial answer the remembered one still finds its variant", () => {
    const variants = (["money", "debt"] as const).map((moneyOrDebt) => ({
      answers: { tables: { "0": { dateOrder: "dmy" as const, moneyOrDebt } } },
    }));
    const answers = { tables: { "0": { moneyOrDebt: "debt" as const } } };
    const memory = memoryOf({ field: "money-or-debt", mark: "as-previous", answers });
    const field = fieldOf(readingOf([{ field: "money-or-debt", variants }], memory));
    expect(field.remembered!.lines).toEqual(field.options[1]!.lines);
  });

  it("ENG-08@engine FR8: a remembered row no variant has is said with the answers of all its fields", () => {
    const shared = variantsOf(["dmy", "mdy"], ["as-marked", "reversed"]);
    const known = (field: string, table: object) => ({
      field,
      mark: "as-previous" as const,
      answers: { tables: { "0": table } },
    });
    const reading = readingOf(
      [
        { field: "date-order", variants: shared },
        { field: "number", variants: shared },
      ],
      memoryOf(known("date-order", { dateOrder: "dmy" }), known("number", { number: "dot" })),
    );
    expect(fieldOf(reading).remembered!.lines.map((line) => line.map((s) => s.text).join(""))).toEqual([
      "спочатку день, потім місяць, крапка відокремлює копійки",
    ]);
  });

  it("ENG-08@engine FR2: the note of a field without variants names the button it shows, «Виправити правила»", () => {
    const reading = readingOf([{ field: "fee", variants: [] }]);
    expect(fieldOf(reading).note).toEqual({
      to: "rules",
      text: "Готових варіантів тут немає. Натисніть «Виправити правила» й уточніть це там.",
    });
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
