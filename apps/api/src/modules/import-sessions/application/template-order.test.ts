import { describe, expect, it } from "vitest";
import type { OrderingTemplate } from "../../import-recipes/index.ts";
import type { EngineAnswers, EngineOpenField, EngineTable } from "../../file-parsers/index.ts";
import { orderByTemplates } from "./template-order.ts";

const column = (at: number, header: string | null, role: string) =>
  ({ column: at, header, role }) as unknown as EngineTable["columns"][number];
const tableOf = (...headers: (string | null)[]) =>
  ({
    firstRecord: 1,
    columns: headers.map((header, at) => column(at, header, "description")),
  }) as unknown as EngineTable;
const TABLE = tableOf("Дата", "Опис", "Сума");

const open = (field: string, variants: EngineAnswers[], table: number | null = 1) =>
  ({
    field,
    table,
    block: null,
    blocks: true,
    example: null,
    unshown: 0,
    variants: variants.map((answers) => ({ answers })),
  }) as unknown as EngineOpenField;
const own = (value: object): EngineAnswers => ({ tables: { "1": value } });
const DATE = open("date-order", [own({ dateOrder: "mdy" }), own({ dateOrder: "dmy" })]);

const template = (name: string, recipe: object, over: Partial<OrderingTemplate> = {}): OrderingTemplate => ({
  from: { kind: "template", name },
  recipe: { schemaVersion: 1, ...recipe } as OrderingTemplate["recipe"],
  header: ["дата", "опис", "сума"],
  sameFormat: true,
  ...over,
});
const library = (recipe: object) => template("", recipe, { from: { kind: "library" }, header: null });

const ordered = (field: EngineOpenField, templates: OrderingTemplate[], table = TABLE) =>
  orderByTemplates([field], [table], templates)[0]!.variants.map((v) => ({
    ...v.answers.tables?.["1"],
    ...(v.answers.encoding ? { encoding: v.answers.encoding } : {}),
    ...(v.from ? { from: v.from.kind === "template" ? v.from.name : "library" } : {}),
  }));

