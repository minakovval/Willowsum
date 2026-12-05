import { Money } from "@willowsum/domain-kernel";
import { describe, expect, it, vi } from "vitest";
import { markCardPayments } from "./card-payments.ts";

/** BUD-01@PoC FR 7 with IMP-03@PoC FR 15 (#731 item 2): the repayment reading decides on the texts read in the space. */
const SPACE = "33333333-3333-4333-8333-333333333333";
const CURRENT = "11111111-1111-4111-8111-111111111111";
const CARD = "22222222-2222-4222-8222-222222222222";

const pair = {
  outflow: {
    transactionId: "out-1",
    accountId: CURRENT,
    amount: Money.of("-600.00", "EUR"),
    date: "2026-10-10",
    importBatchId: "batch",
  },
  inflow: {
    transactionId: "in-1",
    accountId: CARD,
    amount: Money.of("600.00", "EUR"),
    date: "2026-10-12",
    importBatchId: "batch",
  },
};

function deps(
  texts: (
    householdId: string,
    ids: readonly string[],
  ) => Promise<readonly { transactionId: string; counterparty: string | null; description: string | null }[]>,
) {
  const mark = vi.fn(async () => true);
  const read = vi.fn(texts);
  return {
    mark,
    read,
    deps: {
      candidates: { candidatePairs: async () => [pair] },
      rates: async () => [],
      cards: async () => new Set([CARD]),
      texts: read,
      enabled: async () => true,
      mark,
    },
  };
}

describe("BUD-01@PoC FR 7: a card credit is marked only when its texts, read in the space, read as a repayment", () => {
  it("BUD-01@PoC FR 7: the texts are read in the caller's space for the card's credit only, and a repayment is marked", async () => {
    const run = deps(async (_h, ids) =>
      ids.map((transactionId) => ({ transactionId, counterparty: "Payment received", description: null })),
    );
    expect(await markCardPayments(run.deps, SPACE, "a", { importBatchId: "batch" })).toBe(1);
    expect(run.read).toHaveBeenCalledWith(SPACE, ["in-1"]);
  });

  it("BUD-01@PoC FR 7: a credit whose texts are absent from the answer (not in the space) is never marked", async () => {
    const run = deps(async () => []);
    expect(await markCardPayments(run.deps, SPACE, "a", { importBatchId: "batch" })).toBe(0);
    expect(run.mark).not.toHaveBeenCalled();
  });

  it("BUD-01@PoC FR 7: a credit whose texts read as a refund is never marked", async () => {
    const run = deps(async (_h, ids) =>
      ids.map((transactionId) => ({
        transactionId,
        counterparty: "Refund - Example Shop",
        description: null,
      })),
    );
    expect(await markCardPayments(run.deps, SPACE, "a", { importBatchId: "batch" })).toBe(0);
    expect(run.mark).not.toHaveBeenCalled();
  });

  it("BUD-01@PoC FR 7: the texts are read for the card's credit only, not for the inflow of another account", async () => {
    const SAVINGS = "44444444-4444-4444-8444-444444444444";
    const other = {
      outflow: { ...pair.outflow, transactionId: "out-2", amount: Money.of("-50.00", "EUR") },
      inflow: { ...pair.inflow, transactionId: "in-2", accountId: SAVINGS, amount: Money.of("50.00", "EUR") },
    };
    const run = deps(async (_h, ids) =>
      ids.map((transactionId) => ({ transactionId, counterparty: "Payment received", description: null })),
    );
    run.deps.candidates = { candidatePairs: async () => [pair, other] };
    await markCardPayments(run.deps, SPACE, "a", { importBatchId: "batch" });
    expect(run.read).toHaveBeenCalledWith(SPACE, ["in-1"]);
  });
});
