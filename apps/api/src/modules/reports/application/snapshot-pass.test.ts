import { describe, expect, it } from "vitest";
import { keyOf, type SnapshotKey, type SnapshotState } from "../domain/summary-snapshots.ts";
import { onDataChanged, readSnapshot, runPass, type SnapshotStore } from "./summary-snapshots.ts";

const T0 = new Date("2026-01-10T10:00:00Z");
const H = "space-a";
const key = (kind: SnapshotKey["kind"]): SnapshotKey => ({ householdId: H, kind });

/** A store that remembers the order of its calls and what it keeps (state and value). */
function recordingStore() {
  const rows = new Map<string, { state: SnapshotState; value: unknown }>();
  const log: string[] = [];
  const store: SnapshotStore = {
    load: async (k) => {
      log.push(`load:${k.kind}`);
      return rows.get(keyOf(k))?.state;
    },
    save: async (s, _loaded, value) => {
      log.push(`save:${s.key.kind}`);
      rows.set(keyOf(s.key), { state: s, value: value ?? rows.get(keyOf(s.key))?.value ?? null });
      return true;
    },
    value: async (k) => rows.get(keyOf(k)),
    stale: async () => [...rows.values()].map((r) => r.state).filter((s) => s.staleSince !== null),
  };
  return { store, rows, log };
}

describe("C11 part 2b: the pass, its budget and the order of its locks", () => {
  it("C11 part 2b lock order: the kinds of an event are marked in one fixed order whatever order the caller names them", async () => {
    const { store, log } = recordingStore();
    await onDataChanged(store, [key("report"), key("net-worth"), key("history")], () => T0);
    expect(log.filter((l) => l.startsWith("save:"))).toEqual([
      "save:history",
      "save:net-worth",
      "save:report",
    ]);
  });

  it("C11 part 2b lock order: the pass saves in the same order and only after every recomputation, so no row is locked while a calculator runs", async () => {
    const { store, log } = recordingStore();
    await onDataChanged(store, [key("net-worth"), key("history"), key("report")], () => T0);
    log.length = 0;
    await runPass(
      store,
      H,
      async (k) => {
        log.push(`compute:${k.kind}`);
        return { kind: k.kind };
      },
      () => new Date(T0.getTime() + 60_000),
    );
    const computes = log.filter((l) => l.startsWith("compute:")).length;
    const firstSave = log.findIndex((l) => l.startsWith("save:"));
    expect(computes).toBe(3);
    expect(log.slice(0, firstSave).filter((l) => l.startsWith("compute:"))).toHaveLength(3);
    expect(log.filter((l) => l.startsWith("save:"))).toEqual([
      "save:history",
      "save:net-worth",
      "save:report",
    ]);
  });

  it("C11 part 2b budget: a recomputation that outlives the budget fails, stays stale for the next pass and does not stop the others", async () => {
    const { store, rows } = recordingStore();
    await onDataChanged(store, [key("net-worth"), key("history")], () => T0);
    const failed = await runPass(
      store,
      H,
      (k) => (k.kind === "history" ? new Promise<never>(() => undefined) : Promise.resolve({ ok: true })),
      () => new Date(T0.getTime() + 60_000),
      25,
    );
    expect(failed).toEqual([keyOf(key("history"))]);
    expect(rows.get(keyOf(key("net-worth")))!.state.staleSince).toBeNull();
    expect(rows.get(keyOf(key("history")))!.state.staleSince).toEqual(T0);
  });

  it("C11 part 2b budget: the budget is one for the pass, so a key that starts after it ran out is not recomputed", async () => {
    const { store } = recordingStore();
    await onDataChanged(store, [key("history"), key("net-worth")], () => T0);
    const started: string[] = [];
    let clock = T0.getTime();
    const failed = await runPass(
      store,
      H,
      async (k) => {
        started.push(k.kind);
        clock += 100;
        return {};
      },
      () => new Date(clock),
      100,
    );
    expect(started).toEqual(["history"]);
    expect(failed).toEqual([keyOf(key("net-worth"))]);
  });

  it("C11 part 2b read: a read answers from the stored value and says whether a change is being applied", async () => {
    const { store } = recordingStore();
    expect(await readSnapshot(store, key("net-worth"))).toMatchObject({ available: false, value: null });
    await onDataChanged(store, [key("net-worth")], () => T0);
    await runPass(
      store,
      H,
      async () => ({ total: "5.00" }),
      () => new Date(T0.getTime() + 60_000),
    );
    expect(await readSnapshot(store, key("net-worth"))).toMatchObject({
      available: true,
      stale: false,
      value: { total: "5.00" },
    });
    await onDataChanged(store, [key("net-worth")], () => new Date(T0.getTime() + 120_000));
    expect(await readSnapshot(store, key("net-worth"))).toMatchObject({
      available: true,
      stale: true,
      value: { total: "5.00" },
    });
  });
});
