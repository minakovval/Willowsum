import { describe, expect, it } from "vitest";
import {
  AccountFormatError,
  alignName,
  compareTables,
  contentOf,
  nextFormat,
  recall,
  type AccountFormat,
  type ColumnLook,
  type Confirmed,
  type FileTable,
} from "./account-format.ts";

// Every name and value is synthetic.
const look = (part: Partial<ColumnLook> = {}): ColumnLook => ({
  type: null,
  dateOrder: null,
  decimalMark: null,
  signNotation: null,
  ...part,
});
const DATE = look({ type: "date", dateOrder: "dmy" });
const SUM = look({ type: "number", decimalMark: ",", signNotation: "minus" });
const TEXT = look({ type: "text" });

const table = (...columns: [string | null, ColumnLook][]): FileTable => ({
  headed: true,
  columns: columns.map(([header, l]) => ({ header, look: l })),
});

const person = (value: unknown, ...columns: number[]) => ({ ground: "person" as const, value, columns });
const proof = (value: unknown, ...columns: number[]) => ({ ground: "proof" as const, value, columns });

const BASE = table(["Дата", DATE], ["Опис", TEXT], ["Тип", TEXT], ["Сума", SUM], ["Стан", TEXT]);
const CONFIRMED: Confirmed = {
  table: BASE,
  fields: {
    encoding: proof("utf-8"),
    delimiter: proof(";"),
    headerRows: proof(1),
    dateOrder: person("dmy", 1),
    primaryDate: person(null, 1),
    number: proof(",", 4),
    direction: person({ rule: "type", types: [{ value: "Покупка", side: "out" }] }, 3, 4),
    currency: person({ kind: "one", code: "UAH" }),
    amount: proof("single", 4),
    fee: proof("none"),
    states: person(
      [
        { value: "Completed", meaning: "passed" },
        { value: "Declined", meaning: "void" },
      ],
      5,
    ),
    roles: proof(["description"], 2),
  },
};
const saved = (): AccountFormat => contentOf(CONFIRMED);
const value = (v: unknown, ...columns: number[]) => expect.objectContaining({ value: v, columns });

