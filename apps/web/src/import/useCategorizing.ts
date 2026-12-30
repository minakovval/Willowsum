import { useEffect, useRef, useState } from "react";
import type { ApiClient } from "@willowsum/api-contract";
import { loadResult, type FollowUp } from "./resultApi.ts";

/**
 * IMP-08@main-flows FR 14: categories are set by background jobs after «Застосувати», so while the result says some
 * transactions still wait (`categorizing`), it is read again by itself: after 3 s, then less often up to every 10 s,
 * one request at a time, not while the tab is hidden. A number that has not fallen for 2 minutes is given up on, so the
 * step never hangs.
 */
export const POLL_FIRST_MS = 3_000;
export const POLL_LAST_MS = 10_000;
export const POLL_STALL_MS = 120_000;

/** How many transactions the step still waits for: 0 once there is none, or once the number stopped falling. */
export function useCategorizing(
  api: ApiClient,
  batchId: string,
  pending: number,
  onRead: (followUp: FollowUp) => void,
  onSettled: () => void,
): number {
  const [stalledAt, setStalledAt] = useState<number | null>(null);
  const waiting = stalledAt !== null && pending >= stalledAt ? 0 : pending;
  const active = waiting > 0;
  const count = useRef(pending);
  useEffect(() => {
    count.current = pending;
  }, [pending]);

  useEffect(() => {
    if (!active) return;
    let live = true;
    let busy = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let delay = POLL_FIRST_MS;
    let lowest = count.current;
    let since = Date.now();
    const plan = () => {
      if (live && !busy && timer === undefined && !document.hidden) timer = setTimeout(poll, delay);
    };
    const stop = () => {
      clearTimeout(timer);
      timer = undefined;
    };
    function poll() {
      timer = undefined;
      busy = true;
      void loadResult(api, batchId)
        .catch(() => null)
        .then((r) => {
          busy = false;
          if (!live) return;
          // A read that failed changes nothing on the screen.
          const read = r?.ok ? r.data.followUp : null;
          if (read) {
            onRead(read);
            if (read.categorizing === 0) return onSettled();
          }
          const now = read ? read.categorizing : count.current;
          if (now < lowest) {
            lowest = now;
            since = Date.now();
          } else if (Date.now() - since >= POLL_STALL_MS) {
            return setStalledAt(now);
          }
          delay = Math.min(delay * 1.5, POLL_LAST_MS);
          plan();
        });
    }
    const onVisibility = () => {
      if (document.hidden) return stop();
      // The time the tab was away does not count as standing still.
      since = Date.now();
      plan();
    };
    document.addEventListener("visibilitychange", onVisibility);
    plan();
    return () => {
      live = false;
      stop();
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [active, api, batchId, onRead, onSettled]);

  return waiting;
}
