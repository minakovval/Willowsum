import { describe, expect, it } from "vitest";
import type { StoredApplication } from "./applications.ts";
import { BatchNotFoundError, BatchStateErrorFor, type Batch, type BatchHandOff } from "./batches.ts";
import { pairAndRecord, rerunPairing, type PairingPorts, type PairingTx } from "./pairing.ts";

/**
 * IMP-03@PoC FR 16, AC12 (the application layer; the routes on PostgreSQL: test/imp03-pairing-failure.it.test.ts): the
 * outcome of the pairing after an apply recorded on the batch — a failure, a success after one, a batch rolled back
 * meanwhile, a failure to record — and «Шукати пари знову» only for an applied batch of the space. Synthetic ids only.
 */
const NOW = new Date("2026-10-20T10:00:00Z");
const BATCH = "0b5d2f8e-1c2a-4b7e-9a51-3f0d6c7e8a90";
const ACTOR = "7a1c3e5f-2b4d-4c6e-8f0a-1b2c3d4e5f60";
let ids = 0;
const deps = { now: () => NOW, newId: () => `change-${++ids}` };

function space(
  opts: { state?: Batch["state"]; failedAt?: Date | null; inProgress?: boolean; none?: boolean } = {},
) {
  const batch: Batch = {
    id: BATCH,
    householdId: "h",
    name: null,
    state: opts.state ?? "applied",
    createdBy: ACTOR,
    version: 3,
    createdAt: NOW,
    lastActionAt: NOW,
  };
  let application: StoredApplication = {
    batchId: BATCH,
    result: { counts: { import: 1 } },
    appliedBy: ACTOR,
    appliedAt: NOW,
    inProgress: opts.inProgress ?? false,
    attemptId: BATCH,
    pairingFailedAt: opts.failedAt ?? null,
  };
  const handOffs: BatchHandOff[] = [];
  const recorded: (Date | null)[] = [];
  const tx: PairingTx = {
    lockBatch: async () => (opts.none ? null : batch),
    application: async () => (opts.none ? null : application),
    recordPairing: async (_id, at) => {
      recorded.push(at);
      application = { ...application, pairingFailedAt: at };
    },
    enqueueHandOff: async (h) => {
      handOffs.push(h);
    },
  };
  return { tx, handOffs, recorded, current: () => application };
}

const ports = (
  tx: PairingTx,
  pair: () => Promise<unknown>,
  extra: Partial<PairingPorts> = {},
): PairingPorts => ({
  run: (work) => work(tx),
  pair,
  ...extra,
});
const ok = async () => 0;
const broken = async () => {
  throw new Error("pairing down");
};

describe("IMP-03@PoC FR 16: the outcome of the pairing after the apply is recorded on the batch", () => {
  it("IMP-03@PoC FR 16: a failure — recorded at now on the batch's apply, one audit change «pairing → failed» by the actor, its class given to the log", async () => {
    const s = space();
    const logged: unknown[] = [];
    const { result, handOffs } = await pairAndRecord(
      deps,
      ports(s.tx, broken, { failed: (e) => logged.push(e) }),
      ACTOR,
      BATCH,
    );
    expect(result).toEqual({ failed: true });
    expect(s.recorded).toEqual([NOW]);
    expect(handOffs).toEqual(s.handOffs);
    expect(handOffs).toMatchObject([
      {
        entityId: BATCH,
        actorAccountId: ACTOR,
        action: "update",
        changes: [{ field: "pairing", before: null, after: "failed" }],
      },
    ]);
    expect(logged).toHaveLength(1);
  });

  it("IMP-03@PoC FR 16: a success with no failure before — nothing recorded, no audit change", async () => {
    const s = space();
    expect((await pairAndRecord(deps, ports(s.tx, ok), ACTOR, BATCH)).result).toEqual({ failed: false });
    expect(s.recorded).toEqual([]);
    expect(s.handOffs).toEqual([]);
  });

  it("IMP-03@PoC FR 16: a success after a recorded failure — cleared, audit change «failed → done»", async () => {
    const s = space({ failedAt: new Date("2026-10-19T08:00:00Z") });
    await pairAndRecord(deps, ports(s.tx, ok), ACTOR, BATCH);
    expect(s.current().pairingFailedAt).toBeNull();
    expect(s.handOffs).toMatchObject([{ changes: [{ field: "pairing", before: "failed", after: "done" }] }]);
  });

  it("IMP-03@PoC FR 16: a batch rolled back or gone meanwhile — the failure is not recorded on it", async () => {
    for (const s of [space({ state: "rolled-back" }), space({ none: true }), space({ inProgress: true })]) {
      const { result } = await pairAndRecord(deps, ports(s.tx, broken), ACTOR, BATCH);
      expect(result).toEqual({ failed: true });
      expect(s.recorded).toEqual([]);
      expect(s.handOffs).toEqual([]);
    }
  });

  it("IMP-03@PoC FR 16: after the apply, a failure to record the outcome is given to `unrecorded` and the call resolves (the apply's answer stands)", async () => {
    const s = space();
    const failing: PairingTx = {
      ...s.tx,
      recordPairing: async () => {
        throw new Error("database down");
      },
    };
    const unrecorded: unknown[] = [];
    const { result, handOffs } = await pairAndRecord(
      deps,
      ports(failing, broken, { unrecorded: (e) => unrecorded.push(e) }),
      ACTOR,
      BATCH,
    );
    expect(result).toEqual({ failed: true });
    expect(handOffs).toEqual([]);
    expect(unrecorded).toHaveLength(1);
  });
});

describe("IMP-03@PoC AC12: «Шукати пари знову» for the batch", () => {
  it("IMP-03@PoC AC12: an applied batch with a recorded failure — the pairing runs again and the failure is cleared", async () => {
    const s = space({ failedAt: NOW });
    let runs = 0;
    const { result } = await rerunPairing(
      deps,
      ports(s.tx, async () => {
        runs++;
      }),
      ACTOR,
      BATCH,
    );
    expect(result).toEqual({ failed: false });
    expect(runs).toBe(1);
    expect(s.current().pairingFailedAt).toBeNull();
  });

  it("IMP-03@PoC AC12: no batch of the space — `BatchNotFoundError`; not applied, applying or rolled back — `BatchStateErrorFor`; the pairing never runs", async () => {
    let runs = 0;
    const pair = async () => {
      runs++;
    };
    await expect(
      rerunPairing(deps, ports(space({ none: true }).tx, pair), ACTOR, BATCH),
    ).rejects.toBeInstanceOf(BatchNotFoundError);
    for (const s of [
      space({ state: "parsed" }),
      space({ inProgress: true }),
      space({ state: "rolled-back" }),
    ])
      await expect(rerunPairing(deps, ports(s.tx, pair), ACTOR, BATCH)).rejects.toBeInstanceOf(
        BatchStateErrorFor,
      );
    expect(runs).toBe(0);
  });

  it("IMP-03@PoC AC12: a failure to record the search's outcome is thrown (the route answers it), not swallowed", async () => {
    const s = space();
    const failing: PairingTx = {
      ...s.tx,
      recordPairing: async () => {
        throw new Error("database down");
      },
    };
    await expect(rerunPairing(deps, ports(failing, broken), ACTOR, BATCH)).rejects.toThrow("database down");
  });
});