describe("ENG-09 account format", () => {
  it("account memory, part of ENG-09 criterion AC-1: the same look recalls every field with its ground", () => {
    const found = recall(saved(), BASE);
    expect(Object.keys(found).sort()).toEqual(Object.keys(CONFIRMED.fields).sort());
    expect(Object.values(found).some((f) => "empty" in f!)).toBe(false);
    expect(compareTables(saved(), saved())).toEqual({ similarity: 1, changed: [] });
  });

  it("account memory, part of ENG-09 criterion AC-3: «Тип» gone, «Вид» new — the direction is empty, the others filled", () => {
    const now = table(["Дата", DATE], ["Опис", TEXT], ["Вид", TEXT], ["Сума", SUM], ["Стан", TEXT]);
    const found = recall(saved(), now);
    expect(found.direction).toEqual({ empty: "format-changed" });
    expect(found.dateOrder).toEqual(value("dmy", 1));
    expect(found.roles).toEqual(value(["description"], 2));
    expect(found.amount).toEqual(value("single", 4));
    // A new column opens «there is no fee» again.
    expect(found.fee).toEqual({ empty: "format-changed" });
  });

  it("account memory, part of ENG-09 criterion AC-4: renamed columns and another date order leave the order empty", () => {
    const now = table(
      ["Datum", look({ type: "date", dateOrder: "mdy" })],
      ["Опис", TEXT],
      ["Тип", TEXT],
      ["Сума", SUM],
      ["Стан", TEXT],
    );
    expect(recall(saved(), now).dateOrder).toEqual({ empty: "format-changed" });
    expect(recall(saved(), now).primaryDate).toEqual({ empty: "format-changed" });
  });

  it("account memory, part of ENG-09 criterion AC-8: a moved «Betrag» stays the amount; «Saldo» in its place does not", () => {
    const old = contentOf({
      table: table(["Datum", DATE], ["Text", TEXT], ["Info", TEXT], ["Betrag", SUM]),
      fields: { amount: proof("single", 4) },
    });
    const now = table(
      ["Datum", DATE],
      ["Text", TEXT],
      ["Info", TEXT],
      ["Saldo", SUM],
      ["X", TEXT],
      ["Betrag", SUM],
    );
    expect(recall(old, now).amount).toEqual(value("single", 6));
  });

  it("account memory, part of ENG-09 criterion AC-9: two date columns told apart by nothing are «not told apart» and asked again", () => {
    const two = table(["Дата", DATE], ["Дата обліку", DATE], ["Сума", SUM]);
    const old = contentOf({ table: two, fields: { primaryDate: { undistinguished: true } } });
    expect(recall(old, two).primaryDate).toEqual({ empty: "undistinguished" });
  });

  it("account memory, part of ENG-09 criterion AC-13: only the known state words are returned; a new one is not invented", () => {
    const states = recall(saved(), BASE).states;
    expect(states).toEqual(
      value(
        [
          { value: "Completed", meaning: "passed" },
          { value: "Declined", meaning: "void" },
        ],
        5,
      ),
    );
  });

  it("account memory, part of ENG-09 criterion EC-8: two columns «Amount» leave the amount open", () => {
    const old = contentOf({
      table: table(["Date", DATE], ["Amount", SUM]),
      fields: { amount: proof("single", 2) },
    });
    const now = table(["Date", DATE], ["Amount", SUM], ["Amount", SUM]);
    expect(recall(old, now).amount).toEqual({ empty: "ambiguous" });
  });

  it("account memory, part of ENG-09 criterion EC-9: the sign rule saved for «Net» stays with «Net», never «Gross»", () => {
    const columns = table(["Date", DATE], ["Net", SUM], ["Gross", SUM]);
    const old = contentOf({ table: columns, fields: { direction: person({ rule: "reversed" }, 2) } });
    const next = nextFormat(old, { table: columns, fields: { amount: person("single", 3) } });
    expect(next.kind).toBe("version");
    if (next.kind !== "same") expect(next.content.fields.direction).toEqual(person({ rule: "reversed" }, 2));
  });

  it("account memory, ENG-09 requirement FR-2: similarity of exactly 0.5 is the same format, below it is not", () => {
    const old = contentOf({ table: table(["a", TEXT], ["b", TEXT], ["c", TEXT]), fields: {} });
    const half = contentOf({ table: table(["a", TEXT], ["b", TEXT], ["d", TEXT]), fields: {} });
    expect(compareTables(old, half).similarity).toBe(0.5);
    expect(nextFormat(old, { table: table(["a", TEXT], ["b", TEXT], ["d", TEXT]), fields: {} }).kind).toBe(
      "version",
    );
    expect(nextFormat(old, { table: table(["a", TEXT], ["d", TEXT], ["e", TEXT]), fields: {} }).kind).toBe(
      "new",
    );
  });

  it("account memory, ENG-09 requirement FR-2: a file without a header is compared by position and the type of each column", () => {
    const headless = (...looks: ColumnLook[]): FileTable => ({
      headed: false,
      columns: looks.map((l) => ({ header: null, look: l })),
    });
    const old = contentOf({ table: headless(DATE, TEXT, SUM), fields: { amount: proof("single", 3) } });
    expect(recall(old, headless(DATE, TEXT, SUM)).amount).toEqual(value("single", 3));
    expect(recall(old, headless(DATE, SUM, TEXT)).amount).toEqual({ empty: "format-changed" });
    expect(recall(old, headless(DATE, TEXT, SUM, SUM)).amount).toEqual({ empty: "format-changed" });
    expect(compareTables(old, saved()).similarity).toBe(0);
  });

  it("account memory, ENG-09 requirement FR-11: spaces, case, diacritics and the Unicode form do not tell two names apart", () => {
    expect(alignName("  Wertstellung\u00a0 Büchung ")).toBe("wertstellung buchung");
    expect(alignName("BU\u0308CHUNG")).toBe(alignName("Büchung"));
    expect(alignName("Ｄａｔｅ")).toBe("date");
    expect(alignName(" ")).toBeNull();
    expect(alignName("Рахунок UA213223130000026007233566001")).not.toMatch(/\d{6}/);
  });

  it("account memory, ENG-09 requirement FR-5: the same content, a moved column and an unknown look add no version", () => {
    expect(nextFormat(saved(), CONFIRMED).kind).toBe("same");
    const columns = table(["Опис", TEXT], ["Дата", DATE], ["Сума", look({ type: "number" })]);
    const old = contentOf({
      table: table(["Дата", DATE], ["Опис", TEXT], ["Сума", SUM]),
      fields: { amount: proof("single", 3) },
    });
    expect(nextFormat(old, { table: columns, fields: { amount: proof("single", 3) } }).kind).toBe("same");
  });

  it("account memory, ENG-09 requirement FR-5 and FR-12: a new version keeps only fields of unchanged columns, with their old ground", () => {
    const now = table(["Дата", DATE], ["Опис", TEXT], ["Вид", TEXT], ["Сума", SUM], ["Стан", TEXT]);
    const next = nextFormat(saved(), {
      table: now,
      fields: { states: person([{ value: "Reverted", meaning: "void" }], 5) },
    });
    expect(next.kind).toBe("version");
    if (next.kind === "same") return;
    const fields = next.content.fields;
    expect(Object.keys(fields).sort()).toEqual([
      "amount",
      "dateOrder",
      "number",
      "primaryDate",
      "roles",
      "states",
    ]);
    expect(fields.dateOrder).toEqual(person("dmy", 1));
    expect((fields.states as { value: unknown[] }).value).toHaveLength(3);
  });

  it("account memory, ENG-09 requirement FR-12 and FR-14: a field without a ground and an account number are not kept", () => {
    const content = contentOf({
      table: BASE,
      fields: {
        amount: { ground: null, value: "single", columns: [4] },
        states: person([{ value: "UA213223130000026007233566001", meaning: "void" }], 5),
      },
    });
    expect(content.fields).toEqual({});
    expect(() => contentOf({ table: BASE, fields: { amount: proof("single", 9) } })).toThrow(
      AccountFormatError,
    );
    expect(() => contentOf({ table: BASE, fields: { number: proof("1", 4) } })).toThrow(AccountFormatError);
  });

  it("account memory, ENG-09 requirement FR-2: two hundred columns are compared and recalled quickly", () => {
    const wide = table(
      ...Array.from({ length: 200 }, (_, i): [string, ColumnLook] => [`column ${"x".repeat(i)}`, TEXT]),
    );
    const roles = Array.from({ length: 200 }, () => "note");
    const old = contentOf({ table: wide, fields: { roles: proof(roles, ...roles.map((_, i) => i + 1)) } });
    const started = performance.now();
    recall(old, wide);
    nextFormat(old, { table: wide, fields: {} });
    expect(performance.now() - started).toBeLessThan(500);
  });
});

