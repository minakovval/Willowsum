/**
 * A fixed number of turns for isolated workers (ARC-06@PoC FR 4, IMP-01@PoC FR 13): at most `size` jobs run at a
 * time and the rest wait in order (first in, first out). A waiting job holds nothing but its place in the queue.
 *
 * Used by file-storage (the inspection of an upload) and by file-parsers (reading a statement, #624).
 */
export interface Turns {
  run<T>(work: () => Promise<T>): Promise<T>;
}

export function turnsOf(size: number): Turns {
  if (!Number.isInteger(size) || size < 1) throw new Error("concurrent is a positive integer");
  let busy = 0;
  const waiting: (() => void)[] = [];
  return {
    async run(work) {
      if (busy >= size) await new Promise<void>((resolve) => waiting.push(resolve));
      else busy += 1;
      try {
        return await work();
      } finally {
        const next = waiting.shift();
        if (next) next();
        else busy -= 1;
      }
    },
  };
}
