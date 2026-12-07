import { describe, expect, it } from "vitest";
import { turnsOf } from "../../../../platform/process/turns.ts";
import { csv } from "../../synthetic-files.ts";
import { isolatedInspector } from "./run.ts";

/**
 * #917 security review: the turns of the upload inspection (ARC-06@PoC FR 4, IMP-01@PoC FR 13) — never more jobs at
 * once than turns, a turn freed by a failed job too, and a waiting inspection holds no copy of the bytes.
 */
const slow = new URL("../../../../../test/fixtures/file-storage/slow-worker.ts", import.meta.url);

/** A job that records how many jobs run at once and ends after `ms`, or fails when `fail` is set. */
function counter() {
  let now = 0;
  let most = 0;
  return {
    get most() {
      return most;
    },
    job:
      (ms: number, fail = false) =>
      async () => {
        now += 1;
        most = Math.max(most, now);
        await new Promise((resolve) => setTimeout(resolve, ms));
        now -= 1;
        if (fail) throw new Error("job failed");
        return ms;
      },
  };
}

describe("#917: the turns of the isolated workers", () => {
  it("ARC-06@PoC FR 4: a job that arrives after a turn was handed on does not run beside the others", async () => {
    const turns = turnsOf(1);
    const c = counter();
    const a = turns.run(c.job(30));
    const b = turns.run(c.job(30));
    await a;
    const late = turns.run(c.job(30));
    await Promise.all([b, late]);
    expect(c.most).toBe(1);
  });

  it("IMP-01@PoC FR 13: a job that throws frees its turn and its error reaches its caller", async () => {
    const turns = turnsOf(1);
    const c = counter();
    const failed = turns.run(c.job(10, true)).catch((e: Error) => e.message);
    const next = turns.run(c.job(10));
    expect(await failed).toBe("job failed");
    await expect(next).resolves.toBe(10);
    expect(c.most).toBe(1);
  });

  it("IMP-01@PoC FR 13: a waiting inspection takes no copy of the bytes before its turn", async () => {
    const one = isolatedInspector({ workerUrl: slow, concurrent: 1 });
    let copies = 0;
    // An iterable stand-in for the bytes: each copy made of it is counted.
    const counted = (): Uint8Array =>
      ({
        *[Symbol.iterator]() {
          copies += 1;
          yield* csv();
        },
      }) as unknown as Uint8Array;
    const all = [one.inspect(counted()), one.inspect(counted()), one.inspect(counted())];
    expect(copies).toBe(1);
    await Promise.allSettled(all);
    expect(copies).toBe(3);
  });
});