describe("ENG-09 account format, limits and account numbers", () => {
  const typed = (words: string[]): Confirmed => ({
    table: BASE,
    fields: {
      direction: person({ rule: "type", types: words.map((v) => ({ value: v, side: "out" })) }, 3, 4),
      fee: proof("none"),
    },
  });
  const typesOf = (content: AccountFormat): string[] =>
    (content.fields.direction as { value: { types: { value: string }[] } }).value.types.map((e) => e.value);
  const digits = "1234567890".repeat(2).slice(0, 16);
  const groups = digits.match(/.{4}/g)!;

  it("account memory, ENG-09 requirement FR-5: over 50 words the ones just confirmed stay and the oldest go", () => {
    const first = contentOf(typed(Array.from({ length: 50 }, (_, i) => `w${i}`)));
    const next = nextFormat(first, typed(["w0", "fresh"]));
    if (next.kind !== "version") throw new Error(next.kind);
    expect(typesOf(next.content)).toHaveLength(50);
    expect(typesOf(next.content)).toEqual(expect.arrayContaining(["w0", "fresh", "w2"]));
    expect(typesOf(next.content)).not.toContain("w1");
  });

  it("account memory, ENG-09 requirement FR-14: when every type word holds a number, the rest is still kept", () => {
    const content = contentOf(typed([`оплата ${digits}`]));
    expect(content.fields.direction).toBeUndefined();
    expect(content.fields.fee).toBeDefined();
    // The older answer is not carried over in its place: the person answered otherwise.
    const before = contentOf({ table: BASE, fields: { direction: person({ rule: "as-marked" }, 4) } });
    const next = nextFormat(before, typed([`оплата ${digits}`]));
    if (next.kind !== "version") throw new Error(next.kind);
    expect(next.content.fields.direction).toBeUndefined();
  });

  it("account memory, ENG-09 requirement FR-14: a number grouped by dots, slashes or hyphens is not kept", () => {
    for (const mark of [".", "/", "\\", "\u2011", " - ", "\u00a0\u00a0"]) {
      expect(alignName(`Картка ${groups.join(mark)}`)).toBe("картка #");
      expect(typesOf(contentOf(typed([groups.join(mark), "safe"])))).toEqual(["safe"]);
      expect(alignName(["GB00", "TEST", ...groups].join(mark))).toBe("#");
    }
    expect(alignName("Залишок на 25.03.2026")).toBe("залишок на #");
  });

  it("account memory, ENG-09 requirement FR-14: a long text of digits and separators is read in linear time", () => {
    const long = [
      "1 . ".repeat(1) + ".".repeat(100_000),
      "123456 ... ".repeat(20_000),
      "ab12 ".repeat(20_000),
    ];
    const started = performance.now();
    for (const text of long) contentOf(typed([text.slice(0, 10), "safe"]));
    for (const text of long) alignName(text);
    expect(performance.now() - started).toBeLessThan(1000);
  });
});
