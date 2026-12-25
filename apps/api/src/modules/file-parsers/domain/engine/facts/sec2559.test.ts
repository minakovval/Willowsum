import { Decimal } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";

import { checkBalanceChain, compareFigures, type FigureComparison, type LedgerRecord } from "../index.ts";

const d = (value: string) => new Decimal(value);
const scope = { account: null, currency: "EUR" };
const record = (index: number, over: Partial<LedgerRecord>): LedgerRecord => ({
  index,
  class: "operation",
  reason: "date-and-amount",
  marks: [],
  date: "2026-03-01",
  continuationOf: null,
  amount: null,
  balance: null,
  ...over,
});
const chain = (...rows: [amount: string, balance: string | null][]) => {
  const records = rows.map(([amount, balance], index) =>
    record(index, { amount: d(amount), balance: balance === null ? null : d(balance) }),
  );
  return checkBalanceChain({ records }, { ...scope, records: records.map(({ index }) => index) });
};
const compare = (records: LedgerRecord[], over: Partial<FigureComparison>) =>
  compareFigures(
    { records },
    {
      ...scope,
      kind: "closing-balance",
      computed: d("-30"),
      reference: { origin: "printed", record: 0, value: d("-30") },
      ...over,
    },
  );

describe("security: a check passes only on an exact equality with a printed figure", () => {
  // 63 digits fit a cell of 64 characters; Decimal keeps 60, so the amounts are rounded away.
  const huge = `5${"0".repeat(62)}`;
  it("ENG-07@engine FR 1: a chain of figures too long to add exactly is not passed", () => {
    expect(chain(["1", huge], ["-250", huge], ["-99", huge]).state).not.toBe("passed");
  });
  it("ENG-07@engine FR 1: a huge amount and its reverse do not hide a missing one", () => {
    expect(chain(["1", "100"], [huge, null], ["-250", null], [`-${huge}`, "100"]).state).not.toBe("passed");
  });
  it("ENG-07@engine FR 1: a figure too long to add does not hide a break before or after it", () => {
    const before = chain(["1", "100"], ["-5", "90"], ["1", huge]);
    const after = chain(["1", huge], ["1", "100"], ["-5", "90"]);
    for (const given of [before, after]) expect(given.state).toBe("failed");
    expect([before.records, after.records]).toEqual([[1], [2]]);
  });
  it("ENG-07@engine FR 3: a computed figure is refused under the number of a line that prints another", () => {
    const line = record(0, { class: "balance", reason: "balance-word", date: null, balance: d("100") });
    expect(() => compare([line], {})).toThrow(expect.objectContaining({ code: "REFERENCE_NOT_PRINTED" }));
  });

  it("ENG-07@engine FR 3: only a total that does not match is a printed figure among the unrecognised", () => {
    for (const over of [
      { class: "unrecognised", reason: "amount-unreadable" },
      { class: "continuation", reason: "text-of-operation-above" },
      { class: "empty", reason: "blank" },
    ] as const) {
      expect(() => compare([record(0, over)], {})).toThrow(
        expect.objectContaining({ code: "REFERENCE_NOT_PRINTED" }),
      );
    }
  });
  it("ENG-07@engine FR 1: a cent of difference, or one past the precision of a float, fails", () => {
    expect(chain(["1", "100"], ["-5", "95.01"]).state).toBe("failed");
    const reference = { origin: "person", value: d("9007199254740993") } as const;
    expect(compare([], { computed: d("9007199254740992"), reference }).state).toBe("failed");
  });
});
