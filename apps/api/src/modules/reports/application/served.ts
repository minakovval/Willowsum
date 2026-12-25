import type { SnapshotKey } from "../domain/summary-snapshots.ts";
import { valueDate } from "./calculators.ts";
import { readSnapshot, type SnapshotStore } from "./summary-snapshots.ts";

/**
 * A snapshot as a reader of «today» gets it: a value computed for an earlier day is not served as today's — it reads as
 * not available and stale until recomputed.
 */
export async function readSnapshotOn(store: SnapshotStore, key: SnapshotKey, today: string) {
  const read = await readSnapshot(store, key);
  const computedFor = valueDate(read.value);
  if (computedFor === undefined || computedFor === today) return read;
  return { ...read, available: false, stale: true, value: null };
}
