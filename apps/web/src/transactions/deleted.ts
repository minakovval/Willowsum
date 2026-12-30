import { useSyncExternalStore } from "react";
import type { ApiClient } from "@willowsum/api-contract";
import { outcome } from "../auth/api.ts";

/**
 * DS-03@PoC AC10: after «Видалити» of a transaction entered by hand the list shows a toast with «Відмінити». The card
 * (a page or the side panel) and the list are different components, so the fact «this one was just deleted» travels
 * through this one-slot store; the list shows it and clears it. An imported one is hidden, not deleted:
 * `restorableUntil` is null and there is nothing to announce.
 */
export interface DeletedTransaction {
  readonly id: string;
  /** The server's end of the window (ISO), after which «Відмінити» answers 404. */
  readonly restorableUntil: string;
}

let current: DeletedTransaction | null = null;
/** Counts the announced deletes: the answer of an earlier «Відмінити» is stale once a newer delete is announced. */
let seq = 0;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

/** The answer of `DELETE /v1/transactions/{id}`: the toast is announced only for a restorable delete. */
export function announceDeleted(id: string, answer: unknown): void {
  const until = (answer as { restorableUntil?: unknown } | null)?.restorableUntil;
  if (typeof until !== "string") return;
  current = { id, restorableUntil: until };
  seq += 1;
  emit();
}

export function clearDeleted(): void {
  if (current === null) return;
  current = null;
  emit();
}

export function useDeletedSeq(): number {
  return useSyncExternalStore(
    subscribe,
    () => seq,
    () => 0,
  );
}

function subscribe(l: () => void) {
  listeners.add(l);
  return () => listeners.delete(l);
}

export function useDeleted(): DeletedTransaction | null {
  return useSyncExternalStore(
    subscribe,
    () => current,
    () => null,
  );
}

/** Counts the restored transactions: what shows them reads again. */
let restored = 0;

export function announceRestored(): void {
  restored += 1;
  emit();
}

export function useRestoredCount(): number {
  return useSyncExternalStore(
    subscribe,
    () => restored,
    () => 0,
  );
}

/** `POST /v1/transactions/{id}/restore` — «Відмінити» (the server is DS-03@PoC AC10, #1091). */
export const restoreTransaction = (api: ApiClient, transactionId: string) =>
  outcome(api.POST("/v1/transactions/{transactionId}/restore", { params: { path: { transactionId } } }));
