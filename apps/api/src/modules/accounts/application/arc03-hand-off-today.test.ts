import { describe, expect, it } from "vitest";
import { applyHandOff, type AccountKinds, type HandOffDeps } from "./hand-off.ts";

/**
 * ARC-03@poc FR 7 (#1099, #1100): the hand-off of a credit account's kind change reads `today(space)` once, before
 * the account's row is locked, and passes it to liabilities (which dates the new terms with it). Space in
 * Pacific/Auckland: the first read is 2026-11-15, a second would be 2026-11-16.
 */
const HH = "hh-1";
const handOff = { kind: "credit-kind", accountId: "acc-1", actorAccountId: "actor-1" } as never;

function setup(kind: "loan" | "credit-card" | "cash" | null, notFound = false) {
  const order: string[] = [];
  const changed: unknown[] = [];
  let reads = 0;
  const deps = {
    today: async () => {
      order.push("today read");
      return reads++ === 0 ? "2026-11-15" : "2026-11-16";
    },
    liabilities: {
      changeKind: async (_h: string, input: unknown) => {
        order.push("liabilities.changeKind");
        changed.push(input);
        return notFound ? { kind: "not-found" } : { kind: "changed" };
      },
    },
  } as unknown as HandOffDeps;
  const accounts: AccountKinds = {
    walletAccount: async () => null,
    whileLocked: async (_h, _id, work) => {
      order.push("lock taken");
      const result = await work(kind);
      order.push("lock released");
      return result;
    },
  };
  return { order, changed, deps, accounts, reads: () => reads };
}

describe("ARC-03@poc FR 7 (#1099, #1100): the credit-kind hand-off", () => {
  it("ARC-03@poc FR 7 (#1100): today is read once, before the account's row is locked, and handed to liabilities", async () => {
    const s = setup("loan");
    await applyHandOff(s.deps, s.accounts, HH, handOff);
    expect(s.order).toEqual(["today read", "lock taken", "liabilities.changeKind", "lock released"]);
    expect(s.changed).toEqual([
      { actorAccountId: "actor-1", accountId: "acc-1", kind: "loan", today: "2026-11-15" },
    ]);
    expect(s.reads()).toBe(1);
  });

  it("ARC-03@poc FR 7 (#1099): a kind outside the credit group (cash) changes nothing, and today is still read before the lock", async () => {
    const s = setup("cash");
    await applyHandOff(s.deps, s.accounts, HH, handOff);
    expect(s.order).toEqual(["today read", "lock taken", "lock released"]);
    expect(s.changed).toEqual([]);
  });

  it("ARC-03@poc FR 7 (#1099): a liability not registered yet throws, so the job is retried (and reads today again then)", async () => {
    const s = setup("credit-card", true);
    await expect(applyHandOff(s.deps, s.accounts, HH, handOff)).rejects.toThrow(
      "the credit account's liability is not registered yet",
    );
    expect(s.reads()).toBe(1);
  });
});
