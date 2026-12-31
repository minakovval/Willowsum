import { useEffect, useSyncExternalStore } from "react";
import type { ApiClient } from "@willowsum/api-contract";
import { outcome, useAuthApi } from "../auth/api.ts";

/**
 * BUD-12@PoC FR 2, AC9: the number of «До розбору» — on «Транзакції» of the side menu (none when the queue is empty)
 * and on the tab «До розбору · N». One value for both, so an action in the queue changes them together (AC2: the tab
 * shows «До розбору · 11» right after «Підтвердити»). `null` — not read yet, or the read failed (the function is off):
 * the tab then shows its name only and the menu no number.
 */
let count: number | null = null;
/** FR 15: the money still to review in the currency of the space (`null`: none could be converted, or not read). */
export interface ReviewSum {
  readonly amount: string;
  readonly currency: string;
}
let sum: ReviewSum | null = null;
/** FIN-03@main-flows FR 12: the doubtful pairs of «Можливий дубль» that wait in «До розбору» beside the transactions. */
let doubtful = 0;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

export function setReviewCount(next: number | null): void {
  if (next === null) doubtful = 0; // signed out
  if (next === count) return;
  count = next;
  emit();
}

/** Reads the number again from the server (after an action in the queue). */
export async function refreshReviewCount(api: ApiClient): Promise<number | null> {
  const [o, pairs] = await Promise.all([
    outcome(api.GET("/v1/transaction-review")),
    outcome(api.GET("/v1/duplicate-proposals")),
  ]);
  const waiting = pairs.ok ? pairs.data.count : 0;
  if (waiting !== doubtful) {
    doubtful = waiting;
    emit();
  }
  const total = o.ok ? (o.data.unreviewed?.total ?? null) : null;
  if (total?.amount !== sum?.amount || total?.currency !== sum?.currency) {
    sum = total;
    emit();
  }
  setReviewCount(o.ok ? o.data.count : null);
  return o.ok ? o.data.count : null;
}

/** For tests: forget the number. */
export function resetReviewCount(): void {
  count = null;
  sum = null;
  doubtful = 0;
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

/** The doubtful pairs read with the number (0 while the function is off or the read failed). */
export function useDoubtfulCount(): number {
  return useSyncExternalStore(subscribe, () => doubtful);
}

/** FR 15: «лишилось N на <сума>» — the sum read with the number; `null` while there is none. */
export function useReviewSum(): ReviewSum | null {
  return useSyncExternalStore(subscribe, () => sum);
}

/** The number, read once when the screen that shows it opens (`enabled`). */
export function useReviewCount(enabled = true): number | null {
  const api = useAuthApi();
  useEffect(() => {
    if (enabled) void refreshReviewCount(api);
  }, [api, enabled]);
  return useSyncExternalStore(subscribe, () => count);
}

/** Everything that waits in «До розбору»: the queued transactions and the doubtful pairs (the menu and the tab). */
export function useReviewWaiting(enabled = true): number | null {
  const queued = useReviewCount(enabled);
  const pairs = useDoubtfulCount();
  return queued === null ? null : queued + pairs;
}
