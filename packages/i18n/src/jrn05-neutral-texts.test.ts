import { describe, expect, it } from "vitest";
import { CATALOGUES } from "./index.ts";

/**
 * JRN-05@PoC FR 2 (the second moment): «тексти без оцінок». The texts the user sees about an overspent month — the
 * «Можна витратити» card, the budget sums, the period summary and the comparison of months — name a figure and a
 * next step, never a verdict on the person. Synthetic check on the committed uk and en catalogues.
 */
const SCOPE = /^planning\.(spend|period|compare|budget\.sum)\./;
const JUDGING = {
  uk: /пога(но|ний|ні)|провал|ганьб|соромн|винен|винна|безвідповідальн|марнотрат|розтринь|покара|штраф|безгрош/i,
  en: /\b(bad|poor|fail(ed|ure)?|shame|shameful|guilt\w*|blame|punish\w*|penalt\w+|irresponsible|wasteful|careless|reckless)\b/i,
} as const;

describe("JRN-05@PoC: neutral wording of a «bad» month", () => {
  for (const locale of ["uk", "en"] as const) {
    it(`JRN-05@PoC FR 2: the ${locale} texts of the card, sums, summary and comparison hold no verdict words`, () => {
      const catalogue = CATALOGUES[locale] as Readonly<Record<string, string>>;
      const keys = Object.keys(catalogue).filter((k) => SCOPE.test(k));
      expect(keys.length).toBeGreaterThan(30);
      const judged = keys.filter((k) => JUDGING[locale].test(catalogue[k] ?? ""));
      expect(judged).toEqual([]);
    });
  }

  it("JRN-05@PoC FR 2: the overspend text states the figure only", () => {
    expect(CATALOGUES.uk["planning.spend.over"]).toBe("Перевитрата {amount}");
    expect(CATALOGUES.en["planning.spend.over"]).toMatch(/^Overspen[dt] \{amount\}$/);
  });

  it("JRN-05@PoC FR 2: the detector catches a verdict (the check is not hollow)", () => {
    expect(JUDGING.uk.test("Ви погано витратили місяць")).toBe(true);
    expect(JUDGING.en.test("You failed this month")).toBe(true);
  });
});
