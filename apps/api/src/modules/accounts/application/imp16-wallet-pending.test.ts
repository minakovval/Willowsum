import { describe, expect, it } from "vitest";
import { removeImportedWallet } from "./currencies.ts";

/**
 * IMP-16@main-flows FR 3 (#1803, follow-up of #1792): `removeImportedWallet` refuses with «postings-pending» when
 * a merge of the account is still running (`mergePending`) or when another module's change saved since the settle is
 * not in the journal yet (`nothingSince`), each of the two alone. Pure; synthetic ids.
 */
const HH = "hh-1";
const ACC = "acc-1";
const caller = { householdId: HH, accountId: "actor-1" } as never;
const wallet = { id: "sub-2", currency: "GBP", position: 1, ledgerAccountId: "led-2" };

function setup(mergePending: boolean, unsettled: boolean) {
  const calls: string[] = [];
  const unsettledArgs: unknown[] = [];
  const tx = {
    lockAccount: async () => ({ status: "active" }),
    subaccounts: async () => [wallet],
    mergePending: async () => {
      calls.push("mergePending");
      return mergePending;
    },
    pendingOpenings: async () => [],
    pendingManaged: async () => [],
  };
  const deps = {
    pendingPostings: [
      {
        module: "transactions",
        unsettled: async (_h: string, _a: string, ids: readonly string[]) => {
          calls.push("unsettled");
          unsettledArgs.push(ids);
          return unsettled;
        },
      },
    ],
    // Reached only when neither guard refuses: a live entry keeps the wallet.
    ledger: { hasLiveEntries: async () => true },
    walletUsage: [],
  };
  return { tx, deps, calls, unsettledArgs };
}

const settled = { kind: "settled", ids: [["job-1"]] } as const;
const run = (s: ReturnType<typeof setup>) =>
  removeImportedWallet(s.deps as never, s.tx as never, caller, ACC, "GBP", settled);

describe("IMP-16@main-flows FR 3 (#1803): the wallet cleanup waits for pending postings", () => {
  it("IMP-16@main-flows FR 3: a merge of the account still running (nothing else unsettled) — «postings-pending», the wallet stays", async () => {
    const s = setup(true, false);
    expect(await run(s)).toEqual({ kind: "postings-pending" });
  });

  it("IMP-16@main-flows FR 3: no merge running but another module's change is not in the journal yet — «postings-pending», asked with the hand-offs the settle finished", async () => {
    const s = setup(false, true);
    expect(await run(s)).toEqual({ kind: "postings-pending" });
    expect(s.unsettledArgs).toEqual([["job-1"]]);
  });

  it("IMP-16@main-flows FR 3: no merge and nothing unsettled — the cleanup goes on to the wallet's own checks (here a live entry keeps it)", async () => {
    const s = setup(false, false);
    expect(await run(s)).toEqual({ kind: "kept" });
    expect(s.calls).toEqual(["mergePending", "unsettled"]);
  });
});
