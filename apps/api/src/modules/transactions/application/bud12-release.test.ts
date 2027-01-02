import { Decimal, Money } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";
import { isLargeExpense, mayLeaveQueue, usualExpense } from "../domain/release.ts";
import { releaseFromQueue, type ReleaseDeps } from "./release.ts";
import type { StoredTransaction } from "./stored.ts";

/** BUD-12 (owner, 2027-01-01): what lets a row leave «До розбору», as far as the row and the money say. Synthetic data. */
const row = (over: Partial<StoredTransaction> = {}): StoredTransaction => ({
  id: "00000000-0000-4000-8000-000000000001",
  accountId: "00000000-0000-4000-8000-0000000000a1",
  subaccountId: "00000000-0000-4000-8000-0000000000b1",
  amount: Money.of("-30.00", "EUR"),
  date: "2026-12-20",
  counterparty: null,
  description: "SHOP 1",
  status: "posted",
  source: "imported",
  hidden: false,
  split: null,
  transfer: null,
  mergedInto: null,
  note: null,
  tagIds: [],
  oneOff: false,
  review: "queued",
  version: 1,
  createdAt: "2026-12-20T10:00:00.000Z",
  ...over,
});

const sizes = (...parts: [number, string][]) =>
  parts.flatMap(([n, value]) => Array.from({ length: n }, () => new Decimal(value)));

describe("BUD-12@PoC: «велика витрата» and the usual one", () => {
  it("BUD-12@PoC FR 17: the mean leaves out 10 % of the smallest and 10 % of the largest, whole rows only", () => {
    // 29 rows: floor(2.9) = 2 cut at each end.
    const usual = usualExpense(sizes([2, "0.01"], [25, "50"], [2, "100000"]));
    expect(usual?.count).toBe(25);
    expect(usual?.sum.toString()).toBe("1250");
  });

  it("BUD-12@PoC EC4: fewer than 20 expenses give no usual one", () => {
    expect(usualExpense(sizes([19, "50"]))).toBeNull();
    expect(usualExpense(sizes([20, "50"]))?.count).toBe(16);
  });

  it("BUD-12@PoC AC18: exactly 5× is large, a cent below is not, with no rounding of the mean", () => {
    // Mean of the kept 16: (15 × 10 + 10.01) / 16 = 10.000625.
    const usual = usualExpense(sizes([17, "10"], [3, "10.01"]))!;
    expect(usual.sum.toString()).toBe("160.01");
    expect(isLargeExpense(new Decimal("50.003125"), usual)).toBe(true);
    expect(isLargeExpense(new Decimal("50.003124"), usual)).toBe(false);
  });

  it("BUD-12@PoC AC16: only a shown, posted expense with nothing open may leave", () => {
    expect(mayLeaveQueue(row())).toBe(true);
    expect(mayLeaveQueue(row({ oneSided: { state: "dismissed", evidence: [] } }))).toBe(true);
    const stays: Partial<StoredTransaction>[] = [
      { amount: Money.of("30.00", "EUR") },
      { review: "confirmed" },
      { review: null },
      { hidden: true },
      { mergedInto: "00000000-0000-4000-8000-000000000002" },
      {
        transfer: { id: "t", outflowId: row().id, inflowId: "i", rate: null } as unknown as NonNullable<
          StoredTransaction["transfer"]
        >,
      },
      { oneSided: { state: "flagged", evidence: [] } },
      { oneSided: { state: "marked", evidence: [] } },
      { status: "pending" },
      { bankStatus: "processing" },
      { edited: { amount: Money.of("-29.00", "EUR"), date: null } },
      { split: { needsReview: true, parts: [] } as unknown as NonNullable<StoredTransaction["split"]> },
      { manualFields: ["amount"] },
    ];
    for (const over of stays) expect(mayLeaveQueue(row(over)), JSON.stringify(over)).toBe(false);
  });
});

const ID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

const expense = (n: number, amount: string) => ({
  id: ID(n),
  amount: Money.of(amount, "EUR"),
  date: "2026-12-01",
});

