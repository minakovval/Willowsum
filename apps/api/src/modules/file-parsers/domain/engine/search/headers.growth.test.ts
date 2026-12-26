// Headers are looked up in the dictionaries by column, not by row or by set of roles (ENG-06@engine FR 2): counted.
import { describe, expect, it, vi } from "vitest";

import * as dictionaries from "../words/roles.ts";
import { AMOUNTS, search, statement } from "./fixtures.test-helper.ts";

vi.mock("../words/roles.ts", async (original) => {
  const actual = await original<typeof dictionaries>();
  return { ...actual, rolesOfHeader: vi.fn(actual.rolesOfHeader) };
});

const HEADERS = ["Buchungstag", "Verwendungszweck", "Betrag (EUR)", "Kontostand", "Qa", "Referenz"];

/** The look-ups a search of this many rows makes, by header. */
function lookups(rows: number): Readonly<Record<string, number>> {
  const cents = Array.from({ length: rows }, (_, i) => AMOUNTS[i % AMOUNTS.length]!);
  const file = [HEADERS, ...statement(cents, (i) => i % 28).map((row, i) => [...row, `${i % 7},00`, "x"])];
  vi.mocked(dictionaries.rolesOfHeader).mockClear();
  search(file);
  const counts: Record<string, number> = {};
  for (const [header] of vi.mocked(dictionaries.rolesOfHeader).mock.calls) {
    counts[header] = (counts[header] ?? 0) + 1;
  }
  return counts;
}

describe("growth", () => {
  it("ENG-06@engine FR 2: headers are looked up a fixed number of times per column", () => {
    const few = lookups(20);
    // What the column is and its side; a date column its role, a text column the role shown.
    expect(few["Betrag (EUR)"]).toBe(2);
    expect(Math.max(...Object.values(few))).toBeLessThanOrEqual(3);
    expect(lookups(400)).toEqual(few);
  });
});
