import { describe, expect, it } from "vitest";
import { createPendingLoanPayments, type CashflowPorts } from "./services.ts";

/** BUD-08@poc FR 7 (owner decision 2026-12-28): the rule the budget and the cushion read. Fake ports; synthetic data. */
function rule(kinds: readonly string[]) {
  const searched: string[][] = [];
  const port = createPendingLoanPayments({
    credit: {
      listWithClosed: async () => kinds.map((kind, i) => ({ kind, accountId: `a${i}` })),
    },
    transfers: {
      async pendingSides(_h: string, into?: ReadonlySet<string>) {
        searched.push([...(into ?? [])]);
        return new Set(["out", "in"]);
      },
    },
  } as unknown as Pick<CashflowPorts, "transfers" | "credit">);
  return { port, searched };
}

describe("BUD-08@poc FR 7: the unconfirmed loan payments", () => {
  it("BUD-08@poc FR 7: the pairs are asked into the loans' accounts only, not the credit cards'", async () => {
    const { port, searched } = rule(["credit_card", "loan"]);
    expect([...(await port.of("space-1"))]).toEqual(["out", "in"]);
    expect(searched).toEqual([["a1"]]);
  });

  it("BUD-08@poc FR 7: no loans — the pair search is not run", async () => {
    const { port, searched } = rule(["credit_card"]);
    expect((await port.of("space-1")).size).toBe(0);
    expect(searched).toEqual([]);
  });
});
