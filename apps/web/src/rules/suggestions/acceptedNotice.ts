import { useSyncExternalStore } from "react";
import type { Accepted } from "./api.ts";

/**
 * BUD-21@main-flows FR 11, AC13, AC14: what the acceptance tells the page it returns to — «Готово» of the import or the
 * tab «Правила». The page of rules fills it in just before it navigates; the toast host of the app shows it there, with
 * «Відмінити» (the undo of the whole acceptance). One notice at a time; a new acceptance replaces the older one.
 */
export type AcceptedNotice = Pick<Accepted, "acceptanceId" | "summary" | "undoUntil" | "run" | "transfers">;

let current: { readonly notice: AcceptedNotice; readonly serial: number } | null = null;
let serial = 0;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

export const announceAccepted = (notice: AcceptedNotice | null): void => {
  current = notice ? { notice, serial: ++serial } : null;
  emit();
};
/** The notice to show, with a serial that changes with every acceptance (a new one starts its toast afresh). */
export const useAcceptedNotice = (): { readonly notice: AcceptedNotice; readonly serial: number } | null =>
  useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => current,
    () => null,
  );

/** The window event the undo raises: the pages that show what the rules decided read again. */
export const RULES_CHANGED = "ws:rules-changed";
