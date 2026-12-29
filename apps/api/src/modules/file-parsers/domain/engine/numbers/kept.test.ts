// ENG-08@engine FR 5: numbers and dates read once are kept for the re-read; what is kept changes no reading.
import { describe, expect, it } from "vitest";

import { parseDate } from "../dates/parse.ts";
import { parseNumber } from "./parse.ts";

describe("ENG-08@engine FR 5: a cell already read", () => {
  it("gives the same number and the same date again", () => {
    const [number, date] = [parseNumber("-1 234,50", () => false), parseDate("03.04.2026")];
    expect(number).toMatchObject({ groups: ["1", "234", "50"], sign: "minus" });
    expect(date?.candidates).toHaveLength(2);
    expect(parseNumber("-1 234,50", () => false)).toBe(number);
    expect(parseDate("03.04.2026")).toBe(date);
  });

  it("asks each caller about a text beside the number", () => {
    expect(parseNumber("10.00 USD", () => true)?.after).toBe("USD");
    expect(parseNumber("10.00 USD", () => false)).toBeNull();
    expect(parseNumber("10.00 USD", () => true)?.after).toBe("USD");
    expect(parseNumber("USD 10.00", () => true)?.before).toBe("USD");
    expect(parseNumber("USD 10.00", () => false)).toBeNull();
  });

  it("reads right after more cells than are kept", () => {
    for (let i = 0; i <= 20_000; i++)
      expect(parseNumber(`${i}`, () => false)?.groups[0] === `${i}`).toBe(true);
    expect(parseNumber("7", () => false)?.groups).toEqual(["7"]);
    for (let i = 0; i <= 1_000; i++) parseDate(`01.02.${1000 + i}`);
    expect(parseDate("01.02.1000")?.candidates.map(({ year }) => year)).toEqual([1000, 1000]);
  });
});
