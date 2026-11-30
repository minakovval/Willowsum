import { describe, expect, it } from "vitest";
import type { HoldDeps } from "./holds.ts";
import { releaseRolledBackPairs, type PairReleaseTx } from "./pair-release.ts";
import type { RefundCarry, RefundDeps } from "./refunds.ts";

/**
 * IMP-16@PoC FR 6 with IMP-03@PoC FR 10, FR 11: the rollback of an import batch takes apart the refund and hold pairs
 * the batch's rolled-back transactions are in, as it takes apart a transfer. Against stores in memory; synthetic ids.
 */
const H = "00000000-0000-4000-8000-0000000000aa";
const ACTOR = "00000000-0000-4000-8000-0000000000c1";
const BATCH = "00000000-0000-4000-8000-0000000000b0";
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

interface Setup {
  holds?: [number, number][];
  refunds?: [number, number, RefundCarry | null][];
  /** Ids the category restore refuses (changed since the pair). */
  auditFails?: boolean;
  /** The audit write fails from its nth call on (1 — the first); with `failFrom` set, it works again after `heal()`. */
  failFrom?: number;
}

function world(setup: Setup = {}) {
  const holds = new Map((setup.holds ?? []).map(([h, c]) => [id(h), id(c)]));
  const refunds = new Map(
    (setup.refunds ?? []).map(([r, p, carry]) => [id(r), { purchaseId: id(p), carry }]),
  );
  const log: string[] = [];
  const audits: { type: string; entityId: string; action: string; changes: Record<string, string | null> }[] =
    [];
  const holdDeps = {
    settlement: {
      hide: async (_h: string, _a: string, holdId: string) => (log.push(`hide:${holdId}`), true),
      show: async (_h: string, _a: string, holdId: string) => (log.push(`show:${holdId}`), true),
    },
  };
  let calls = 0;
  let healed = false;
  const audit = {
    record: async (
      _h: string,
      e: {
        entity: { type: string; id: string };
        action: string;
        actor: { id: string };
        changes: { field: string; after: string | null; before: string | null }[];
      },
    ) => {
      calls += 1;
      if (setup.auditFails || (setup.failFrom !== undefined && !healed && calls >= setup.failFrom))
        throw new Error("audit down");
      expect(e.actor.id).toBe(ACTOR);
      audits.push({
        type: e.entity.type,
        entityId: e.entity.id,
        action: e.action,
        changes: Object.fromEntries(e.changes.map((c) => [c.field, c.after ?? c.before])),
      });
    },
  };
  const deps = {
    holds: { ...holdDeps, audit, sides: {} } as unknown as HoldDeps,
    refunds: {
      audit,
      sides: {},
      categories: {
        carry: async () => null,
        restore: async (_h: string, _a: string, refundId: string) => (log.push(`restore:${refundId}`), true),
      },
    } as unknown as RefundDeps,
  };
  const tx: PairReleaseTx = {
    lockPairing: async () => void log.push("lock"),
    pairsWith: async (_h, ids) => ({
      holds: [...holds]
        .filter(([h, c]) => ids.includes(h) || ids.includes(c))
        .map(([holdId, chargeId]) => ({ holdId, chargeId })),
      refunds: [...refunds]
        .filter(([r, p]) => ids.includes(r) || ids.includes(p.purchaseId))
        .map(([refundId, p]) => ({ refundId, purchaseId: p.purchaseId })),
    }),
    hold: {
      take: async (_h: string, holdId: string) => {
        const chargeId = holds.get(holdId);
        if (!chargeId) return null;
        holds.delete(holdId);
        return { chargeId };
      },
    } as never,
    refund: {
      take: async (_h: string, refundId: string) => {
        const r = refunds.get(refundId);
        if (!r) return null;
        refunds.delete(refundId);
        return r;
      },
    } as never,
  };
  // One database transaction as the module's own: what the pair's row did comes back when the work throws (the hold's
  // show and the audit entry are other modules', never undone by it).
  const inTransaction = async <T>(work: (t: PairReleaseTx) => Promise<T>): Promise<T> => {
    const before = { holds: new Map(holds), refunds: new Map(refunds) };
    try {
      return await work(tx);
    } catch (error) {
      holds.clear();
      before.holds.forEach((v, k) => holds.set(k, v));
      refunds.clear();
      before.refunds.forEach((v, k) => refunds.set(k, v));
      throw error;
    }
  };
  const run = (rolledBack: number[]) =>
    releaseRolledBackPairs(
      deps,
      inTransaction,
      { householdId: H, accountId: ACTOR },
      BATCH,
      rolledBack.map(id),
    );
  return { holds, refunds, log, audits, run, heal: () => void (healed = true) };
}

const carry: RefundCarry = { carriedVersion: 2, before: { categoryId: id(500), source: "rule" } };

