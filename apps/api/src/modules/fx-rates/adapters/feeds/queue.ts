import { sleep, systemClock, type AdapterClock, type FetchFn } from "../../../../platform/adapters/index.ts";

/**
 * The request limit of one source (INV-02@accounts FR 6): at most `requests` HTTP requests in any `windowMs`. The
 * figure is the requirement's assumption («5 запитів на хвилину»); neither the NBU nor the ECB is asked more than a
 * few times a day.
 */
export const SOURCE_REQUEST_LIMIT = Object.freeze({ requests: 5, windowMs: 60_000 });

export interface SourceQueueOptions {
  /** HTTP requests one unit of work may send (its retries included): room for all of them is awaited first. */
  readonly worstCase: number;
  readonly clock?: AdapterClock;
  readonly limit?: { readonly requests: number; readonly windowMs: number };
}

/**
 * The queue of one source (INV-02@accounts FR 6, «запити групуються і ставляться в чергу»): work runs one at a
 * time; a call with the key of one already queued or running shares its result instead of asking again; before a
 * unit of work starts it waits until the window has room. Requests are counted where they leave (`counted`), so
 * retries count too. The wait is outside the time limit of the call. State lives in this process: the one caller is
 * the scheduler's refresh.
 */
export function createSourceQueue(options: SourceQueueOptions) {
  const clock = options.clock ?? systemClock;
  const limit = options.limit ?? SOURCE_REQUEST_LIMIT;
  const need = Math.min(options.worstCase, limit.requests);
  const sent: number[] = [];
  const pending = new Map<string, Promise<unknown>>();
  let tail: Promise<unknown> = Promise.resolve();

  const room = async (): Promise<void> => {
    for (;;) {
      const now = clock.now();
      while (sent.length > 0 && sent[0]! + limit.windowMs <= now) sent.shift();
      if (sent.length + need <= limit.requests) return;
      await sleep(clock, sent[0]! + limit.windowMs - now);
    }
  };

  return {
    counted(fetch: FetchFn): FetchFn {
      return (request) => {
        sent.push(clock.now());
        return fetch(request);
      };
    },
    run<T>(key: string, work: () => Promise<T>): Promise<T> {
      const same = pending.get(key) as Promise<T> | undefined;
      if (same) return same;
      const result = tail.then(async () => {
        await room();
        return work();
      });
      const done = () => {
        pending.delete(key);
      };
      // A failed unit of work neither blocks the ones behind it nor is handed to a later call.
      tail = result.then(done, done);
      pending.set(key, result);
      return result;
    },
  };
}
