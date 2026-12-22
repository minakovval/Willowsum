import { Worker } from "node:worker_threads";

/**
 * One job in a fresh worker thread with its own heap limit and a time limit (ARC-06@PoC FR 4, NFR-15@PoC FR 18,
 * IMP-01@PoC FR 13): a worker that runs out of memory, runs out of time or crashes is ended alone and the API's own
 * thread keeps answering. The worker gets its data by structured clone (the listed buffers are moved, not copied), no
 * environment and no stdout or stderr of its own: nothing it reads reaches the logs. It answers once with
 * `{ value }` or `{ refused: "<code>" }` (see `answerFromWorker`).
 *
 * Used by file-storage (the type check and ceilings of an upload) and by file-parsers (reading a statement and the
 * recipe's patterns, IMP-06@PoC; #607 item 3).
 */
export type IsolatedOutcome<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly failure: "memory" | "timeout" | "crashed" }
  | { readonly ok: false; readonly failure: "refused"; readonly code: string };

export interface IsolatedLimits {
  readonly memoryMb: number;
  /**
   * The heap and the buffers outside it together (IMP-12@import FR 2): `resourceLimits` bound only V8's heap, while an
   * unpacked stream is an ArrayBuffer beside it. Not given — only the heap is watched. Checked every 50 ms, so a job may
   * pass it for a moment before it is ended.
   */
  readonly totalMemoryMb?: number;
  readonly timeoutMs: number;
}

/** How often the parent checks the worker's heap against its limit. */
const HEAP_WATCH_MS = 50;

export function runIsolated<T>(
  url: URL,
  workerData: unknown,
  transferList: readonly ArrayBuffer[],
  limits: IsolatedLimits,
): Promise<IsolatedOutcome<T>> {
  return new Promise((resolve) => {
    let settled = false;
    const worker = new Worker(url, {
      workerData,
      transferList: [...transferList],
      resourceLimits: {
        maxOldGenerationSizeMb: limits.memoryMb,
        maxYoungGenerationSizeMb: Math.min(32, limits.memoryMb),
      },
      env: {},
      stdout: true,
      stderr: true,
    });
    // Read and drop the worker's output: it never reaches the API's logs.
    worker.stdout.resume();
    worker.stderr.resume();
    const finish = (outcome: IsolatedOutcome<T>) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearInterval(watchdog);
      void worker.terminate();
      resolve(outcome);
    };
    // A process-wide `--max-old-space-size` (NODE_OPTIONS, a container image) overrides the worker's own heap limit:
    // the hog then grows to that size, not to `memoryMb`, and the 60 s limit ends it (the flaky PARSE_MEMORY test).
    // The parent therefore also watches the worker's heap and ends it past the limit it was given.
    const heapCeiling = (limits.memoryMb + Math.min(32, limits.memoryMb)) * 1024 * 1024;
    const totalCeiling = (limits.totalMemoryMb ?? Infinity) * 1024 * 1024;
    const watchdog = setInterval(() => {
      void worker
        .getHeapStatistics()
        .then((stats) => {
          if (
            stats.used_heap_size > heapCeiling ||
            stats.used_heap_size + stats.external_memory > totalCeiling
          )
            finish({ ok: false, failure: "memory" });
        })
        .catch(() => undefined);
    }, HEAP_WATCH_MS);
    watchdog.unref();
    const timer = setTimeout(() => finish({ ok: false, failure: "timeout" }), limits.timeoutMs);
    worker.on("message", (raw: unknown) => {
      // Anything but an object is a crash: `in` on a string would throw in the API's own thread.
      const message =
        typeof raw === "object" && raw !== null ? (raw as { value?: T; refused?: unknown }) : null;
      if (message && "value" in message) finish({ ok: true, value: message.value as T });
      else if (message && typeof message.refused === "string")
        finish({ ok: false, failure: "refused", code: message.refused });
      else finish({ ok: false, failure: "crashed" });
    });
    worker.on("error", (error: Error & { code?: string }) =>
      finish({ ok: false, failure: error.code === "ERR_WORKER_OUT_OF_MEMORY" ? "memory" : "crashed" }),
    );
    worker.on("exit", () => finish({ ok: false, failure: "crashed" }));
  });
}

/** The worker's side: post the job's value, or the code of a refusal (`refusalOf` maps a thrown error to a code). */
export async function answerFromWorker<T>(
  post: (message: unknown) => void,
  job: () => T | Promise<T>,
  refusalOf: (error: unknown) => string,
): Promise<void> {
  try {
    post({ value: await job() });
  } catch (error) {
    post({ refused: refusalOf(error) });
  }
}
