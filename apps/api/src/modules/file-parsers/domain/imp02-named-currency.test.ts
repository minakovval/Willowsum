import { expect, it } from "vitest";
import { namedCurrency } from "./debited.ts";

it("IMP-06@PoC FR 8: a header of many blanks is read in linear time", () => {
  const started = performance.now();
  expect(namedCurrency(`USD${" ".repeat(200_000)}1`)).toBeNull();
  expect(performance.now() - started).toBeLessThan(1_000);
});

it.each([
  ["USD Amount", "USD"],
  ["TOP up amount", null],
  ["ALL amounts", null],
])(
  "IMP-02@PoC FR 3: a code that leads a name counts only before a sum's word: «%s» → %s",
  (header, currency) => {
    expect(namedCurrency(header)).toBe(currency);
  },
);
