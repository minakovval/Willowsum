import { Money } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";
import { listProposals } from "../application/proposals.ts";
import { proposalOf, withOtherAccountIban, type PairCandidate } from "./matching.ts";
import { oneSidedToFlag } from "./one-sided.ts";
import { chooseProposals, scored } from "./scoring.ts";

/** IMP-03@import FR 26: the evidence «IBAN іншого рахунку» from the file's counterparty IBAN, without I/O. */
const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const C = "33333333-3333-4333-8333-333333333333";

const side = (transactionId: string, accountId: string, amount: string, date: string) => ({
  transactionId,
  accountId,
  amount: Money.of(amount, "EUR"),
  date,
});
const out = side("out", A, "-500.00", "2026-10-05");
const toB: PairCandidate = { outflow: out, inflow: side("in-b", B, "500.00", "2026-10-06") };
const toC: PairCandidate = { outflow: out, inflow: side("in-c", C, "500.00", "2026-10-06") };
const names = (transactionId: string, ...accounts: string[]) => new Map([[transactionId, new Set(accounts)]]);

describe("IMP-03@import FR 26: the counterparty's IBAN naming the other account is evidence of a transfer", () => {
  it("IMP-03@import AC30: a debit naming account B's IBAN — the pair with B carries the evidence, and it wins over an equal pair with another account", () => {
    const marked = [toB, toC].map((c) => withOtherAccountIban(c, names("out", B)));
    expect(marked[0]!.otherAccountIban).toBe(true);
    expect(marked[1]!.otherAccountIban).toBeUndefined();
    const chosen = chooseProposals(marked.map((c) => scored(proposalOf(c, null)!)!));
    expect(chosen).toHaveLength(1);
    expect(chosen[0]).toMatchObject({ inflow: { accountId: B }, score: 100, ambiguousWith: [] });
    expect(chosen[0]!.evidence).toContainEqual({ code: "other-account-iban", points: 20 });
  });

  it("IMP-03@import FR 26: the credit naming the debit's account is the same evidence; the line's own account is no «other» one", () => {
    expect(withOtherAccountIban(toB, names("in-b", A)).otherAccountIban).toBe(true);
    expect(withOtherAccountIban(toB, names("out", A)).otherAccountIban).toBeUndefined();
    const exchange: PairCandidate = { outflow: out, inflow: side("in-a", A, "500.00", "2026-10-06") };
    expect(withOtherAccountIban(exchange, names("out", A)).otherAccountIban).toBeUndefined();
  });

  it("IMP-03@import FR 26, AC32: the proposals ask the port once about the sides of the candidates, and the evidence is a code and points only", async () => {
    const asked: (readonly string[])[] = [];
    const { proposals } = await listProposals(
      {
        candidates: { candidatePairs: async () => [toB] },
        rates: async () => [],
        ibanAccounts: async (_h, ids) => (asked.push(ids), names("out", B)),
      },
      "space",
    );
    expect(asked).toEqual([["out", "in-b"]]);
    expect(Object.keys(proposals[0]!.evidence.at(-1)!)).toEqual(["code", "points"]);
  });

  it("IMP-03@import FR 26: no candidate — the port is not asked; a side of a «повернення» pair is not asked about", async () => {
    let calls = 0;
    const ibanAccounts = async () => (calls++, new Map<string, ReadonlySet<string>>());
    await listProposals(
      {
        candidates: { candidatePairs: async () => [toB] },
        rates: async () => [],
        paired: async () => new Set(["in-b"]),
        ibanAccounts,
      },
      "space",
    );
    expect(calls).toBe(0);
  });

  it("IMP-03@import FR 26: a card payment whose counterparty IBAN is of an own account has a known source — marked «Це переказ»", () => {
    const line = {
      transactionId: "card-line",
      accountId: C,
      amount: Money.of("600.00", "EUR"),
      date: "2026-10-15",
      counterparty: null,
      description: "Zahlungseingang",
      category: null,
    };
    const context = { proposed: new Set<string>(), cards: new Set([C]), today: "2026-10-20" };
    expect(oneSidedToFlag([line], context)).toEqual([
      { transactionId: "card-line", evidence: ["card-payment"] },
    ]);
    expect(oneSidedToFlag([line], { ...context, ibanSources: new Set(["card-line"]) })).toEqual([
      { transactionId: "card-line", evidence: ["card-payment", "own-account-number"], mark: true },
    ]);
  });
});
