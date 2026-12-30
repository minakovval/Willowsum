import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { useBeforeUnload } from "@willowsum/ui";
import { guardLeaving } from "./origin.ts";
import { canonicalPath } from "./routes.ts";
import { pathFromHash } from "./useHashPath.ts";

/** What waits for the person's answer: a close of the form, or a navigation already on its way. */
export interface Pending {
  readonly go: () => void;
  readonly navigation: boolean;
}

/**
 * CMP-21@ds FR 6 for a form of the web app: while `dirty`, leaving the screen (a link, «Назад», «×») and closing the
 * tab are asked first. `stays` names the addresses that keep the input (tabs of the same form); by default only the
 * one the form opened on. The form shows the question while `pending` is set.
 */
export function useUnsavedGuard(dirty: boolean, stays?: (path: string) => boolean) {
  const [pending, setPending] = useState<Pending | null>(null);
  const latest = useRef({ dirty, stays });
  /** Saved or given up: nothing is held any more, though the fields still show what was typed. */
  const released = useRef(false);
  useLayoutEffect(() => {
    latest.current = { dirty, stays };
    if (!dirty) released.current = false;
  });
  useBeforeUnload(dirty);
  useLayoutEffect(() => {
    const home = canonicalPath(pathFromHash(window.location.hash));
    return guardLeaving({
      blocks: (path) =>
        latest.current.dirty && !released.current && !(latest.current.stays?.(path) ?? path === home),
      ask: (go) => setPending({ go, navigation: true }),
    });
  }, []);

  const keep = useCallback(() => setPending(null), []);
  const release = useCallback(() => {
    released.current = true;
  }, []);
  /** A close that does not navigate by itself (✕, Esc, «Скасувати» of a dialog): asked only when something differs. */
  const request = (go: () => void) => {
    if (latest.current.dirty) setPending({ go, navigation: false });
    else go();
  };
  /** «Не зберігати», or saved from the question: let go and continue to where the person was heading. */
  const proceed = () => {
    release();
    setPending(null);
    pending?.go();
  };
  return { pending, keep, release, request, proceed };
}
