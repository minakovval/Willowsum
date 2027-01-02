import { describe, expect, it } from "vitest";
import { plain } from "../../auth/testing.tsx";
import { cardOf, mergedAnswers, type CardContext } from "./cardModel.ts";
import type { Answers, OpenField } from "./readingApi.ts";
import { fieldA, fieldD, memoryOf, readingOf, readOf, variantsOf } from "./test/fixtures.ts";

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

  it("ENG-08@engine FR2: whether the fee is in the sum is said in words, with the direction open or settled", () => {
    // As the engine gives them: the printed sum is the same, only what is written differs (−10 or −11).
    const variant = (feeIncluded: boolean, value: "as-marked" | "reversed", amount: string) => ({
      answers: { tables: { "0": { feeIncluded, direction: [{ field: "table" as const, value }] } } },
      reads: [{ ...readOf(1, "2024-04-13", "10", amount), fee: "1" }],
    });
    const whole = [
      variant(true, "as-marked", "-10"),
      variant(true, "reversed", "10"),
      variant(false, "as-marked", "-11"),
      variant(false, "reversed", "9"),
    ];
    const [rows] = labels(readingOf(["amount", "fee"].map((field) => ({ field, variants: whole }))));
    expect(rows!.map((one) => /комісія (вже в сумі|понад суму)/.exec(one)?.[0])).toEqual([
      "комісія вже в сумі",
      "комісія вже в сумі",
      "комісія понад суму",
      "комісія понад суму",
    ]);
    expect(rows!.join()).not.toContain("Варіант");
    const [own] = labels(readingOf([{ field: "fee", variants: [whole[0]!, whole[2]!] }]));
    expect(own!.map((one) => one.split(" (")[1])).toEqual(["комісія вже в сумі)", "комісія понад суму)"]);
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
      ["транзакція пройшла", "скасована"],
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

  it("ENG-08@engine FR2: the side of one row is asked in words, whatever was answered before it", () => {
    const before = [
      { field: "table", value: "as-marked" },
      { field: "row", row: 3, value: "out" },
    ] as const;
    const variants = (["out", "in"] as const).map((value) => ({
      answers: { tables: { "0": { direction: [...before, { field: "row", row: 4, value }] } } },
    })) as OpenField["variants"];
    const [got] = labels(readingOf([{ field: "direction", variants }]));
    expect(got).toEqual(["витрата", "надходження"]);
  });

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

  /** Two state words of one table: the server asks a field for each, and both are `state`. */
  const twoStates = () =>
    readingOf(
      ["X", "Y"].map((value, at) => ({
        field: "state",
        example: at + 1,
        variants: (["passed", "void"] as const).map((meaning) => ({
          answers: { tables: { "0": { states: [{ value, meaning }] } } },
        })),
      })),
    );

  it("ENG-08@engine FR8: the answers of two state words, or two records, of one table are all sent", () => {
    const [x, y] = twoStates().open.map((f) => f.variants[0]!.answers);
    expect(mergedAnswers([x!, y!]).tables!["0"]!.states).toEqual([
      { value: "X", meaning: "passed" },
      { value: "Y", meaning: "passed" },
    ]);
    const record = (n: number) => ({
      tables: { "0": { recordClasses: [{ record: n, value: "total" as const }] } },
    });
    expect(mergedAnswers([record(1), record(2)]).tables!["0"]!.recordClasses).toHaveLength(2);
    const owners = (key: string) => ({ accounts: { owners: { [key]: "a1" } } });
    expect(mergedAnswers([owners("x"), owners("y")]).accounts!.owners).toEqual({ x: "a1", y: "a1" });
  });

  it("ENG-08@engine FR2: whose the rows are and how many accounts there are is said in words — leaving rows out is never «Варіант 1»", () => {
    const of = (field: string, ...answers: Answers[]) => ({
      field,
      table: null,
      variants: answers.map((one) => ({ answers: one })),
    });
    const reading = readingOf([
      of("accounts-split", { accounts: { split: "one" } }, { accounts: { split: "several" } }),
      of("owner", { accounts: { owners: { "0": "skip" } } }, { accounts: { owners: { "0": "a1" } } }),
    ]);
    expect(labels(reading)).toEqual([
      ["один рахунок", "кілька рахунків"],
      ["не імпортувати ці транзакції", "рахунок, вибраний для цього файлу"],
    ]);
  });

  it("ENG-08@engine FR2: two fields of one name are told apart, each by its own row", () => {
    const reading = twoStates();
    const card = cardOf(reading, context(reading))!;
    expect(new Set(card.fields.map((f) => f.key)).size).toBe(2);
    expect(card.fields.map((f) => f.row)).toEqual([2, 3]);
  });

  it("ENG-08@engine FR8: a remembered state word fills the field of that word only", () => {
    const answers = { tables: { "0": { states: [{ value: "Y", meaning: "void" as const }] } } };
    const reading = {
      ...twoStates(),
      ...memoryOf({ field: "state", mark: "as-previous", answers }),
    };
    const card = cardOf(reading, context(reading))!;
    expect(card.fields.map((f) => f.remembered?.answers ?? null)).toEqual([null, answers]);
  });

  it("ENG-08@engine FR2: no text names a role, a column letter or a field code, an unknown field included", () => {
    const reading = readingOf([{ field: "brand-new-field", variants: [] }]);
    const [field] = cardOf(reading, context(reading))!.fields;
    expect(field!.heading).toBe("Уточніть, як читати файл");
    expect(field!.options).toEqual([]);
    expect(field!.note?.to).toBe("rules");
    expect(JSON.stringify(field!.heading + field!.note!.text)).not.toContain("brand-new-field");
  });

  it("ENG-09@engine FR 3: a remembered balance column is headed as a question about the balance", () => {
    const answers = { tables: { "0": { roles: { balance: 3 } } } };
    const reading = readingOf(
      [{ field: "amount", variants: [fieldA("2", "20"), fieldA("3", "18.4")] }],
      memoryOf({ field: "balance", mark: "as-previous", answers, afterHints: true }),
    );
    expect(cardOf(reading, context(reading))!.hinted.map((h) => h.heading)).toEqual([
      "Де залишок після транзакції?",
    ]);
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

  it("ENG-08@engine FR8: an as-previous offer with no answers fills nothing", () => {
    const memory = memoryOf({ field: "date-order", mark: "as-previous", answers: {} });
    expect(fieldOf(readingOf(dates, memory)).remembered).toBeNull();
  });

  it("ENG-08@engine FR8: a field of the whole file is filled from the memory kept under the first table", () => {
    const variants = ["utf-8", "windows-1251"].map((encoding) => ({ answers: { encoding } }));
    const answers = { encoding: "windows-1251" };
    const memory = memoryOf({ field: "encoding", mark: "as-previous", answers });
    const field = fieldOf(readingOf([{ field: "encoding", table: null, variants }], memory));
    expect(field.remembered).toMatchObject({ mark: "as-previous", answers });
  });

  it("ENG-08@engine FR8: a field of a table never takes the memory of another table", () => {
    const answers = { tables: { "0": { dateOrder: "mdy" as const } } };
    const memory = memoryOf({ field: "date-order", mark: "as-previous", answers });
    const other = { remembered: memory.remembered!.map((r) => ({ ...r, table: 5 })) };
    expect(fieldOf(readingOf(dates, other)).remembered).toBeNull();
  });

  it("ENG-08@engine FR8: remembered answers no variant has are said in words; unknown ones are named as the previous file's", () => {
    const words = (answers: Parameters<typeof memoryOf>[0]["answers"]) =>
      fieldOf(
        readingOf(dates, memoryOf({ field: "date-order", mark: "as-previous", answers })),
      ).remembered!.lines.map((line) => line.map((s) => s.text).join(""));
    expect(words({ tables: { "0": { number: "dot" } } })).toEqual(["крапка відокремлює копійки"]);
    expect(words({ tables: { "0": { year: 2024 } } })).toEqual(["відповідь із попереднього файлу"]);
  });

  it("ENG-08@engine FR8: a remembered sign by a word of the type column says the word and its direction", () => {
    const line = (value: "out" | "in") =>
      fieldOf(
        readingOf(
          dates,
          memoryOf({
            field: "date-order",
            mark: "as-previous",
            answers: { tables: { "0": { direction: [{ field: "type", type: "Продаж", value }] } } },
          }),
        ),
      ).remembered!.lines[0]!;
    const text = (value: "out" | "in") =>
      line(value)
        .map((s) => s.text)
        .join("");
    expect(text("out")).toBe("«Продаж» — витрата");
    expect(text("in")).toBe("«Продаж» — надходження");
    expect(line("out")).toContainEqual({ text: "Продаж", bdi: true });
  });

  it("ENG-03@engine FR 5: a type word named by its row is said without the row's number", () => {
    const [line] = fieldOf(
      readingOf(
        dates,
        memoryOf({
          field: "date-order",
          mark: "as-previous",
          answers: { tables: { "0": { direction: [{ field: "type", type: "#3", value: "out" }] } } },
        }),
      ),
    ).remembered!.lines;
    expect(line!.map((s) => s.text).join("")).toBe("Тип у рядку-прикладі — витрата");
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
    expect(row(date, { ...sign, mark: "as-previous" }).remembered).toMatchObject({
      mark: "as-previous",
      answers,
    });
    expect(row(date, { ...sign, mark: "as-previous" }).remembered!.lines).toEqual(row().options[2]!.lines);
    // One field of a changed column leaves the whole row unfilled; a conflict is said before it.
    expect(row(date, { ...sign, answers: {} }).remembered).toMatchObject({ mark: "format-changed" });
    expect(row({ ...date, mark: "conflict" }, sign).remembered).toMatchObject({ mark: "conflict" });
    expect(row(sign).remembered).toMatchObject({ mark: "format-changed" });
    expect(row(date, { ...sign, mark: "from-a-newer-server" }).remembered).toBeNull();
    expect(row({ ...date, mark: "from-a-newer-server" }, sign).remembered).toMatchObject({
      mark: "format-changed",
    });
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

  it("ENG-09@engine FR9: «differs this time» names no value and fills no row, the sole variant and the joint row included", () => {
    const differs = { field: "date-order", mark: "differs-this-time", answers: {} };
    const sole = fieldOf(readingOf([{ field: "date-order", variants: [fieldD("dmy")] }], memoryOf(differs)));
    expect(sole.remembered).toMatchObject({ mark: "differs-this-time", lines: [] });
    const shared = variantsOf(["dmy", "mdy"], ["as-marked", "reversed"]);
    const fields = [
      { field: "date-order", variants: shared },
      { field: "direction", variants: shared },
    ];
    const sign = { field: "direction", mark: "as-previous", answers: shared[2]!.answers };
    const row = (...known: Parameters<typeof memoryOf>) => fieldOf(readingOf(fields, memoryOf(...known)));
    expect(row(differs, sign).remembered).toMatchObject({ mark: "differs-this-time" });
    // Said after a conflict and after a changed column.
    for (const mark of ["conflict", "format-changed"])
      expect(row(differs, { ...sign, mark }).remembered).toMatchObject({ mark });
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

  it("ENG-08@engine FR2: a date read without its sum is not offered as a whole row — it is a question of its own", () => {
    const date = (order: "dmy" | "mdy") => {
      const v = fieldD(order);
      return { ...v, reads: v.reads!.map((r) => ({ ...r!, amount: null, magnitude: null })) };
    };
    const number = (["comma", "dot"] as const).map((n) => ({
      answers: { tables: { "0": { number: n } } },
      reads: [],
    }));
    const reading = readingOf([
      { field: "date-order", variants: [date("dmy"), date("mdy")] },
      { field: "number", variants: number },
    ]);
    const card = cardOf(reading, context(reading))!;
    expect(card.joint).toBe(false);
    expect(card.fields.map((f) => f.heading)).toEqual(["Коли була транзакція?", "Яка це сума?"]);
    expect(card.fields[0]!.options.map((o) => o.label)).toEqual(["3 квіт. 2024 р.", "4 бер. 2024 р."]);
  });

  it("ENG-08@engine FR2: the only variant of a field says what was read, not just its number", () => {
    const reading = readingOf([{ field: "amount", variants: [fieldA("2", "10.00")] }]);
    const got = labels(reading)[0]![0];
    expect(plain(got!)).toContain("витрата 10,00 €");
    expect(got).not.toContain("Варіант");
  });

  /** Two date columns and two orders of the date: the row's date says the order, not the column. */
  const twoDates = (headers: readonly (string | null)[]) => {
    const variants = (["dmy", "mdy"] as const).flatMap((dateOrder) =>
      [0, 1].map((primaryDate) => ({
        answers: { tables: { "0": { dateOrder, primaryDate } } },
        reads: fieldD(dateOrder).reads!,
      })),
    );
    const columns = headers.map((header, column) => ({ column, header, role: "date" as const }));
    return readingOf([{ field: "primary-date", variants }], {
      tables: [{ firstRecord: 0, rows: 3, columns }],
    });
  };

  it.each([
    [
      ["Date", "Date"],
      ["дата з «Date» (№ 1 зліва)", "дата з «Date» (№ 2 зліва)"],
    ],
    [
      ["Date", "Posted"],
      ["дата з «Date»", "дата з «Posted»"],
    ],
    [
      [null, null],
      ["дата 1 у рядку", "дата 2 у рядку"],
    ],
  ])(
    "ENG-08@engine FR2: with date columns %j the variants name every answer that differs, none is just numbered",
    (headers, columns) => {
      const [got] = labels(twoDates(headers));
      const orders = ["спочатку день, потім місяць", "спочатку місяць, потім день"];
      expect(new Set(got).size).toBe(4);
      got!.forEach((label, at) => {
        expect(plain(label)).toContain(`(${orders[at >> 1]}, ${columns[at % 2]})`);
        expect(label).not.toContain("Варіант");
      });
    },
  );

  it("ENG-08@engine FR2: date columns with no name and no role yet are each called by their own place", () => {
    const variants = [1, 2].map((primaryDate) => ({ answers: { tables: { "0": { primaryDate } } } }));
    // The engine gives a column no role while the question about it is open; the sum's column is open too.
    const columns = [0, 1, 2].map((column) => ({ column, header: null, role: null }));
    const reading = readingOf([{ field: "primary-date", variants }], {
      tables: [{ firstRecord: 0, rows: 3, columns }],
    });
    expect(labels(reading)[0]!.map(plain)).toEqual(["дата 1 у рядку", "дата 2 у рядку"]);
  });

  it("ENG-08@engine FR2: the years of two old-year fields are both sent", () => {
    const reading = readingOf(
      [2019, 2018].map((year, at) => ({
        field: "old-year",
        table: null,
        example: at + 1,
        variants: [{ answers: { oldYear: year } }],
      })),
    );
    const card = cardOf(reading, { ...context(reading), asked: [{ field: "old-year", table: null }] })!;
    expect(mergedAnswers(card.fields.map((f) => f.options[0]!.answers)).oldYear).toEqual([2019, 2018]);
  });

  it("ENG-08@engine FR2: variants with no row read that differ in two answers name both", () => {
    const variants = (["dmy", "mdy"] as const).flatMap((dateOrder) =>
      (["comma", "dot"] as const).map((number) => ({ answers: { tables: { "0": { dateOrder, number } } } })),
    );
    const [got] = labels(readingOf([{ field: "number", variants }]));
    expect(got![0]).toBe("спочатку день, потім місяць, кома відокремлює копійки");
    expect(new Set(got).size).toBe(4);
  });

  const sumOf = (magnitude: string, currency: string) => {
    const variants = variantsOf(["dmy"], ["as-marked", "reversed"]).map((v) => ({
      ...v,
      reads: v.reads!.map((r) => ({ ...r!, magnitude, currency })),
    }));
    return plain(labels(readingOf([{ field: "direction", variants }]))[0]![0]!);
  };

  it("ENG-08@engine FR2: a sum longer than a JS number holds is shown digit for digit", () => {
    expect(sumOf("99999999999.123456789012345678", "EUR")).toContain("99 999 999 999,123456789012345678");
  });

  it.each(["USDT", "USDC"])(
    "ENG-08@engine: a sum in %s, a code of four letters, does not break the card",
    (code) => {
      expect(sumOf("12.50", code)).toContain(code);
    },
  );
});

describe("ENG-08@engine FR 2: the only question is the sign of the sums", () => {
  const variants = variantsOf(["dmy"], ["as-marked", "reversed"]);
  const sign = (over: Parameters<typeof readingOf>[1] = {}) =>
    readingOf([{ field: "direction", variants }], over);
  const said = (reading: ReturnType<typeof readingOf>, over: Partial<CardContext> = {}) => {
    const model = cardOf(reading, { ...context(reading), ...over })!;
    const [field] = model.fields;
    return {
      sign: model.sign,
      heading: plain(field!.heading),
      options: field!.options.map((o) => plain(o.label)),
      answers: field!.options.map((o) => o.answers),
    };
  };

  it("ENG-08@engine FR2: asks about the sum of the example row and names the two answers, in the order sent", () => {
    expect(said(sign())).toEqual({
      sign: true,
      heading: "−12,50 €: це витрата чи надходження?",
      options: ["Витрата 12,50 €", "Надходження 12,50 €"],
      answers: variants.map((v) => v.answers),
    });
    expect(said(sign(), { locale: "en" })).toMatchObject({
      heading: "−€12.50: expense or income?",
      options: ["Expense €12.50", "Income €12.50"],
    });
  });

  it("ENG-08@engine FR2: with the currency unknown the sums stand without its sign", () => {
    const bare = variants.map((v) => ({ ...v, reads: v.reads!.map((r) => ({ ...r!, currency: null })) }));
    expect(said(readingOf([{ field: "direction", variants: bare }]), { currency: null })).toMatchObject({
      heading: "−12,5: це витрата чи надходження?",
      options: ["Витрата 12,5", "Надходження 12,5"],
    });
  });

  it("ENG-08@engine FR2: two rows, the sign of one row or of a word of the file keep the rows in words", () => {
    const two = variants.map((v) => ({ ...v, reads: [...v.reads!, { ...v.reads![0]!, record: 2 }] }));
    const by = (item: { field: "row"; row: number } | { field: "type"; type: string }) =>
      (["out", "in"] as const).map((value, i) => ({
        ...variants[i]!,
        answers: { tables: { "0": { direction: [{ ...item, value }] } } },
      }));
    for (const other of [two, by({ field: "row", row: 2 }), by({ field: "type", type: "Продаж" })]) {
      const got = said(readingOf([{ field: "direction", variants: other }]));
      expect(got.sign).toBe(false);
      expect(got.heading).toBe("Як правильно прочитати цей рядок?");
    }
  });
});

describe("ENG-08@engine FR 8: a remembered column is said in words", () => {
  const table = (headers: readonly (string | null)[]) => ({
    tables: [
      {
        firstRecord: 0,
        rows: 3,
        columns: headers.map((header, column) => ({ column, header, role: "unused" })),
      },
    ],
  });
  const lines = (
    roles: object,
    headers: readonly (string | null)[] = ["Date", "Text", "Amount", "Balance"],
    locale: "uk" | "en" = "uk",
  ) => {
    const answers = { tables: { "0": { roles } } } as Answers;
    const reading = readingOf([{ field: "amount", variants: [fieldA("2", "20"), fieldA("3", "18.4")] }], {
      ...memoryOf({ field: "amount", mark: "as-previous", answers }),
      ...table(headers),
    });
    return cardOf(reading, { ...context(reading), locale })!.fields[0]!.remembered!.lines;
  };
  const said = (...args: Parameters<typeof lines>) =>
    lines(...args)
      .map((l) => plain(l.map((x) => x.text).join("")))
      .join("; ");

  it.each([
    ["the headers", { amount: 2, balance: 3 }, undefined, "сума з «Amount», залишок з «Balance»"],
    ["no balance", { amount: 2, balance: null }, undefined, "сума з «Amount», залишку немає"],
    [
      "equal headers",
      { amount: 2, balance: 3 },
      ["Date", "Sum", "Sum", "Sum"],
      "сума з «Sum» (стовпчик № 3 зліва), залишок з «Sum» (стовпчик № 4 зліва)",
    ],
    [
      "empty headers",
      { amount: 2, balance: 3 },
      ["Date", "Text", "", null],
      "сума зі стовпчика № 3 зліва, залишок зі стовпчика № 4 зліва",
    ],
    [
      "money out and in apart",
      { amount: { out: 2, in: 3 } },
      ["Date", "Text", "Paid", "Got"],
      "витрати з «Paid», надходження з «Got»",
    ],
  ])("ENG-08@engine FR 8: %s", (_what, roles, headers, words) => {
    expect(said(roles, headers)).toBe(words);
  });

  it("ENG-08@engine FR 8, FR 14: the same in English", () => {
    expect(said({ amount: 2, balance: 3 }, undefined, "en")).toBe(
      "the amount from “Amount”, the balance from “Balance”",
    );
    expect(said({ amount: 2, balance: null }, undefined, "en")).toBe("the amount from “Amount”, no balance");
  });

  it("ENG-08@engine FR 8: a header is words of the file, its direction is its own", () => {
    const bdi = lines({ amount: 2, balance: null }, ["Date", "Text", "סכום"])
      .flat()
      .filter((x) => x.bdi);
    expect(bdi.map((x) => x.text)).toEqual(["סכום"]);
  });
});
