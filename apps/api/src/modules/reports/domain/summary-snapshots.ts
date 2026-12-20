// ARC-10@accounts FR2: heavy summaries (net worth on a date, history, reports) are read from precomputed snapshots that
// an event marks stale and a job recomputes within 5 minutes. Pure rules over an injected clock; storage is a port.

/** The summaries kept as snapshots. */
export type SnapshotKind = "net-worth" | "history" | "report";

/** A recomputed snapshot is never older than this after the change that made it stale (ARC-10 FR2). */
export const SNAPSHOT_DEADLINE_MS = 5 * 60_000;
/** The job passes every minute; a change waits at most one pass and the recomputation gets the rest of the deadline. */
export const SNAPSHOT_PASS_MS = 60_000;
/** The longest a recomputation may take so that pass + recomputation stay inside the deadline. */
export const SNAPSHOT_RECOMPUTE_BUDGET_MS = SNAPSHOT_DEADLINE_MS - SNAPSHOT_PASS_MS;

export interface SnapshotKey {
  readonly householdId: string;
  readonly kind: SnapshotKind;
}

export interface SnapshotState {
  readonly key: SnapshotKey;
  /** When the first change since the last recomputation arrived; null while the snapshot is current. */
  readonly staleSince: Date | null;
  /** The latest change; tells a recomputation whether a change arrived while it ran. */
  readonly changedAt: Date | null;
  readonly computedAt: Date | null;
}

export const keyOf = (key: SnapshotKey): string => `${key.householdId}:${key.kind}`;

/** A change event: many events for one key before a pass keep the first time, so they cost one recomputation. */
export function markStale(state: SnapshotState | undefined, key: SnapshotKey, at: Date): SnapshotState {
  const base = state ?? { key, staleSince: null, changedAt: null, computedAt: null };
  // Events may arrive out of order: the first change and the latest change are kept whatever the order.
  const staleSince = base.staleSince === null || at < base.staleSince ? at : base.staleSince;
  const changedAt = base.changedAt === null || at > base.changedAt ? at : base.changedAt;
  return { ...base, staleSince, changedAt };
}

/** The moment by which the snapshot must be current again; null while it is current. */
export function dueBy(state: SnapshotState): Date | null {
  return state.staleSince === null ? null : new Date(state.staleSince.getTime() + SNAPSHOT_DEADLINE_MS);
}

/** Keys a pass recomputes now: every stale one, the nearest deadline first (a stale key is never skipped). */
export function planPass(states: readonly SnapshotState[]): SnapshotKey[] {
  return states
    .filter((s) => s.staleSince !== null)
    .sort((a, b) => a.staleSince!.getTime() - b.staleSince!.getTime())
    .map((s) => s.key);
}

/**
 * The state after a recomputation that began at `startedAt` and finished at `finishedAt`. A change that arrived while
 * it ran (`changedAt` later than `startedAt`) is not covered by it: the key stays stale. Only the latest change is
 * kept, so the first missed one is not known; `startedAt` is no later than it, which keeps the 5-minute deadline.
 */
export function afterRecompute(state: SnapshotState, startedAt: Date, finishedAt: Date): SnapshotState {
  const missed = state.changedAt !== null && state.changedAt > startedAt;
  return {
    key: state.key,
    staleSince: missed ? startedAt : null,
    changedAt: missed ? state.changedAt : null,
    computedAt: finishedAt,
  };
}

/** The job that recomputes a household's stale snapshots: one per stale period, a pass after its first change. */
export interface RefreshPlan {
  /** The job's dedupe key: one job per stale period, however many events came in it. */
  readonly key: string;
  readonly runAfter: Date;
}

/** The refresh a household needs now; null while every snapshot is current. */
export function planRefresh(states: readonly SnapshotState[]): RefreshPlan | null {
  const first = planPass(states)[0];
  if (first === undefined) return null;
  const since = states.find((s) => keyOf(s.key) === keyOf(first))!.staleSince!;
  return { key: `refresh:${since.getTime()}`, runAfter: new Date(since.getTime() + SNAPSHOT_PASS_MS) };
}

/** A read answers from the snapshot; `stale` tells the caller the value is older than a change that is being applied. */
export function readState(state: SnapshotState | undefined): { available: boolean; stale: boolean } {
  return { available: state?.computedAt != null, stale: state?.staleSince != null };
}