describe("templates order the variants of open fields", () => {
  it("ENG-09 requirement EC-7 an old day-month template puts «день/місяць» first and leaves the question open", () => {
    const found = ordered(DATE, [template("Банк", { dates: { order: "dmy" } })]);
    expect(found).toEqual([{ dateOrder: "dmy", from: "Банк" }, { dateOrder: "mdy" }]);
  });

  it("IMP-07 requirement AC-6 no variant is added, dropped or chosen", () => {
    const found = ordered(DATE, [template("Банк", { dates: { order: "ymd" } })]);
    expect(found).toEqual([{ dateOrder: "mdy" }, { dateOrder: "dmy" }]);
    expect(ordered(DATE, [template("Банк", {})])).toEqual(found);
    expect(orderByTemplates([DATE], [TABLE], [])[0]).toBe(DATE);
  });

  it("IMP-07 requirement FR-1 several templates order the variants in their own sequence", () => {
    const three = open("date-order", [
      own({ dateOrder: "ymd" }),
      own({ dateOrder: "mdy" }),
      own({ dateOrder: "dmy" }),
    ]);
    const found = ordered(three, [
      template("рахунок", { dates: { order: "dmy" } }),
      template("простір", { dates: { order: "mdy" } }),
      template("ще", { dates: { order: "mdy" } }),
    ]);
    expect(found).toEqual([
      { dateOrder: "dmy", from: "рахунок" },
      { dateOrder: "mdy", from: "простір" },
      { dateOrder: "ymd" },
    ]);
  });

  it("IMP-10 requirement AC-2 the user's variant stands before the library's", () => {
    const found = ordered(DATE, [
      template("Мій", { dates: { order: "dmy" } }),
      library({ dates: { order: "mdy" } }),
    ]);
    expect(found).toEqual([
      { dateOrder: "dmy", from: "Мій" },
      { dateOrder: "mdy", from: "library" },
    ]);
  });

  it("IMP-10 requirement AC-1 the library's template alone puts its variant first, whatever its auto-apply flag", () => {
    const found = ordered(DATE, [library({ dates: { order: "dmy" } })]);
    expect(found[0]).toEqual({ dateOrder: "dmy", from: "library" });
  });

  it("IMP-07 requirement AC-7 a fixed currency of the template is put first and is not an answer", () => {
    const one = (code: string) => own({ currency: { kind: "one", code } });
    const field = open("currency", [one("UAH"), one("EUR")]);
    const found = ordered(field, [template("Банк", { currency: { mode: "fixed", code: "EUR" } })]);
    expect(found.map((v) => v.from)).toEqual(["Банк", undefined]);
    expect(found).toHaveLength(2);
  });

  it("IMP-07 requirement FR-1 a variant of two fields goes first only where it gives all the template says", () => {
    const both = (dateOrder: string, value: string) =>
      own({ dateOrder, direction: [{ field: "table", value }] });
    const variants = [both("mdy", "as-marked"), both("dmy", "reversed"), both("dmy", "as-marked")];
    const fields = [open("date-order", variants), open("direction", variants)];
    const orderedBoth = (recipe: object) =>
      orderByTemplates(fields, [TABLE], [template("Б", recipe)]).map(({ variants: found }) =>
        found.map((v) => [v.answers.tables!["1"]!.dateOrder, v.from ? "Б" : null]),
      );
    const exact = [
      ["dmy", "Б"],
      ["mdy", null],
      ["dmy", null],
    ];
    expect(orderedBoth({ dates: { order: "dmy" }, sign: { mode: "as-printed" } })).toEqual([exact, exact]);
    // A template silent about the sign puts both day-month variants first.
    expect(orderedBoth({ dates: { order: "dmy" } })[0]).toEqual([
      ["dmy", "Б"],
      ["dmy", "Б"],
      ["mdy", null],
    ]);
  });

  it("IMP-07 requirement FR-1 an amount column is found by its header, wherever it moved", () => {
    const roles = (amount: number) => own({ roles: { amount, balance: null, date: 0 } });
    const field = open("amount", [roles(2), roles(3)]);
    const moved = tableOf("Дата", "Опис", "Комісія", "Сума");
    const banks = template("Банк", { columns: [{ column: 3, role: "amount" }] }, { sameFormat: false });
    expect(ordered(field, [banks], moved)[0]).toMatchObject({ roles: { amount: 3 }, from: "Банк" });
    // A header the file no longer has gives nothing, not the column at the old place.
    const gone = tableOf("Дата", "Опис", "Комісія", "Разом");
    expect(ordered(field, [banks], gone).map((v) => v.from)).toEqual([undefined, undefined]);
  });

  it("IMP-07 requirement FR-1 a file with no header matches columns by position", () => {
    const date = (primaryDate: number) => own({ primaryDate });
    const field = open("primary-date", [date(1), date(0)]);
    const banks = template("Банк", { columns: [{ column: 1, role: "date" }] }, { header: null });
    expect(ordered(field, [banks], tableOf(null, null, null))[0]).toEqual({ primaryDate: 0, from: "Банк" });
  });

  it("IMP-07 requirement FR-1 the encoding, sign rule and skipped state of a template order their variants", () => {
    const file = open("encoding", [{ encoding: "koi8-u" }, { encoding: "windows-1251" }], null);
    expect(ordered(file, [template("Б", { file: { encoding: "windows-1251" } })])[0]).toMatchObject({
      encoding: "windows-1251",
      from: "Б",
    });
    const sign = (value: string) => own({ direction: [{ field: "table", value }] });
    const direction = open("direction", [sign("as-marked"), sign("reversed")]);
    expect(ordered(direction, [template("Б", { sign: { mode: "invert" } })])[0]?.from).toBe("Б");
    const state = (meaning: string) => own({ states: [{ value: "Скасовано", meaning }] });
    const states = open("state", [state("passed"), state("void")]);
    const skipping = template("Б", { filters: { skipStatuses: ["скасовано"] } });
    expect(ordered(states, [skipping])[0]).toMatchObject({ states: [{ meaning: "void" }], from: "Б" });
  });

  it("ENG-08 requirement FR-6 an open field no template speaks of keeps its variants", () => {
    const year = open("old-year", [{ oldYear: 2009 }], null);
    expect(ordered(year, [template("Банк", { dates: { order: "dmy" } })])).toHaveLength(1);
    expect(ordered(DATE, [template("Банк", { dates: { order: "dmy" } })])[0]?.from).toBe("Банк");
  });

  it("IMP-07 requirement FR-1 thousands of state words and a full space of templates are ordered at once", () => {
    const words = Array.from({ length: 2000 }, (_, at) => `слово ${at}`);
    const fields = words.map((value) =>
      open("state", [
        own({ states: [{ value, meaning: "passed" }] }),
        own({ states: [{ value, meaning: "void" }] }),
      ]),
    );
    const templates = Array.from({ length: 100 }, (_, at) =>
      template(`Б${at}`, { filters: { skipStatuses: [words[at]!] } }),
    );
    const found = orderByTemplates(fields, [TABLE], templates);
    expect(found[99]!.variants[0]!.from).toEqual({ kind: "template", name: "Б99" });
    expect(found[100]!.variants[0]!.from).toBeUndefined();
  }, 5_000);

  it("IMP-07 requirement FR-1 the number format of a template puts its decimal mark first", () => {
    const field = open("number", [own({ number: "dot" }), own({ number: "comma" })]);
    for (const [decimalSeparator, number] of [
      [",", "comma"],
      [".", "dot"],
    ]) {
      const found = ordered(field, [template("Б", { numbers: { decimalSeparator } })]);
      expect(found[0]).toEqual({ number, from: "Б" });
      expect(found).toHaveLength(2);
    }
  });

  it("IMP-07 requirement FR-1 a template that contradicts a field puts nothing first there", () => {
    const both = (dateOrder: string, value: string) =>
      own({ dateOrder, direction: [{ field: "table", value }] });
    const variants = [both("mdy", "reversed"), both("mdy", "as-marked"), both("dmy", "as-marked")];
    const fields = [open("date-order", variants), open("direction", variants)];
    const banks = template("Б", { dates: { order: "ymd" }, sign: { mode: "as-printed" } });
    for (const found of orderByTemplates(fields, [TABLE], [banks]))
      expect(found.variants).toEqual(variants.map((answers) => ({ answers })));
    // The next template still orders them.
    const next = template("В", { dates: { order: "dmy" } });
    expect(orderByTemplates(fields, [TABLE], [banks, next])[0]!.variants[0]!.from).toEqual(next.from);
  });

  it("IMP-07 requirement FR-1 a template's amount column that no variant reads puts nothing first", () => {
    const roles = (amount: number, dateOrder: string) =>
      own({ roles: { amount, balance: null, date: 0 }, dateOrder });
    const field = open("amount", [roles(1, "mdy"), roles(2, "dmy")]);
    const banks = template("Б", { dates: { order: "dmy" }, columns: [{ column: 1, role: "amount" }] });
    expect(ordered(field, [banks]).map((v) => v.from)).toEqual([undefined, undefined]);
  });
});
