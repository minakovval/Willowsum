/**
 * IMP-08@main-flows FR 13: how far the write of a running apply is — «done of rows» rows over all its files. «Done» is
 * «handled», not «saved»: the rows are one transaction of module transactions and none is in the books until it commits.
 * The number is kept by this module's own short transactions, never awaited by the write: a slow or failed save neither
 * stops nor slows the import. A save also answers whether the person asked to stop the write.
 */

export interface ApplyProgress {
  readonly done: number;
  readonly rows: number;
}

/** The least time between two saves inside one file; the start and each file's end are saved anyway. */
export const PROGRESS_SAVE_EVERY_MS = 1000;

/** The rows of one file as step B goes through them. */
export interface FileProgress {
  /** The file is planned: `toWrite` of its rows go to the write, the rest (duplicates and the like) are done. */
  planned(toWrite: number): void;
  /** The write has handled this many of the rows given to it. */
  handled(count: number): void;
  end(): void;
}

export interface ProgressTracker {
  start(): void;
  file(rows: number): FileProgress;
  /** A save so far answered that the person asked to stop. */
  stopped(): boolean;
  /** Resolves when no save is running or waiting. */
  idle(): Promise<void>;
}

export function progressTracker(options: {
  readonly rows: number;
  readonly save: (progress: ApplyProgress) => Promise<boolean | void>;
  readonly now: () => Date;
  readonly failed?: (error: unknown) => void;
}): ProgressTracker {
  const { rows: all, save, now, failed } = options;
  let done = 0;
  let base = 0;
  let savedAt: number | null = null;
  let stop = false;
  // One save at a time: an older number never lands after a newer one, and at most one connection is taken.
  let waiting: ApplyProgress | null = null;
  let running: Promise<void> | null = null;

  const drain = async (): Promise<void> => {
    while (waiting !== null) {
      const next = waiting;
      waiting = null;
      try {
        if ((await save(next)) === true) stop = true;
      } catch (error) {
        failed?.(error);
      }
    }
    running = null;
  };
  const report = (value: number, always = false): void => {
    done = Math.max(done, Math.min(all, value));
    const at = now().getTime();
    if (!always && savedAt !== null && at - savedAt < PROGRESS_SAVE_EVERY_MS) return;
    savedAt = at;
    waiting = { done, rows: all };
    running ??= drain();
  };

  return {
    start: () => report(0, true),
    file(rows) {
      let skipped = 0;
      return {
        planned(toWrite) {
          skipped = Math.max(0, rows - toWrite);
          report(base + skipped);
        },
        handled: (count) => report(base + Math.min(rows, skipped + count)),
        end() {
          base += rows;
          report(base, true);
        },
      };
    },
    stopped: () => stop,
    idle: () => running ?? Promise.resolve(),
  };
}
