import { describe, expect, it } from "vitest";
import { Money } from "@willowsum/domain-kernel";
import type { StoredAccount, StoredSubaccount } from "./accounts.ts";
import { netWorthHoldings } from "./net-worth.ts";

/** Security review #2200. All data is synthetic. */
describe("Security review #2200: «Враховувати в net worth» on past dates", () => {
  it("C11 part 2c (FIN-12 FR 4): a closed account excluded from net worth is out of the dates before its closing too, and a counted one is out from the closing date on", async () => {
    const account = (id: string, inNetWorth: boolean) =>
      ({ id, kind: "current", status: "closed", closedOn: "2026-10-15", inNetWorth }) as StoredAccount;
    const wallet = (accountId: string) =>
      ({
        id: `s-${accountId}`,
        accountId,
        ledgerAccountId: `l-${accountId}`,
        currency: "EUR",
      }) as StoredSubaccount;
    const holdings = await netWorthHoldings(
      {
        ledger: {
          balancesAt: async (_h, id, dates) =>
            dates.map(() => Money.of(id === "l-in" ? "10.00" : "300.00", "EUR")),
        },
      },
      "space",
      [account("in", true), account("out", false)],
      [wallet("in"), wallet("out")],
      ["2026-09-30", "2026-10-15", "2026-10-31"],
      "2026-11-16",
    );
    expect(holdings.map((h) => h.net.map((m) => m.toDecimalString()))).toEqual([["10"], [], []]);
  });
});
