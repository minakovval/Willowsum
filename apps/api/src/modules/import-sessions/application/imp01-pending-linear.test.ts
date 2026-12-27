import { Money } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";
import { completes, duplicateKey, type KnownTransaction } from "../../duplicate-matching/index.ts";
import { revertedAlready, type ApplyRow } from "./apply.ts";
import { coveredPending } from "./restore.ts";

/**
 * Security review of #2640: the two matches of IMP-01@engine FR 3 take the same pairs as the plain search «the first one
 * not taken», and their work does not grow as rows × transactions. Synthetic data only.
 */
const ACCOUNT = "account";
const day = (n: number) => new Date(Date.UTC(2026, 3, 1 + n)).toISOString().slice(0, 10);

const row = (n: number, date: string, amount: string, currency = "EUR", processing = true) =>
  ({
    row: n,
    date,
    amount: Money.of(amount, currency),
    description: `SHOP ${n % 7}`,
    balance: null,
    status: "posted",
    ...(processing ? { bankStatus: "processing" } : {}),
  }) as unknown as ApplyRow;

const known = (n: number, date: string, amount: string, currency = "EUR"): KnownTransaction => ({
  transactionId: `t${n}`,
  accountId: ACCOUNT,
  amount: Money.of(amount, currency),
  date,
  description: `SHOP ${n % 7}`,
  balanceAfter: null,
  status: "posted",
  source: "imported",
  importBatchId: n % 11 === 0 ? "mine" : "other",
  hidden: false,
  transfer: false,
  matched: false,
});

const imported = (rows: readonly ApplyRow[]) =>
  rows.map((r) => ({ kind: "import" as const, row: r.row, occurrence: 1 }));

/** A repeatable sequence of whole numbers below `max`. */
function sequence(seed: number) {
  let x = seed;
  return (max: number) => {
    x = (x * 48_271) % 2_147_483_647;
    return x % max;
  };
}

describe("IMP-01@engine FR 3 (#2640): the matches are linear and take the same pairs", () => {
  it("IMP-01@engine, AC 4: a pending row takes the first completed one not taken yet", () => {
    for (let seed = 1; seed <= 40; seed++) {
      const next = sequence(seed);
      const amount = () => `${next(2) ? "-" : ""}${next(4)}.${String(1 + next(99)).padStart(2, "0")}`;
      const currency = () => (next(5) === 0 ? "USD" : "EUR");
      const rows = Array.from({ length: 60 }, (_, i) =>
        row(i + 1, day(next(14)), amount(), currency(), next(4) > 0),
      );
      const completed = Array.from({ length: 60 }, (_, i) => known(i, day(next(24)), amount(), currency()));
      const free = [
        ...rows
          .filter((r) => r.bankStatus !== "processing")
          .map((r) => ({ of: null as string | null, amount: r.amount, date: r.date })),
        ...completed.map((t) => ({ of: t.transactionId as string | null, amount: t.amount, date: t.date })),
      ];
      const expected = new Map<number, string | null>();
      for (const r of rows.filter((x) => x.bankStatus === "processing")) {
        const i = free.findIndex((c) => completes(c, r));
        if (i >= 0) expected.set(r.row, free.splice(i, 1)[0]!.of);
      }
      expect(expected.size).toBeGreaterThan(0);
      expect([...coveredPending(rows, imported(rows), completed)]).toEqual([...expected]);
    }
  });

  it("IMP-01@engine, AC 5: a «Невдала» row takes the first record of its key not taken yet, never one of its own batch", () => {
    const next = sequence(7);
    const failed = Array.from({ length: 200 }, (_, i) => row(i + 1, day(next(3)), `-${1 + next(3)}.00`));
    const records = Array.from({ length: 150 }, (_, i) => known(i, day(next(3)), `-${1 + next(3)}.00`));
    const free = records.filter((t) => t.importBatchId !== "mine");
    const expected = failed.flatMap((f) => {
      const i = free.findIndex((t) => duplicateKey(ACCOUNT, t) === duplicateKey(ACCOUNT, f));
      return i < 0 ? [] : [{ row: f.row, of: free.splice(i, 1)[0]!.transactionId, ofBatchId: "other" }];
    });
    expect(expected.length).toBeGreaterThan(0);
    expect(revertedAlready(ACCOUNT, "mine", failed, [], records)).toEqual(expected);
  });

  it("IMP-01@engine FR 3: 20 000 rows beside 20 000 transactions none of them matches — seconds, not minutes", () => {
    const n = 20_000;
    const rows = Array.from({ length: n }, (_, i) => row(i + 1, day(3), `-${100 + i}.00`));
    const others = Array.from({ length: n }, (_, i) => known(i, day(3), `-${500_000 + i}.00`));
    const started = performance.now();
    expect(coveredPending(rows, imported(rows), others).size).toBe(0);
    expect(revertedAlready(ACCOUNT, "mine", rows, [], others)).toEqual([]);
    // The plain search takes minutes here; the bound is wide for a busy machine.
    expect(performance.now() - started).toBeLessThan(20_000);
  }, 60_000);
});
