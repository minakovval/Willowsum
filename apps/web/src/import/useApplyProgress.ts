import { useEffect, useRef, useState } from "react";
import type { useAuthApi } from "../auth/api.ts";
import { loadBatch } from "./api.ts";

export interface ApplyProgress {
  readonly done: number;
  readonly rows: number;
}

/** The batch is read this often while the apply runs, one read at a time: the next is set after the answer. */
export const APPLY_POLL_MS = 1_000;
/**
 * A watched write (no apply request of this page) whose number did not change for this many reads is called stalled: the
 * reads slow to `APPLY_SLOW_MS`, and after `APPLY_SLOW_READS` of those they stop. A write interrupted by a crash keeps its
 * mark until the server's daily recovery, so the reads must end.
 */
export const APPLY_STALLED_READS = 60;
export const APPLY_SLOW_MS = 10_000;
export const APPLY_SLOW_READS = 30;

/**
 * IMP-08@main-flows FR 13: how far the running write is. `sent`: this page's apply request is on its way, and its answer
 * alone moves the step on — the reads only give the number. `watched`: no request of this page (opened again while the
 * write runs); `ended` is called once the batch is no longer `applying`. A failed read keeps what is shown.
 */
export function useApplyProgress(
  api: ReturnType<typeof useAuthApi>,
  batchId: string,
  mode: "off" | "sent" | "watched",
  /** A new object here starts the reads again. */
  view: object,
  ended: () => void,
) {
  const [progress, setProgress] = useState<ApplyProgress | null>(null);
  const [stalled, setStalled] = useState(false);
  const [asked, setAsked] = useState(0);
  const onEnd = useRef(ended);
  useEffect(() => {
    onEnd.current = ended;
  });
  // A number belongs to one write: forgotten once the step no longer shows one (adjusted while rendering).
  if (mode === "off" && (progress !== null || stalled)) {
    setProgress(null);
    setStalled(false);
  }

  useEffect(() => {
    if (mode === "off") return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let last: string | null = null;
    let unchanged = 0;
    const read = async () => {
      const b = await loadBatch(api, batchId);
      // The apply answered or the step was left: a late answer changes nothing.
      if (stopped) return;
      let now = last;
      if (b.ok && b.data.applying) {
        const p = b.data.applyProgress ?? null;
        setProgress(p);
        now = p ? `${p.done}/${p.rows}` : "";
      } else if (b.ok && mode === "watched") {
        onEnd.current();
        return;
      }
      // Failed reads count as unchanged too, so the reads end also when none succeeds.
      unchanged = !b.ok || (last !== null && now === last) ? unchanged + 1 : 0;
      // The first good read after «Оновити» is not a change by itself: the stall shows until the number moves.
      const moved = b.ok && last !== null && now !== last;
      last = now;
      if (mode === "sent") {
        timer = setTimeout(() => void read(), APPLY_POLL_MS);
        return;
      }
      const slow = unchanged >= APPLY_STALLED_READS;
      if (slow) setStalled(true);
      else if (moved) setStalled(false);
      if (unchanged < APPLY_STALLED_READS + APPLY_SLOW_READS)
        timer = setTimeout(() => void read(), slow ? APPLY_SLOW_MS : APPLY_POLL_MS);
    };
    if (mode === "watched") void read();
    else timer = setTimeout(() => void read(), APPLY_POLL_MS);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [api, batchId, mode, view, asked]);

  /** «Оновити»: reads at once and counts again. */
  const checkAgain = () => setAsked((n) => n + 1);
  return { progress, stalled, checkAgain };
}
