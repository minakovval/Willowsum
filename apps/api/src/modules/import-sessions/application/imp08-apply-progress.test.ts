import { describe, expect, it } from "vitest";
import { progressTracker, type ApplyProgress } from "./apply-progress.ts";

/** IMP-08@main-flows FR 13: the counting and the throttle of the apply's «done of rows». The clock is the test's. */
function tracked(rows: number, save?: (p: ApplyProgress) => Promise<boolean | void>) {
  const saved: ApplyProgress[] = [];
  const failures: unknown[] = [];
  let at = 0;
  const tracker = progressTracker({
    rows,
    save: save ?? (async (p) => void saved.push(p)),
    now: () => new Date(at),
    failed: (error) => failures.push(error),
  });
  return { tracker, saved, failures, tick: (ms: number) => (at += ms) };
}

describe("IMP-08@main-flows FR 13: the progress of a running apply", () => {
  it("IMP-08@main-flows FR 13: counts rows not to be written as done once the file is planned, then the rows handled, over all files", async () => {
    const { tracker, saved, tick } = tracked(30);
    const step = async (work: () => void) => {
      tick(1000);
      work();
      await tracker.idle();
    };
    await step(() => tracker.start());
    const first = tracker.file(10);
    await step(() => first.planned(8));
    await step(() => first.handled(5));
    await step(() => first.end());
    const second = tracker.file(20);
    await step(() => second.planned(20));
    await step(() => second.handled(10));
    expect(saved.map((p) => p.done)).toEqual([0, 2, 7, 10, 10, 20]);
    expect(saved.every((p) => p.rows === 30)).toBe(true);
  });

  it("IMP-08@import FR 13: saves at most once a second inside a file, but always the start and each file's end", async () => {
    const { tracker, saved, tick } = tracked(20);
    tracker.start();
    await tracker.idle();
    const file = tracker.file(10);
    file.planned(10);
    for (let i = 1; i <= 3; i++) {
      tick(300);
      file.handled(i);
    }
    await tracker.idle();
    expect(saved.map((p) => p.done)).toEqual([0]);
    tick(100);
    file.handled(4);
    await tracker.idle();
    file.end();
    await tracker.idle();
    expect(saved.map((p) => p.done)).toEqual([0, 4, 10]);
  });

  it("IMP-08@main-flows FR 13: never goes down and never passes the row count", async () => {
    const { tracker, saved, tick } = tracked(10);
    const file = tracker.file(10);
    file.planned(10);
    tick(1000);
    file.handled(8);
    tick(1000);
    file.handled(2);
    file.end();
    const extra = tracker.file(5);
    extra.end();
    await tracker.idle();
    expect(saved.at(-1)).toEqual({ done: 10, rows: 10 });
    expect(saved.map((p) => p.done)).toEqual([...saved.map((p) => p.done)].sort((a, b) => a - b));
  });

  it("IMP-08@main-flows FR 13: the caller never waits for a save; one runs at a time and only the latest number follows it", async () => {
    const saved: number[] = [];
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    const { tracker } = tracked(30, async (p) => {
      saved.push(p.done);
      await held;
    });
    tracker.start();
    for (let i = 0; i < 3; i++) tracker.file(10).end();
    expect(saved).toEqual([0]);
    release();
    await tracker.idle();
    expect(saved).toEqual([0, 30]);
  });

  it("IMP-08@main-flows FR 13: a save that fails is reported and the next one still runs", async () => {
    const saved: number[] = [];
    const { tracker, failures } = tracked(20, async (p) => {
      if (p.done === 0) throw new Error("synthetic");
      saved.push(p.done);
    });
    tracker.start();
    await tracker.idle();
    tracker.file(10).end();
    await tracker.idle();
    expect(failures).toHaveLength(1);
    expect(saved).toEqual([10]);
  });
});

describe("IMP-08@main-flows FR 13: a stop asked while the apply writes", () => {
  it("IMP-08@main-flows FR 13: a save that answers «stop» is remembered", async () => {
    let asked = false;
    const { tracker, tick } = tracked(10, async () => asked);
    tracker.start();
    await tracker.idle();
    expect(tracker.stopped()).toBe(false);
    asked = true;
    tick(1000);
    tracker.file(10).planned(10);
    await tracker.idle();
    expect(tracker.stopped()).toBe(true);
    asked = false;
    tick(1000);
    tracker.file(0).end();
    await tracker.idle();
    expect(tracker.stopped()).toBe(true);
  });
});
