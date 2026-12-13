import { Money } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";
import { oneSidedEvidence, oneSidedToFlag, tableTransferPairs, type SingleTransaction } from "./index.ts";

const side = (
  id: string,
  accountId: string,
  amount: string,
  date: string,
  currency = "UAH",
): SingleTransaction => ({
  transactionId: id,
  accountId,
  amount: Money.of(amount, currency),
  date,
  counterparty: null,
  description: null,
  tableTransfer: true,
});

describe("IMP-03@main-flows FR 2, AC1 (G6 part 3): the pairs both of whose sides the user's table marked", () => {
  it("IMP-03@main-flows AC1: a debit and a credit of one size on two accounts, a day apart, are one pair", () => {
    const pairs = tableTransferPairs([
      side("o", "mono", "-5000.00", "2025-11-03"),
      side("i", "privat", "5000.00", "2025-11-04"),
    ]);
    expect(pairs.map((p) => [p.outflow.transactionId, p.inflow.transactionId])).toEqual([["o", "i"]]);
  });

  it("IMP-03@main-flows FR 2: another size, another currency, one account or more than three days apart is no pair", () => {
    const debit = side("o", "mono", "-5000.00", "2025-11-03");
    expect(tableTransferPairs([debit, side("i", "privat", "4999.99", "2025-11-03")])).toEqual([]);
    expect(tableTransferPairs([debit, side("i", "privat", "5000.00", "2025-11-03", "EUR")])).toEqual([]);
    expect(tableTransferPairs([debit, side("i", "mono", "5000.00", "2025-11-03")])).toEqual([]);
    expect(tableTransferPairs([debit, side("i", "privat", "5000.00", "2025-11-07")])).toEqual([]);
    expect(tableTransferPairs([debit, side("i", "privat", "5000.00", "2025-11-06")])).toHaveLength(1);
  });

  it("IMP-03@main-flows FR 2: a side with two possible partners, on either side, is not guessed", () => {
    const o = side("o", "mono", "-5000.00", "2025-11-03");
    const i1 = side("i1", "privat", "5000.00", "2025-11-03");
    const i2 = side("i2", "cash", "5000.00", "2025-11-04");
    expect(tableTransferPairs([o, i1, i2])).toEqual([]);
    expect(tableTransferPairs([o, side("o2", "cash", "-5000.00", "2025-11-03"), i1])).toEqual([]);
  });

  it("IMP-03@main-flows FR 2: one lone side, a zero and an empty list make no pair", () => {
    expect(tableTransferPairs([])).toEqual([]);
    expect(tableTransferPairs([side("o", "mono", "-5000.00", "2025-11-03")])).toEqual([]);
    expect(tableTransferPairs([side("z", "mono", "0.00", "2025-11-03")])).toEqual([]);
  });
});

describe("IMP-03@main-flows FR 3, AC4 (G6 part 3): a lone table-marked row is a one-sided transfer after 4 days", () => {
  const context = { today: "2025-12-11", cards: new Set<string>(), proposed: new Set<string>() };
  const row = side("t", "mono", "-10000.00", "2025-11-14");

  it("IMP-03@main-flows AC4: with no pair and 4 days passed it is flagged with the evidence «table-transfer», whatever its text", () => {
    expect(oneSidedEvidence(row, context)).toEqual(["table-transfer"]);
    expect(oneSidedToFlag([row], context)).toEqual([{ transactionId: "t", evidence: ["table-transfer"] }]);
  });

  it("IMP-03@main-flows FR 3: younger than 4 days, or a side of an open proposal, it is not flagged; a row the table did not mark needs words", () => {
    expect(oneSidedEvidence(side("t", "mono", "-1.00", "2025-12-08"), context)).toBeNull();
    expect(oneSidedEvidence(side("t", "mono", "-1.00", "2025-12-07"), context)).toEqual(["table-transfer"]);
    expect(oneSidedEvidence(row, { ...context, proposed: new Set(["t"]) })).toBeNull();
    const plain: SingleTransaction = {
      transactionId: row.transactionId,
      accountId: row.accountId,
      amount: row.amount,
      date: row.date,
      counterparty: null,
      description: null,
    };
    expect(oneSidedEvidence(plain, context)).toBeNull();
  });
});
