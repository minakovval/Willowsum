// ENG-08@engine FR 7: «Решта відповідей лишається» — what was said of the file's account stays with that account after
// the file is read again, and never goes to another. Every account here is invented.
import { describe, expect, it } from "vitest";

import type { FileAccounts, StatementChecks } from "../../file-parsers/index.ts";
import { matchAccounts } from "./reparse-accounts.ts";

const checks = (currency: string | null, accounts?: FileAccounts) =>
  ({ currency, ...(accounts && { accounts }) }) as unknown as StatementChecks;

const listed = (...names: readonly string[]): FileAccounts => ({
  source: "block",
  unassigned: 0,
  accounts: names.map((name, i) => ({
    key: `a${i}`,
    name,
    source: "block",
    currency: "EUR",
    period: null,
    rowCount: 1,
  })),
});

describe("the file's account across two readings (ENG-08@engine FR 7)", () => {
  it("is the same one when its currency, not told before, is told now", () => {
    const engine = { ...checks(null), engine: {} } as unknown as StatementChecks;
    expect(matchAccounts(engine, checks("EUR")).own).toBe(true);
    // The reading used today keeps its rule.
    expect(matchAccounts(checks(null), checks("EUR")).own).toBe(false);
  });

  it.each([
    ["another", "USD"],
    ["not told", null],
  ])("is not the same one when its currency is now %s", (_, after) => {
    expect(matchAccounts(checks("EUR"), checks(after)).own).toBe(false);
  });

  it("is not the same one when the file had several currencies and now has another one", () => {
    const mixed = { currency: null, currencies: ["EUR", "USD"], engine: {} } as unknown as StatementChecks;
    expect(matchAccounts(mixed, checks("GBP")).own).toBe(false);
  });

  it("is not told apart from several: a list that appears or goes takes no answer of the one account", () => {
    const two = checks("EUR", listed("Everyday", "Savings"));
    expect(matchAccounts(checks(null), two)).toMatchObject({ own: false, keys: new Map() });
    expect(matchAccounts(two, checks("EUR"))).toMatchObject({ own: false, keys: new Map() });
  });

  it("of several, goes only to the one account of the same name, never to one of two alike", () => {
    const before = checks(null, listed("Everyday", "Savings"));
    const swapped = matchAccounts(before, checks("EUR", listed("Savings", "Everyday")));
    expect([...swapped.keys]).toEqual([
      ["a0", "a1"],
      ["a1", "a0"],
    ]);
    const alike = matchAccounts(before, checks("EUR", listed("Everyday", "Everyday")));
    expect([...alike.keys]).toEqual([]);
  });
});
