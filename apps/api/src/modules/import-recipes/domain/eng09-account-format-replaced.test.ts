import { describe, expect, it } from "vitest";
import { contentOf, nextFormat, replacedFields, type Confirmed, type FileTable } from "./account-format.ts";

// Every name and value is synthetic.
const look = { type: null, dateOrder: null, decimalMark: null, signNotation: null } as const;
const table = (...headers: string[]): FileTable => ({
  headed: true,
  columns: headers.map((header) => ({ header, look })),
});
const BASE = table("Дата", "Опис", "Сума", "Стан");
const person = (value: unknown, ...columns: number[]) => ({ ground: "person" as const, value, columns });
const confirmed = (fields: Confirmed["fields"], of: FileTable = BASE): Confirmed => ({ table: of, fields });
const words = (...list: [string, "passed" | "void"][]) =>
  person(
    list.map(([value, meaning]) => ({ value, meaning })),
    4,
  );

const saved = contentOf(
  confirmed({
    dateOrder: person("dmy", 1),
    direction: person({ rule: "as-marked" }, 3),
    states: words(["Completed", "passed"]),
  }),
);

function replaced(of: Confirmed) {
  const next = nextFormat(saved, of);
  return next.kind === "same" ? [] : replacedFields(saved, of, next.content);
}

describe("ENG-09 fields a confirmation replaced", () => {
  it("ENG-09 requirement FR-7: another value of a confirmed field is a correction", () => {
    expect(
      replaced(confirmed({ dateOrder: person("mdy", 1), direction: person({ rule: "reversed" }, 3) })),
    ).toEqual(["dateOrder", "direction"]);
    expect(replaced(confirmed({ states: words(["Completed", "void"]) }))).toEqual(["states"]);
  });

  it("ENG-09 requirement FR-7: the same value, a new field or a new word is none", () => {
    expect(replaced(confirmed({ dateOrder: person("dmy", 1), number: person(",", 3) }))).toEqual([]);
    expect(replaced(confirmed({ states: words(["Declined", "void"]) }))).toEqual([]);
  });

  it("ENG-09 requirement FR-7: debit and credit swapped are a correction of the sum", () => {
    const of = table("Дата", "Опис", "Витрата", "Дохід");
    const sum = (out: number, into: number) => confirmed({ amount: person("debit-credit", out, into) }, of);
    const before = contentOf(sum(3, 4));
    const next = nextFormat(before, sum(4, 3));
    expect(next.kind).toBe("version");
    if (next.kind !== "same") expect(replacedFields(before, sum(4, 3), next.content)).toEqual(["amount"]);
  });

  it("ENG-09 requirement FR-7: an answer about a renamed column corrects nothing", () => {
    const renamed = table("Дата", "Опис", "Разом", "Стан");
    expect(replaced(confirmed({ direction: person({ rule: "reversed" }, 3) }, renamed))).toEqual([]);
  });
});
