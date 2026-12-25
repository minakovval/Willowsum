import { describe, expect, it } from "vitest";

import { parseNumber, valueOf, type DecimalMark } from "./parse.ts";

const anyText = () => true;

/** What one cell gives under each decimal mark, as plain strings; null where it cannot be read so. */
function read(cell: string, allows: (text: string) => boolean = () => false) {
  const parsed = parseNumber(cell, allows);
  const as = (mark: DecimalMark) => (parsed ? (valueOf(parsed, mark)?.toFixed() ?? null) : null);
  return [as("dot"), as("comma")] as const;
}
const unreadable = [null, null] as const;

describe("the grammar of one cell", () => {
  it("ENG-03@engine FR 2: thousands are parted by a dot, a comma, an apostrophe and every kind of space", () => {
    expect(read("1.234.567")).toEqual([null, "1234567"]);
    expect(read("1,234,567")).toEqual(["1234567", null]);
    for (const mark of ["'", "’", " ", "\u00a0", "\u202f"]) {
      expect(read(`1${mark}234${mark}567`)).toEqual(["1234567", "1234567"]);
    }
    expect(read("1'234.50")).toEqual(["1234.5", null]);
    expect(read("1 234,50")).toEqual([null, "1234.5"]);
  });

  it("ENG-03@engine FR 2: Indian grouping is read with commas and a decimal dot only", () => {
    expect(read("1,23,456.00")).toEqual(["123456", null]);
    expect(read("12,34,567")).toEqual(["1234567", null]);
    expect(read("1.23.456,00")).toEqual(unreadable);
    expect(read("1 23 456.00")).toEqual(unreadable);
    expect(read("123,45,678.00")).toEqual(unreadable);
  });

  it("ENG-03@engine AC5: a narrow space, an apostrophe and Indian grouping give the exact values", () => {
    expect(read("1\u202f234,50")[1]).toBe("1234.5");
    expect(read("1'234.50")[0]).toBe("1234.5");
    expect(read("1,23,456.00")[0]).toBe("123456");
  });

  it("refuses groups of another size, a first group with a zero and mixed grouping marks", () => {
    for (const cell of ["1 23", "1'2345", "0 123", "01'234", "1 234'567", "1,234 567.00", "1234 567"]) {
      expect(read(cell), cell).toEqual(unreadable);
    }
    expect(read("0.123")).toEqual(["0.123", null]);
    expect(read("0,500")).toEqual([null, "0.5"]);
  });

  it("the sign of a number: a minus before or after, U+2212 and parentheses", () => {
    for (const cell of ["-250,00", "250,00-", "\u2212250,00", "250,00\u2212", "(250,00)", "- 250,00"]) {
      expect(read(cell)[1], cell).toBe("-250");
    }
    expect(read("+250,00")[1]).toBe("250");
    expect(read("$-5.00", anyText)[0]).toBe("-5");
    expect(read("-EUR 5.00", anyText)[0]).toBe("-5");
    expect(read("($5.00)", anyText)[0]).toBe("-5");
    expect(read("5.00 EUR-", anyText)[0]).toBe("-5");
  });

  it("a double sign, a lone parenthesis and a dash that is no minus are unreadable", () => {
    const cells = ["-(5)", "-5-", "+-5", "(-5)", "(5", "5)", "((5))", "–5", "—5", "5–", "‐5", "(5) (6)"];
    for (const cell of cells) expect(read(cell, anyText), cell).toEqual(unreadable);
  });

  it("a date, a percentage, letters inside and two numbers are unreadable", () => {
    const cells = [
      "12.03.2026",
      "2026-03-05",
      "05/03",
      "12.03.",
      "5%",
      "5 ‰",
      "1e5",
      "12a45",
      "5 6",
      "5 - 6",
      "1..5",
      "1.,5",
      "5.",
      "1.234,",
      "’234",
      "EUR,50",
      "abc",
      "²",
      "5²",
    ];
    for (const cell of cells) expect(read(cell, anyText), cell).toEqual(unreadable);
  });

  it("returns the text around the number and reads nothing that nobody allowed", () => {
    const allows = (text: string) => text === "DR" || text === "€";
    expect(parseNumber("€ 5,00 DR", allows)).toMatchObject({ before: "€", after: "DR", sign: null });
    expect(read("5,00 DR", allows)[1]).toBe("5");
    expect(read("5,00 CR", allows)).toEqual(unreadable);
    expect(read("x 5,00", allows)).toEqual(unreadable);
    expect(read("5,00 €")).toEqual(unreadable);
    expect(read("Rs.500", (text) => text === "Rs.")).toEqual(["500", "500"]);
  });

  it("a mark with no digits before it is the decimal mark", () => {
    expect(read(".500")).toEqual(["0.5", null]);
    expect(read("-,50")).toEqual([null, "-0.5"]);
  });

  it("«5.-» is a whole amount and not a negative one", () => {
    for (const cell of ["5.-", "5.–", "5,-"]) expect(read(cell), cell).toEqual(["5", "5"]);
    expect(read("1'234.-")).toEqual(["1234", "1234"]);
    expect(read("-5.-")).toEqual(["-5", "-5"]);
    expect(read("1.234,-")).toEqual([null, "1234"]);
    expect(read("CHF 5.-", anyText)).toEqual(["5", "5"]);
    const doubtful = ["5.--", "5.- -", "5. -", "5 .-", "5 Fr.-", "500/-", "5,50.-", "1.234.-", "5.—"];
    for (const cell of doubtful) expect(read(cell, anyText), cell).toEqual(unreadable);
  });

  it("a dash glued to a mark before the number is not guessed to be a minus", () => {
    for (const cell of ["Rs.-500", "EUR:-5"]) expect(read(cell, anyText), cell).toEqual(unreadable);
    expect(read("Fr. -5", anyText)).toEqual(["-5", "-5"]);
    expect(read("-.50")).toEqual(["-0.5", null]);
  });

  it("an invisible character between two digits makes the cell unreadable, at the edges it is removed", () => {
    for (const mark of ["\u200b", "\u200e", "\u2060\ufeff"]) {
      expect(read(`10${mark}20`), JSON.stringify(mark)).toEqual(unreadable);
      expect(read(`${mark}-1020${mark}`)).toEqual(["-1020", "-1020"]);
    }
  });

  it("ENG-03@engine FR 10: only the digits 0–9 are read", () => {
    for (const cell of ["١٢٣", "１２３", "12३", "५"]) expect(read(cell, anyText), cell).toEqual(unreadable);
  });

  it("ENG-03@engine FR 7: a figure longer than an amount can be stored is unreadable, never rounded", () => {
    expect(read(`${"9".repeat(20)}.${"9".repeat(18)}`)[0]).toBe(`${"9".repeat(20)}.${"9".repeat(18)}`);
    expect(read("9".repeat(21))).toEqual(unreadable);
    expect(read(`1.${"1".repeat(19)}`)).toEqual(unreadable);
    expect(read("9".repeat(63))).toEqual(unreadable);
    expect(read(`000${"1".repeat(20)}`)[0]).toBe("1".repeat(20));
    expect(read(" ".repeat(80) + "5")).toEqual(unreadable);
  });
});
