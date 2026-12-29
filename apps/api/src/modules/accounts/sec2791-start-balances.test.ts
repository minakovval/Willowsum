// ENG-07@engine FR 12: a posting that cannot be put in the journal leaves no opening balance to offer. Invented data only.
import { expect, it } from "vitest";

import { createStartBalances } from "./index.ts";

it("ENG-07@engine FR 12: no balance is read while another module's posting does not settle", async () => {
  const pending = [
    { module: "transactions", settle: async () => null, unsettled: async () => false },
  ] as unknown as Parameters<typeof createStartBalances>[2];
  const db = { inHousehold: async () => "1000.00" } as never;
  const found = await createStartBalances(db, {} as never, pending).balanceBefore(
    "household",
    "account",
    "EUR",
    "2026-05-13",
  );
  expect(found).toBeNull();
});
