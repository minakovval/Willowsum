import { describe, expect, it } from "vitest";
import {
  SNAPSHOT_DEADLINE_MS,
  SNAPSHOT_PASS_MS,
  SNAPSHOT_RECOMPUTE_BUDGET_MS,
  dueBy,
  keyOf,
  readState,
  type SnapshotKey,
  type SnapshotState,
} from "../domain/summary-snapshots.ts";
import { onDataChanged, runPass, type SnapshotStore } from "./summary-snapshots.ts";

const T0 = new Date("2026-01-10T10:00:00Z");
const at = (ms: number): Date => new Date(T0.getTime() + ms);
const net: SnapshotKey = { householdId: "space-a", kind: "net-worth" };
const history: SnapshotKey = { householdId: "space-a", kind: "history" };
const otherSpace: SnapshotKey = { householdId: "space-b", kind: "net-worth" };

function memoryStore(): SnapshotStore & { rows: Map<string, SnapshotState> } {
  const rows = new Map<string, SnapshotState>();
  return {
    rows,
    load: async (k) => rows.get(keyOf(k)),
    save: async (s) => void rows.set(keyOf(s.key), s),
    stale: async () => [...rows.values()].filter((s) => s.staleSince !== null),
  };
}

describe("C11 part 1, snapshot rules (behaviour of ARC-10 item 2 lands in part 2)", () => {
  it("C11 part 1 snapshot rules: a change marks the snapshot stale and the deadline is 5 minutes after the first change", async () => {
    const store = memoryStore();
    await onDataChanged(store, [net], () => T0);
    await onDataChanged(store, [net], () => at(90_000));
    const state = store.rows.get(keyOf(net))!;
    expect(state.staleSince).toEqual(T0);
    expect(dueBy(state)).toEqual(at(SNAPSHOT_DEADLINE_MS));
    expect(readState(state)).toEqual({ available: false, stale: true });
  });

  it("C11 part 1 snapshot rules: the next job pass recomputes it once, however many events came, and it is current", async () => {
    const store = memoryStore();
    const done: string[] = [];
    for (let i = 0; i < 5; i += 1) await onDataChanged(store, [net], () => at(i * 1000));
    const failed = await runPass(
      store,
      async (k) => void done.push(keyOf(k)),
      () => at(SNAPSHOT_PASS_MS),
    );
    expect(failed).toEqual([]);
    expect(done).toEqual([keyOf(net)]);
    const state = store.rows.get(keyOf(net))!;
    expect(state).toMatchObject({ staleSince: null, computedAt: at(SNAPSHOT_PASS_MS) });
    expect(readState(state)).toEqual({ available: true, stale: false });
  });

  it("C11 part 1 snapshot rules: a change that arrives during a recomputation keeps the snapshot stale for the next pass", async () => {
    const store = memoryStore();
    await onDataChanged(store, [net], () => T0);
    let clock = at(SNAPSHOT_PASS_MS);
    await runPass(
      store,
      async () => {
        clock = at(SNAPSHOT_PASS_MS + 5000);
        await onDataChanged(store, [net], () => clock);
      },
      () => clock,
    );
    expect(store.rows.get(keyOf(net))!.staleSince).toEqual(at(SNAPSHOT_PASS_MS));
    const done: string[] = [];
    await runPass(
      store,
      async (k) => void done.push(keyOf(k)),
      () => at(2 * SNAPSHOT_PASS_MS),
    );
    expect(done).toEqual([keyOf(net)]);
    expect(store.rows.get(keyOf(net))!.staleSince).toBeNull();
  });

  it("C11 part 1 snapshot rules: a failed recomputation stays stale and does not stop the other snapshots", async () => {
    const store = memoryStore();
    await onDataChanged(store, [net, history, otherSpace], () => T0);
    const failed = await runPass(
      store,
      async (k) => {
        if (k.kind === "history") throw new Error("boom");
      },
      () => at(SNAPSHOT_PASS_MS),
    );
    expect(failed).toEqual([keyOf(history)]);
    expect(store.rows.get(keyOf(history))!.staleSince).toEqual(T0);
    expect(store.rows.get(keyOf(net))!.staleSince).toBeNull();
    expect(store.rows.get(keyOf(otherSpace))!.staleSince).toBeNull();
  });

  it("C11 part 1 snapshot rules: one space's change leaves another space's snapshot current", async () => {
    const store = memoryStore();
    await onDataChanged(store, [net], () => T0);
    expect(await store.load(otherSpace)).toBeUndefined();
    expect(readState(await store.load(otherSpace))).toEqual({ available: false, stale: false });
  });

  it("C11 part 1 snapshot rules: of several changes during a recomputation the deadline follows the first, not the last", async () => {
    const store = memoryStore();
    await onDataChanged(store, [net], () => T0);
    let clock = at(SNAPSHOT_PASS_MS);
    await runPass(
      store,
      async () => {
        clock = at(SNAPSHOT_PASS_MS + 1000);
        await onDataChanged(store, [net], () => clock);
        clock = at(SNAPSHOT_PASS_MS + 59_000);
        await onDataChanged(store, [net], () => clock);
      },
      () => clock,
    );
    const due = dueBy(store.rows.get(keyOf(net))!)!;
    expect(due.getTime()).toBeLessThanOrEqual(at(SNAPSHOT_PASS_MS + 1000 + SNAPSHOT_DEADLINE_MS).getTime());
  });

  it("C11 part 1 snapshot rules: pass interval plus the recomputation budget fit the 5-minute deadline", () => {
    expect(SNAPSHOT_PASS_MS + SNAPSHOT_RECOMPUTE_BUDGET_MS).toBe(SNAPSHOT_DEADLINE_MS);
  });
});
