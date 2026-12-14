import { Decimal } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";
import { deriveSuggestions, totalsOf, type DerivationRow } from "../domain/index.ts";
import type { RuleInputRow } from "./rules.ts";
import { spaceLearningRows, type SpaceHistoryPorts } from "./space-history.ts";

/**
 * BUD-21@main-flows FR 7, security review of PR #1763: the stored total of a rule is an exact Decimal sum. AGENTS.md
 * «Money»: amounts are kept at the storage scale (NUMERIC(38,18)) and rounded only for display.
 */
const TECH = "00000000-0000-4000-8000-000000000002";

function row(n: number, amount: string, currency: string | null): DerivationRow {
  return {
    row: n,
    date: `2024-01-${String(n).padStart(2, "0")}`,
    amount,
    currency,
    merchant: "Rozetka",
    description: null,
    accountId: null,
    categoryId: TECH,
    tags: [],
  };
}

describe("BUD-21@main-flows FR 7: the rule's total is exact (security review)", () => {
  it("BUD-21@main-flows FR 7: an amount finer than the minor unit is summed and kept exactly, never rounded for storage", () => {
    const totals = totalsOf([{ unsigned: new Decimal("0.004"), currencyCode: "UAH" }]);
    expect(totals).toEqual([{ currency: "UAH", amount: "0.004" }]);
  });

  it("BUD-21@main-flows FR 7: a derived suggestion keeps the exact sum of its rows' storage-scale amounts", () => {
    const [s] = deriveSuggestions(
      [1, 2, 3, 4, 5].map((n) => row(n, "-0.125", "UAH")),
      null,
    );
    expect(s!.totals).toEqual([{ currency: "UAH", amount: "0.625" }]);
  });

  it("BUD-21@main-flows FR 7: a whole sum still shows the currency's minor units", () => {
    const [s] = deriveSuggestions(
      [1, 2, 3, 4, 5].map((n) => row(n, "-10", "UAH")),
      null,
    );
    expect(s!.totals).toEqual([{ currency: "UAH", amount: "50.00" }]);
    expect(typeof s!.totals[0]!.amount).toBe("string");
  });
});

const HH = "00000000-0000-4000-8000-0000000000aa";

describe("BUD-21@main-flows FR 5: the learning set shows no text and reads only its space (security review)", () => {
  it("BUD-21@main-flows FR 5: a statement text with a card-shaped number is never a shown text of a row", async () => {
    const card = ["4111", "1111", "1111", "1111"].join(" ");
    const tx: RuleInputRow = {
      id: "10000000-0000-4000-8000-000000000001",
      accountId: "20000000-0000-4000-8000-000000000001",
      date: "2024-01-01",
      amount: "-100.00",
      currency: "UAH",
      counterparty: "Atlas Gym",
      eligible: true,
      bankDescription: `Оплата карткою ${card}`,
      mcc: null,
    };
    const seen: string[] = [];
    const ports: SpaceHistoryPorts = {
      async fileCategorised(householdId, after) {
        seen.push(householdId);
        return after === null ? [{ transactionId: tx.id, categoryId: TECH }] : [];
      },
      async inputs(householdId) {
        seen.push(householdId);
        return new Map([[tx.id, tx]]);
      },
    };
    const rows = await spaceLearningRows(ports, HH);
    expect(rows).toHaveLength(1);
    expect(rows.every((r) => r.shown === null)).toBe(true);
    expect(JSON.stringify(rows.map((r) => r.shown))).not.toContain("4111");
    expect(new Set(seen)).toEqual(new Set([HH]));
  });
});
