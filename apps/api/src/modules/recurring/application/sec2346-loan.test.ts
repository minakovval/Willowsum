import { expect, it } from "vitest";
import { listProposals, type HistoryCharge, type ProposalDeps } from "./index.ts";

/** Security review of PR #2346 (BUD-07@poc FR 4, FR 16). Synthetic data. */
const charge = (id: string, accountId: string, date: string): HistoryCharge => ({
  id,
  accountId,
  date,
  amount: "-250.00",
  currency: "EUR",
  counterparty: "Synth Bank",
});

it("BUD-07@poc FR 4: a «Кредит» account's old series is not proposed though its merchant is charged on another account", async () => {
  const old = [
    charge("l1", "loan", "2025-10-14"),
    charge("l2", "loan", "2025-11-14"),
    charge("l3", "loan", "2025-12-14"),
    charge("c1", "current", "2025-12-20"),
  ];
  const deps: ProposalDeps = {
    history: {
      charges: async () => [],
      breaks: async () =>
        ["loan", "current"].map((accountId) => ({
          accountId,
          after: "2025-12-20",
          until: null,
          dense: true,
        })),
      chargesInWindows: async () => old,
      hasTransactions: async () => true,
    },
    merchants: { shownMerchants: async (_h, names) => new Map(names.map((c) => [c, { id: "m1", name: c }])) },
    accountKinds: async (_h, ids) => new Map(ids.map((id) => [id, id])),
    today: async () => "2026-12-22",
  };
  expect((await listProposals(deps, "h1")).items).toEqual([]);
});
