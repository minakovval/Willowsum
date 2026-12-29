import { useEffect } from "react";
import type { Outcome } from "../auth/api.ts";

/**
 * ENG-08@engine FR 16: the space left the new engine while a draft it read is not applied. A write is then refused with
 * the issue «read-again»; the step reads itself again and shows the panel «Прочитайте файл ще раз».
 */
export const isReadAgain = (o: Outcome<unknown>): boolean =>
  !o.ok && o.kind === "problem" && (o.problem.errors ?? []).some((e) => e.issue === "read-again");

type Listener = (batchId: string) => void;
const listeners = new Set<Listener>();

/** Tells the steps of the batch that its files have to be read again. */
export function tellReadAgain(batchId: string): void {
  for (const l of listeners) l(batchId);
}

/** A write of the batch refused with «read-again» tells the steps; the outcome passes through. */
export async function noteReadAgain<T>(batchId: string, request: Promise<Outcome<T>>): Promise<Outcome<T>> {
  const o = await request;
  if (isReadAgain(o)) tellReadAgain(batchId);
  return o;
}

/** `reload` runs when a write is refused with «read-again» or a reading of the batch is gone for that reason. */
export function useOnReadAgain(batchId: string, reload: () => void): void {
  useEffect(() => {
    const listener: Listener = (id) => {
      if (id === batchId) reload();
    };
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }, [batchId, reload]);
}
