import { Money } from "@willowsum/domain-kernel";
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  compareSheet,
  duplicateKeys,
  fingerprintRows,
  planBatch,
  type IncomingRow,
  type KnownTransaction,
} from "./index.ts";

/**
 * IMP-04@PoC FR 1: rows stored before the stronger mask keep their old text; a re-import still finds them. Synthetic.
 */
const ACCOUNT = "acc-1";
const EUR = (a: string) => Money.of(a, "EUR");
const OLD = "Оплата 4111.1111.2222.3334";
const NEW = "Оплата …3334";

const row = (n: number, over: Partial<IncomingRow> = {}): IncomingRow => ({
  row: n,
  date: "2026-03-15",
  amount: EUR("-10.00"),
  description: NEW,
  balance: null,
  status: "posted",
  ...over,
});

const stored = (id: string, description: string, over: Partial<KnownTransaction> = {}): KnownTransaction => ({
  transactionId: id,
  accountId: ACCOUNT,
  amount: EUR("-10.00"),
  date: "2026-03-15",
  description,
  balanceAfter: null,
  status: "posted",
  source: "imported",
  importBatchId: "batch-old",
  hidden: false,
  transfer: false,
  matched: false,
  ...over,
});

const plan = (rows: IncomingRow[], existing: KnownTransaction[], failed?: IncomingRow[]) =>
  planBatch({
    batchId: "batch-new",
    accountId: ACCOUNT,
    rows,
    existing,
    sameFileAppliedIn: null,
    ...(failed ? { failed } : {}),
  }).map((o) => [o.kind, "of" in o ? o.of : "reverts" in o ? o.reverts : null]);

describe("IMP-04@PoC FR 1: the text of the old mask is a further duplicate key", () => {
  it("IMP-04@PoC FR 1: a row stored under the old mask is the duplicate of its row", () => {
    expect(plan([row(1, { oldMaskDescription: OLD })], [stored("t1", OLD)])).toEqual([["duplicate", "t1"]]);
  });

  it("IMP-04@PoC FR 1: a row stored under the new mask is the duplicate of its row", () => {
    expect(plan([row(1, { oldMaskDescription: OLD })], [stored("t1", NEW)])).toEqual([["duplicate", "t1"]]);
  });

  it("IMP-04@PoC FR 1: both old keys work at once — the joined text and the legacy column, each under the old mask", () => {
    const rows = [
      row(1, { oldMaskDescription: `${OLD} · Київ`, description: `${NEW} · Київ` }),
      row(2, {
        amount: EUR("-20.00"),
        description: `${NEW} · Львів`,
        legacyDescription: NEW,
        oldMaskDescription: `${OLD} · Львів`,
        oldMaskLegacyDescription: OLD,
      }),
    ];
    const existing = [stored("t1", `${OLD} · Київ`), stored("t2", OLD, { amount: EUR("-20.00") })];
    expect(plan(rows, existing)).toEqual([
      ["duplicate", "t1"],
      ["duplicate", "t2"],
    ]);
  });

  it("IMP-04@PoC FR 1: two stored operations that differ only inside the number keep each its own row", () => {
    const other = "Оплата 5555.5555.4444.3334";
    const rows = [row(1, { oldMaskDescription: other }), row(2, { oldMaskDescription: OLD })];
    expect(plan(rows, [stored("t1", OLD), stored("t2", other)])).toEqual([
      ["duplicate", "t2"],
      ["duplicate", "t1"],
    ]);
  });

  it("IMP-04@PoC FR 1: another operation with another number is not merged into the one stored under the old mask", () => {
    const other = "Оплата 5555.5555.4444.3334";
    expect(plan([row(1, { oldMaskDescription: other })], [stored("t1", OLD)])).toEqual([
      ["possible-duplicate", null],
    ]);
  });

  it("IMP-01@PoC FR 16: a «Невдала» row reverses the «в обробці» one stored under the old mask", () => {
    const existing = [stored("t1", OLD, { bankStatus: "processing" })];
    expect(plan([], existing, [row(1, { oldMaskDescription: OLD })])).toEqual([["revert", "t1"]]);
  });

  it("IMP-04@PoC FR 1: the keys of a row are its texts, each once", () => {
    expect(duplicateKeys(ACCOUNT, row(1))).toHaveLength(1);
    expect(duplicateKeys(ACCOUNT, row(1, { oldMaskDescription: OLD, legacyDescription: NEW }))).toHaveLength(
      2,
    );
  });
});

describe("IMP-04@main-flows FR 3: a table row stored under the old mask is still found by its fingerprint", () => {
  const sha = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");
  const print = (description: string, amount = "-10.00") =>
    fingerprintRows(
      [{ accountId: ACCOUNT, date: "2026-03-15", amount: EUR(amount), description, category: null }],
      sha,
    )[0]!;
  const known = (fingerprint: string) => [{ transactionId: "t1", accountId: ACCOUNT, fingerprint }];

  it("IMP-04@main-flows FR 3: unchanged — by the old fingerprint", () => {
    const compared = compareSheet(
      [{ row: 1, accountId: ACCOUNT, fingerprint: print(NEW), oldFingerprint: print(OLD) }],
      known(print(OLD)),
    );
    expect(compared.rows).toEqual([{ row: 1, kind: "unchanged", of: "t1" }]);
    expect(compared.missing).toEqual([]);
  });

  it("IMP-04@main-flows FR 3: a changed amount of a row stored under the old mask is «Змінені», not «Нові»", () => {
    const compared = compareSheet(
      [
        {
          row: 1,
          accountId: ACCOUNT,
          fingerprint: print(NEW, "-12.00"),
          oldFingerprint: print(OLD, "-12.00"),
        },
      ],
      known(print(OLD)),
    );
    expect(compared.rows).toMatchObject([{ row: 1, kind: "changed", of: "t1", field: "amount" }]);
  });
});
