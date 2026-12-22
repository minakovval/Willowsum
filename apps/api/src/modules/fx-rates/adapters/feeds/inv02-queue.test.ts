import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { recordingFetch } from "../../../../platform/adapters/testing.ts";
import { ecbRateFeed, nbuRateFeed } from "./index.ts";
import { SOURCE_REQUEST_LIMIT, createSourceQueue } from "./queue.ts";

/**
 * INV-02@accounts FR 6: the request limit of each source. Recorded synthetic answers only; the clock is the test's
 * own and moves only when a test advances it.
 */
const read = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");
const NBU_JSON = read("nbu-exchange-2026-11-12.json");
const ECB_XML = read("ecb-eurofxref-daily-2026-11-12.xml");

function testClock() {
  let now = 0;
  let timers: { at: number; run: () => void; id: number }[] = [];
  let next = 0;
  const settle = () => new Promise<void>((r) => setImmediate(r));
  return {
    now: () => now,
    setTimeout(run: () => void, ms: number) {
      const id = ++next;
      timers.push({ at: now + ms, run, id });
      return id;
    },
    clearTimeout(id: unknown) {
      timers = timers.filter((t) => t.id !== id);
    },
    /** Moves time forward, running each due timer and what it starts. */
    async advance(ms: number) {
      const end = now + ms;
      for (;;) {
        await settle();
        const due = timers.filter((t) => t.at <= end).sort((a, b) => a.at - b.at)[0];
        if (!due) break;
        timers = timers.filter((t) => t !== due);
        now = due.at;
        due.run();
      }
      now = end;
      await settle();
    },
  };
}

describe("INV-02@accounts: the queue of a source", () => {
  it("INV-02@accounts FR 6: calls for the same date are grouped into one request, which brings every currency", async () => {
    for (const [make, body] of [
      [nbuRateFeed, NBU_JSON],
      [ecbRateFeed, ECB_XML],
    ] as const) {
      const recorder = recordingFetch(() => new Response(body));
      const feed = make({ fetch: recorder.fetch, clock: testClock(), random: () => 0 });
      const [a, b] = await Promise.all([feed.dailyRates("2026-11-12"), feed.dailyRates("2026-11-12")]);
      expect(recorder.requests).toHaveLength(1);
      expect(a).toBe(b);
      expect(a.length).toBeGreaterThan(1);
      await feed.dailyRates("2026-11-12"); // finished work is not reused
      expect(recorder.requests).toHaveLength(2);
    }
  });

  it("INV-02@accounts FR 6: requests are queued one at a time and a sixth within a minute waits", async () => {
    expect(SOURCE_REQUEST_LIMIT).toEqual({ requests: 5, windowMs: 60_000 });
    const clock = testClock();
    const queue = createSourceQueue({ worstCase: 1, clock });
    const sentAt: number[] = [];
    const send = queue.counted(async () => {
      sentAt.push(clock.now());
      return new Response("");
    });
    let running = 0;
    let most = 0;
    const all = Promise.all(
      Array.from({ length: 12 }, (_, i) =>
        queue.run(`k${i}`, async () => {
          most = Math.max(most, ++running);
          await send(new Request("https://source.invalid/"));
          running -= 1;
          return i;
        }),
      ),
    );
    await clock.advance(1);
    expect(sentAt).toHaveLength(5);
    await clock.advance(59_998);
    expect(sentAt).toHaveLength(5);
    await clock.advance(1);
    expect(sentAt).toHaveLength(10);
    await clock.advance(60_000);
    expect(await all).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
    expect(most).toBe(1);
  });

  it("INV-02@accounts FR 6: retries count towards the limit — a failing source is never asked more than 5 times a minute", async () => {
    const clock = testClock();
    const sentAt: number[] = [];
    const feed = nbuRateFeed({
      fetch: async () => {
        sentAt.push(clock.now());
        return new Response("", { status: 503 });
      },
      clock,
      random: () => 0,
      policy: { breaker: { failureThreshold: 1000 } },
    });
    const outcomes = Promise.allSettled(
      ["2026-11-09", "2026-11-10", "2026-11-11"].map((d) => feed.dailyRates(d)),
    );
    await clock.advance(200_000);
    expect((await outcomes).map((o) => o.status)).toEqual(["rejected", "rejected", "rejected"]);
    expect(sentAt).toHaveLength(9);
    for (const at of sentAt)
      expect(sentAt.filter((s) => s >= at && s < at + 60_000).length).toBeLessThanOrEqual(5);
  });

  it("INV-02@accounts FR 6: a failed unit of work neither blocks the next one nor is shared with a later call", async () => {
    const queue = createSourceQueue({ worstCase: 1, clock: testClock() });
    const first = queue.run("a", () => Promise.reject(new Error("down")));
    const second = queue.run("b", () => Promise.resolve("next"));
    await expect(first).rejects.toThrow("down");
    await expect(second).resolves.toBe("next");
    await expect(queue.run("a", () => Promise.resolve("again"))).resolves.toBe("again");
  });
});
