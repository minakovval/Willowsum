// ENG-07@engine FR 12: moved from import-sessions, where it was first reproduced (tests stay within their module).
import { describe, expect, it } from "vitest";

import { balanceBeforeDay } from "./start-balance.ts";

describe("ENG-07@engine FR 12: a posting still in the queue", () => {
  it("noted 1: no opening balance is offered while another import's posting waits", async () => {
    const ledger = {
      liveEntries: async () => [{ operationDate: "2026-01-01" }],
      earliestOperationDate: async () => null,
      // The journal as it stands: the queued posting is not in it.
      balanceAt: async () => ({ toDecimalString: () => "1000.00" }),
    };
    const pendingPostings = [
      { module: "transactions", settle: async () => null, unsettled: async () => true },
    ];
    const tx = { subaccounts: async () => [{ id: "s-eur", currency: "EUR", ledgerAccountId: "l-eur" }] };
    const found = await balanceBeforeDay(
      { ledger, pendingPostings } as never,
      tx as never,
      "household",
      "account",
      "EUR",
      "2026-05-13",
    );
    expect(found).toBeNull();
  });
});
