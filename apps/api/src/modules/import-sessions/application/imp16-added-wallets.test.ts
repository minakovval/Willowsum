import { describe, expect, it } from "vitest";
import { walletsAdded } from "./added-wallets.ts";
import { CleanupPending, cleanupImport, previewCleanup, type CleanupPorts } from "./rollback-cleanup.ts";

/**
 * IMP-16@main-flows FR 3, FR 6 (owner, 2026-12-14, #1782): the wallets a batch added to accounts that existed — which
 * the apply records, what the cancel does with each and what the dialog lists — against ports in memory. Synthetic data.
 */
const ACCOUNT = "00000000-0000-4000-8000-00000000a010";
const MADE = "00000000-0000-4000-8000-00000000a011";

describe("IMP-16@main-flows FR 3: which wallets an apply records as added by the batch", () => {
  it("IMP-16@main-flows FR 3: an account with one wallet takes only the currencies the person decided to add; one with several, every currency of the rows", () => {
    expect(walletsAdded(ACCOUNT, ["EUR"], ["EUR", "GBP", "USD"], ["GBP"])).toEqual([
      { accountId: ACCOUNT, currency: "GBP" },
    ]);
    expect(walletsAdded(ACCOUNT, ["EUR", "USD"], ["EUR", "GBP", "GBP", "CZK"], [])).toEqual([
      { accountId: ACCOUNT, currency: "CZK" },
      { accountId: ACCOUNT, currency: "GBP" },
    ]);
  });

  it("IMP-16@main-flows FR 3: a currency the account already has is never recorded, and an account that is not of the space records nothing", () => {
    expect(walletsAdded(ACCOUNT, ["EUR", "GBP"], ["EUR", "GBP"], ["GBP"])).toEqual([]);
    expect(walletsAdded(ACCOUNT, null, ["GBP"], ["GBP"])).toEqual([]);
  });
});

function ports(
  out: Record<string, "removed" | "already" | "kept" | "postings-pending">,
  asked: string[] = [],
): CleanupPorts {
  return {
    accountsHolding: async () => new Set<string>(),
    restoreOpening: async () => ({ kind: "set" }),
    removeWallet: async (accountId, currency) => {
      asked.push(`${accountId}/${currency}`);
      return { kind: out[currency] ?? "removed" };
    },
    removeAccount: async () => ({ kind: "removed" }),
    removeCategories: async () => ({ categories: [], groups: [] }),
  };
}

const WALLETS = [
  { accountId: ACCOUNT, currency: "GBP" },
  { accountId: ACCOUNT, currency: "USD" },
  { accountId: ACCOUNT, currency: "CZK" },
];

describe("IMP-16@main-flows FR 3: the cancel and the wallets the import added", () => {
  it("IMP-16@main-flows FR 3: a wallet nothing else holds is removed (a repeat counts it too), one with another record is kept and counted apart", async () => {
    const counts = await cleanupImport(ports({ GBP: "removed", USD: "kept", CZK: "already" }), {
      accounts: [],
      categories: [],
      openings: [],
      wallets: WALLETS,
    });
    expect(counts).toMatchObject({ walletsRemoved: 2, walletsKept: 1 });
  });

  it("IMP-16@main-flows FR 3: the accounts module still finishing the batch's postings is a retry, not a half cancel", async () => {
    await expect(
      cleanupImport(ports({ USD: "postings-pending" }), {
        accounts: [],
        categories: [],
        openings: [],
        wallets: WALLETS,
      }),
    ).rejects.toThrow(CleanupPending);
  });

  it("IMP-16@main-flows FR 3: a wallet of an account the import made itself is not asked for — the account goes whole", async () => {
    const asked: string[] = [];
    const counts = await cleanupImport(ports({}, asked), {
      accounts: [{ accountId: MADE }],
      categories: [],
      openings: [],
      wallets: [{ accountId: MADE, currency: "GBP" }, ...WALLETS.slice(0, 1)],
    });
    expect(asked).toEqual([`${ACCOUNT}/GBP`]);
    expect(counts).toMatchObject({ walletsRemoved: 1 });
  });

  it("IMP-16@main-flows FR 3: a batch that added no wallet reports none", async () => {
    const counts = await cleanupImport(ports({}), { accounts: [], categories: [], openings: [] });
    expect(counts).not.toHaveProperty("walletsRemoved");
    expect(counts).not.toHaveProperty("walletsKept");
  });
});

describe("IMP-16@main-flows FR 6: the dialog lists the added wallets under «зникне» and «лишиться»", () => {
  it("IMP-16@main-flows FR 6: a wallet only a manually changed transaction holds stays in the mode that keeps those («змінені вручну») and goes in the other; one another record holds stays in both", async () => {
    const CHANGED = "tx-changed";
    const plan = await previewCleanup(
      {
        accountsHolding: async () => new Set<string>(),
        walletsHolding: async (wallets, ignoring) =>
          new Set(
            wallets
              .filter((w) => w.currency === "USD" || (w.currency === "GBP" && !ignoring.includes(CHANGED)))
              .map((w) => `${w.accountId}/${w.currency}`),
          ),
        planCategories: async () => ({ categories: [], groups: [] }),
      },
      { accounts: [], categories: [], wallets: WALLETS.slice(0, 3) },
      { keepChanged: [], all: [CHANGED] },
    );
    expect(plan.keepChanged.wallets).toEqual({
      remove: [{ accountId: ACCOUNT, currency: "CZK" }],
      keep: [
        { accountId: ACCOUNT, currency: "GBP", reasons: ["changed"] },
        { accountId: ACCOUNT, currency: "USD", reasons: ["elsewhere"] },
      ],
    });
    expect(plan.all.wallets).toEqual({
      remove: [
        { accountId: ACCOUNT, currency: "GBP" },
        { accountId: ACCOUNT, currency: "CZK" },
      ],
      keep: [{ accountId: ACCOUNT, currency: "USD", reasons: ["elsewhere"] }],
    });
  });

  it("IMP-16@main-flows FR 6 (#1801): a wallet the accounts module keeps itself (an adjustment, a non-zero opening balance) is listed under «лишиться» in both modes, not «зникне»", async () => {
    const asked: string[] = [];
    const plan = await previewCleanup(
      {
        accountsHolding: async () => new Set<string>(),
        walletsHolding: async () => new Set<string>(),
        walletsKeptByAccounts: async (wallets) => {
          asked.push(...wallets.map((w) => w.currency));
          return new Set([`${ACCOUNT.toLowerCase()}/USD`]);
        },
        planCategories: async () => ({ categories: [], groups: [] }),
      },
      { accounts: [], categories: [], wallets: WALLETS },
      { keepChanged: [], all: [] },
    );
    expect(asked).toEqual(["GBP", "USD", "CZK"]);
    for (const mode of [plan.keepChanged, plan.all]) {
      expect(mode.wallets.remove.map((w) => w.currency)).toEqual(["GBP", "CZK"]);
      expect(mode.wallets.keep).toEqual([{ accountId: ACCOUNT, currency: "USD", reasons: ["elsewhere"] }]);
    }
  });

  it("IMP-16@main-flows FR 6: a batch with no added wallet lists none and asks nobody", async () => {
    const plan = await previewCleanup(
      {
        accountsHolding: async () => new Set<string>(),
        walletsHolding: async () => {
          throw new Error("not asked");
        },
        planCategories: async () => ({ categories: [], groups: [] }),
      },
      { accounts: [], categories: [] },
      { keepChanged: [], all: [] },
    );
    expect(plan.keepChanged.wallets).toEqual({ remove: [], keep: [] });
  });
});
