import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DatabaseBusyError } from "./connection-budget.ts";
import { SpaceShare, spaceShareSize } from "./space-share.ts";

/** #494 (FIN-12@PoC FR 8): one space's share of a module pool — places are taken before a connection. */
const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("FIN-12@PoC FR 8 (#494): a space's share of a module pool", () => {
  it("FIN-12@PoC FR 8 (#494): a space holds at most its share; another space is not counted against it", async () => {
    const share = new SpaceShare(2, 1_000);
    await share.acquire(A);
    await share.acquire(A);
    let third = false;
    void share.acquire(A).then(() => (third = true));
    await vi.advanceTimersByTimeAsync(0);
    expect(third).toBe(false);
    expect([share.held(A), share.waiting(A)]).toEqual([2, 1]);
    // The other space takes its place at once while the first space's surplus waits.
    await share.acquire(B);
    expect(share.held(B)).toBe(1);
  });

  it("FIN-12@PoC FR 8 (#494): a released place passes to the space's first waiter (FIFO), and a release counts once", async () => {
    const share = new SpaceShare(1, 1_000);
    const release = await share.acquire(A);
    const order: number[] = [];
    const first = share.acquire(A).then((r) => (order.push(1), r));
    const second = share.acquire(A).then((r) => (order.push(2), r));
    release();
    release();
    const r1 = await first;
    await vi.advanceTimersByTimeAsync(0);
    expect(order).toEqual([1]);
    expect([share.held(A), share.waiting(A)]).toEqual([1, 1]);
    r1();
    (await second)();
    expect(order).toEqual([1, 2]);
    // Nothing held and nobody waiting: the space leaves the map.
    expect([share.held(A), share.waiting(A)]).toEqual([0, 0]);
  });

  it("FIN-12@PoC FR 8 (#494): a wait without a place ends after the timeout with DatabaseBusyError (503) and leaves the queue", async () => {
    const share = new SpaceShare(1, 1_000);
    const release = await share.acquire(A);
    const waiting = share.acquire(A);
    const failed = expect(waiting).rejects.toBeInstanceOf(DatabaseBusyError);
    await vi.advanceTimersByTimeAsync(1_000);
    await failed;
    expect(share.waiting(A)).toBe(0);
    // The holder's release then frees the place; the next request takes it at once.
    release();
    expect(share.held(A)).toBe(0);
    (await share.acquire(A))();
    expect(share.held(A)).toBe(0);
  });

  it("FIN-12@PoC FR 8 (#494): a place granted before the timeout is kept — the timer does not fire later", async () => {
    const share = new SpaceShare(1, 1_000);
    const release = await share.acquire(A);
    const next = share.acquire(A);
    await vi.advanceTimersByTimeAsync(500);
    release();
    const r = await next;
    await vi.advanceTimersByTimeAsync(5_000);
    expect(share.held(A)).toBe(1);
    r();
    expect(share.held(A)).toBe(0);
  });

  it("FIN-12@PoC FR 8 (#494): the share's size — default pool − 1, at least 1, at most the pool; 0 is refused", () => {
    expect(spaceShareSize(3)).toBe(2);
    expect(spaceShareSize(2)).toBe(1);
    expect(spaceShareSize(1)).toBe(1);
    expect(spaceShareSize(7)).toBe(6);
    expect(spaceShareSize(3, 1)).toBe(1);
    expect(spaceShareSize(3, 10)).toBe(3);
    expect(() => new SpaceShare(0, 1_000)).toThrow();
    expect(() => new SpaceShare(1.5, 1_000)).toThrow();
  });
});
