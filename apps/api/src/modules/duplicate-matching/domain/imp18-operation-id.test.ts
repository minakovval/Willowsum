import { Money } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";
import { operationKey } from "../index.ts";
import { planBatch, withDoubts, type IncomingRow, type KnownTransaction } from "./index.ts";

/**
 * IMP-18@import FR 4, AC6: the pair «account + operation identifier», at the level of the plan — no reader of this
 * release gives an identifier (OFX, QFX, CAMT, MT940 and JSON wait for the recognition engine). Synthetic data.
 */
const FITID = operationKey("FITID-000001")!;
const OTHER = operationKey("FITID-000002")!;

const row = (n: number, over: Partial<IncomingRow> = {}): IncomingRow => ({
  row: n,
  date: "2026-06-12",
  amount: Money.of("-3.50", "EUR"),
  description: "Synthetic coffee",
  balance: null,
  status: "posted",
  ...over,
});
const known = (id: string, over: Partial<KnownTransaction> = {}): KnownTransaction => ({
  transactionId: id,
  accountId: "acc",
  amount: Money.of("-3.50", "EUR"),
  date: "2026-06-12",
  description: "Synthetic coffee",
  balanceAfter: null,
  status: "posted",
  source: "imported",
  importBatchId: "old",
  hidden: false,
  transfer: false,
  matched: false,
  ...over,
});
const plan = (rows: readonly IncomingRow[], existing: readonly KnownTransaction[]) =>
  withDoubts(
    "acc",
    rows,
    existing,
    planBatch({ batchId: "new", accountId: "acc", rows, existing, sameFileAppliedIn: null }),
  );

describe("IMP-18@import FR 4: a duplicate by «account + operation identifier»", () => {
  it("IMP-18@import AC6: a FITID the account holds, with another description and date — a duplicate", () => {
    const out = plan(
      [row(1, { operationKey: FITID, description: "Another text", date: "2026-06-14" })],
      [known("a", { operationKey: FITID })],
    );
    expect(out).toEqual([{ row: 1, occurrence: 1, kind: "duplicate", of: "a" }]);
  });

  it("IMP-18@import AC6: the same FITID in another account is another operation", () => {
    const out = plan(
      [row(1, { operationKey: FITID, description: "Another text" })],
      [known("a", { operationKey: FITID, accountId: "other" })],
    );
    expect(out.map((o) => o.kind)).toEqual(["import"]);
  });

  it("IMP-18@import FR 4: different identifiers — two operations, though the key is the same", () => {
    const out = plan([row(1, { operationKey: OTHER })], [known("a", { operationKey: FITID })]);
    expect(out.map((o) => o.kind)).toEqual(["possible-duplicate"]);
  });

  it("IMP-18@import FR 4: the identifier takes its transaction first; the other row of the same key is kept", () => {
    const out = plan(
      [row(1, { operationKey: OTHER }), row(2, { operationKey: FITID })],
      [known("a", { operationKey: FITID })],
    );
    expect(out.map((o) => o.kind)).toEqual(["import", "duplicate"]);
  });

  it("IMP-18@import FR 4: every row of an identifier the account holds is its duplicate", () => {
    for (const second of [
      {},
      { description: "Another text", date: "2026-06-14" },
      { bankStatus: "processing" as const },
    ]) {
      const out = plan(
        [row(1, { operationKey: FITID, ...second }), row(2, { operationKey: FITID })],
        [known("a", { operationKey: FITID })],
      );
      expect(out.map((o) => (o.kind === "duplicate" ? o.of : o.kind))).toEqual(["a", "a"]);
    }
  });

  it("IMP-18@import FR 4: two rows of one file with an identifier the account does not hold — both written", () => {
    const out = plan(
      [row(1, { operationKey: FITID }), row(2, { operationKey: FITID, description: "Another text" })],
      [],
    );
    expect(out.map((o) => o.kind)).toEqual(["import", "import"]);
  });

  it("IMP-18@import FR 4: NONREF and NOTPROVIDED are no identifier, whatever the case and spaces", () => {
    const none = ["NONREF", " nonref ", "NON REF", "NOTPROVIDED", "NotProvided", "not provided"];
    expect(none.map((v) => operationKey(v))).toEqual(none.map(() => null));
    expect(operationKey("NONREF-7")).not.toBeNull();
  });

  it("IMP-18@import FR 4: a side without an identifier is judged by the key, in both directions", () => {
    expect(plan([row(1)], [known("a", { operationKey: FITID })]).map((o) => o.kind)).toEqual(["duplicate"]);
    expect(plan([row(1, { operationKey: FITID })], [known("a")]).map((o) => o.kind)).toEqual(["duplicate"]);
    // Another key without an identifier stays another operation.
    expect(
      plan([row(1, { operationKey: FITID, amount: Money.of("-3.60", "EUR") })], [known("a")]).map(
        (o) => o.kind,
      ),
    ).toEqual(["import"]);
  });

  it("IMP-18@import FR 4: the identifier with another amount or currency drops nothing — written, the pair doubtful", () => {
    for (const amount of [Money.of("-35.00", "EUR"), Money.of("-3.50", "USD")]) {
      const out = plan([row(1, { operationKey: FITID, amount })], [known("a", { operationKey: FITID })]);
      expect(out).toEqual([
        { row: 1, occurrence: 1, kind: "import", doubtful: [{ with: "a", reason: "amount" }] },
      ]);
    }
  });

  it("IMP-18@import FR 4: an amount the person corrected — the identifier is judged by the bank's amount", () => {
    const edited = known("a", {
      operationKey: FITID,
      amount: Money.of("-4.00", "EUR"),
      bankAmount: Money.of("-3.50", "EUR"),
    });
    expect(plan([row(1, { operationKey: FITID, description: "Another text" })], [edited])).toEqual([
      { row: 1, occurrence: 1, kind: "duplicate", of: "a" },
    ]);
  });

  it("IMP-18@import FR 4: a posted row replaces the «в обробці» one with its identifier, not a closer one", () => {
    const processing = { bankStatus: "processing" as const };
    const out = plan(
      [row(1, { operationKey: FITID, amount: Money.of("-30.10", "EUR") })],
      [
        known("closer", { ...processing, amount: Money.of("-30.10", "EUR"), operationKey: OTHER }),
        known("mine", { ...processing, amount: Money.of("-30.00", "EUR"), operationKey: FITID }),
      ],
    );
    expect(out).toEqual([{ row: 1, occurrence: 1, kind: "replace", replaces: "mine" }]);
  });

  it("IMP-18@import FR 4: the digest keeps every character but the outer spaces; no identifier — null", () => {
    expect(operationKey("  FITID-000001 ")).toBe(FITID);
    expect(operationKey("fitid-000001")).not.toBe(FITID);
    expect(operationKey("4444333322221111")).not.toBe(operationKey("4444333322221112"));
    expect([operationKey("  "), operationKey(null), operationKey(undefined)]).toEqual([null, null, null]);
  });
});