/** Fakes of the ports: a sample of 25 expenses of 50 EUR; «XXX» has no rate; 2 XXX of `UAH` are 1 EUR. */
function world(rows: StoredTransaction[], over: Partial<ReleaseDeps> = {}) {
  const counts = { samples: 0, conversions: 0 };
  const store = new Map(rows.map((r) => [r.id, r]));
  const audits: string[] = [];
  const deps: ReleaseDeps = {
    read: (_h, run) =>
      run({
        candidates: async () => [...store.values()].filter((r) => r.review === "queued"),
        expenses: async () => {
          counts.samples++;
          return Array.from({ length: 25 }, (_, i) => expense(1000 + i, "-50"));
        },
      }),
    inTx: (_h, run) =>
      run(
        {
          lock: async (_household: string, id: string) => store.get(id) ?? null,
          update: async (_household: string, next: StoredTransaction) => {
            store.set(next.id, next);
            return next;
          },
          enqueueHandOff: async (_household: string, handOff: { transactionId: string }) => {
            audits.push(handOff.transactionId);
          },
        } as unknown as Parameters<Parameters<ReleaseDeps["inTx"]>[1]>[0],
        { held: async () => new Set<string>() },
      ),
    today: async () => "2027-01-02",
    convert: async (amounts) => {
      counts.conversions++;
      return amounts.map(({ amount }) =>
        amount.currency === "EUR"
          ? amount
          : amount.currency === "UAH"
            ? Money.of(amount.amount.dividedBy(new Decimal("40")).toString(), "EUR")
            : null,
      );
    },
    regularPaid: async () => new Set<string>(),
    possibleSides: async () => new Set<string>(),
    proposedSides: async () => new Set<string>(),
    ...over,
  };
  const release = (ids = rows.map((r) => r.id)) =>
    releaseFromQueue(deps, "space", ids, async (locked) => new Set(locked));
  return { release, deps, store, audits, counts };
}

describe("BUD-12@PoC: taking rows out of the queue", () => {
  it("BUD-12@PoC EC5: another currency is judged at its rate; without a rate it does not count and the row stays", async () => {
    const rows = [
      row({ id: ID(1), amount: Money.of("-9999.99", "UAH") }),
      row({ id: ID(2), amount: Money.of("-10000", "UAH") }),
      row({ id: ID(3), amount: Money.of("-1", "PLN") }),
    ];
    const { release } = world(rows);
    expect((await release()).released).toEqual([ID(1)]);
  });

  it("BUD-12@PoC AC16: a side of a proposed transfer stays; the sample and the rates are read once a call", async () => {
    const rows = Array.from({ length: 25 }, (_, i) => row({ id: ID(i + 1) }));
    const sides = async () => new Set([ID(1)]);
    const { release, counts } = world(rows, { possibleSides: sides, proposedSides: sides });
    const out = await release();
    expect(out.released).toHaveLength(24);
    expect(out.released).not.toContain(ID(1));
    expect(counts).toEqual({ samples: 1, conversions: 1 });
  });

  it("BUD-12@PoC FR 17: a side of a proposed transfer is not part of the usual expense", async () => {
    const transfers = Array.from({ length: 6 }, (_, i) => expense(2000 + i, "-2000"));
    const sample = [...Array.from({ length: 25 }, (_, i) => expense(1000 + i, "-50")), ...transfers];
    const rows = [row({ amount: Money.of("-1000", "EUR") })];
    const { release } = world(rows, {
      read: (_h, run) => run({ candidates: async () => rows, expenses: async () => sample }),
      proposedSides: async (_h, ids) => new Set(transfers.map((t) => t.id).filter((id) => ids.includes(id))),
    });
    expect((await release()).released).toEqual([]);
  });

  it("BUD-12@PoC AC21: a second run finds nothing; a released row has no review state and one audit hand-off", async () => {
    const { release, store, audits } = world([row()]);
    await release();
    expect(store.get(row().id)).toMatchObject({ review: null, version: 2 });
    expect((await release()).released).toEqual([]);
    expect(audits).toEqual([row().id]);
  });

  it("BUD-12@PoC AC20: a row whose category or amount changed after it was read is left as it is", async () => {
    const rows = [row({ id: ID(1) }), row({ id: ID(2) })];
    const changed = world(rows, {
      proposedSides: async () => {
        changed.store.set(ID(2), row({ id: ID(2), amount: Money.of("-31.00", "EUR"), version: 2 }));
        return new Set<string>();
      },
    });
    expect((await changed.release()).released).toEqual([ID(1)]);
    // Module categorization: a row whose category is no longer the decided one.
    const other = world([row()]);
    const out = await releaseFromQueue(other.deps, "space", [row().id], async () => new Set<string>());
    expect(out.released).toEqual([]);
  });
});