describe("IMP-16@PoC FR 6, IMP-03@PoC FR 11: a hold pair whose side is rolled back", () => {
  it("IMP-16@PoC FR 6: the charge is rolled back, the hold is from another batch or manual — the pair is removed and the hold shown again", async () => {
    const w = world({ holds: [[1, 2]] });
    expect(await w.run([2])).toEqual({ holdPairs: 1, refundPairs: 0 });
    expect(w.holds.size).toBe(0);
    expect(w.log).toEqual(["lock", `show:${id(1)}`]);
    expect(w.audits).toEqual([
      {
        type: "transfer-matching.hold-pair",
        entityId: id(1),
        action: "delete",
        changes: { chargeId: id(2), rolledBackBatch: BATCH },
      },
    ]);
  });

  it("IMP-16@PoC FR 6: the hold is rolled back, the charge stays — the pair is removed, the rolled-back hold is not shown", async () => {
    const w = world({ holds: [[1, 2]] });
    await w.run([1]);
    expect(w.holds.size).toBe(0);
    expect(w.log).toEqual(["lock"]);
    expect(w.audits).toHaveLength(1);
  });

  it("IMP-16@PoC FR 6: both sides are in the batch — the pair is removed once, nothing is shown", async () => {
    const w = world({ holds: [[1, 2]] });
    expect(await w.run([1, 2])).toEqual({ holdPairs: 1, refundPairs: 0 });
    expect(w.log).toEqual(["lock"]);
    expect(w.audits).toHaveLength(1);
  });

  it("IMP-16@PoC FR 6: a pair of other transactions is not touched, and a repeat does nothing and writes no audit entry", async () => {
    const w = world({
      holds: [
        [1, 2],
        [3, 4],
      ],
    });
    await w.run([2]);
    expect([...w.holds]).toEqual([[id(3), id(4)]]);
    const audits = w.audits.length;
    expect(await w.run([2])).toEqual({ holdPairs: 0, refundPairs: 0 });
    expect(w.audits).toHaveLength(audits);
    expect(w.log.filter((l) => l.startsWith("show:"))).toEqual([`show:${id(1)}`]);
  });

  it("IMP-16@PoC FR 6: a failed audit entry shows nothing: the hold is hidden again and the error goes up (the pair row comes back with the transaction)", async () => {
    const w = world({ holds: [[1, 2]], auditFails: true });
    await expect(w.run([2])).rejects.toThrow("audit down");
    expect(w.log).toEqual(["lock", `show:${id(1)}`, `hide:${id(1)}`]);
    expect(w.holds.size).toBe(1);
  });

  it("IMP-16@PoC FR 6: two pairs, the audit fails on the second — the first is removed with its one audit entry, the second stays; the retry takes the rest, two entries in all", async () => {
    const w = world({
      holds: [
        [1, 2],
        [3, 4],
      ],
      failFrom: 2,
    });
    await expect(w.run([2, 4])).rejects.toThrow("audit down");
    // The first pair is done in its own transaction: removed, its hold shown, its entry written once.
    expect([...w.holds]).toEqual([[id(3), id(4)]]);
    expect(w.audits.map((a) => a.entityId)).toEqual([id(1)]);
    // The second pair's hold is hidden again: shown is never left with a pair.
    expect(w.log).toEqual(["lock", `show:${id(1)}`, "lock", `show:${id(3)}`, `hide:${id(3)}`]);
    w.heal();
    expect(await w.run([2, 4])).toEqual({ holdPairs: 1, refundPairs: 0 });
    expect(w.holds.size).toBe(0);
    expect(w.audits.map((a) => `${a.action}:${a.entityId}`)).toEqual([`delete:${id(1)}`, `delete:${id(3)}`]);
  });
});

describe("IMP-16@PoC FR 6, IMP-03@PoC FR 10: a refund pair whose side is rolled back", () => {
  it("IMP-16@PoC FR 6: the purchase is rolled back, the refund stays — the pair is removed and the refund's earlier category goes back", async () => {
    const w = world({ refunds: [[2, 1, carry]] });
    expect(await w.run([1])).toEqual({ holdPairs: 0, refundPairs: 1 });
    expect(w.refunds.size).toBe(0);
    expect(w.log).toEqual(["lock", `restore:${id(2)}`]);
    expect(w.audits).toEqual([
      {
        type: "transfer-matching.refund-pair",
        entityId: id(2),
        action: "delete",
        changes: { purchaseId: id(1), categoryChanged: "true", rolledBackBatch: BATCH },
      },
    ]);
  });

  it("IMP-16@PoC FR 6: the refund is rolled back — the pair is removed, its category is not touched", async () => {
    const w = world({ refunds: [[2, 1, carry]] });
    await w.run([2]);
    expect(w.refunds.size).toBe(0);
    expect(w.log).toEqual(["lock"]);
    expect(w.audits[0]?.changes).toMatchObject({ categoryChanged: "false" });
  });

  it("IMP-16@PoC FR 6: both sides in the batch — one removal, one audit entry, no category change", async () => {
    const w = world({ refunds: [[2, 1, carry]] });
    expect(await w.run([1, 2])).toEqual({ holdPairs: 0, refundPairs: 1 });
    expect(w.log).toEqual(["lock"]);
    expect(w.audits).toHaveLength(1);
  });

  it("IMP-16@PoC FR 6: no rolled-back transaction — nothing is read or locked", async () => {
    const w = world({ refunds: [[2, 1, carry]], holds: [[3, 4]] });
    expect(await w.run([])).toEqual({ holdPairs: 0, refundPairs: 0 });
    expect(w.log).toEqual([]);
    expect([w.refunds.size, w.holds.size]).toEqual([1, 1]);
  });
});
