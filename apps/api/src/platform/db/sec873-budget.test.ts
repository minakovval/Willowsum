import { describe, expect, it } from "vitest";
import { acquireConnection, ConnectionBudget, DatabaseBusyError } from "./connection-budget.ts";

type Slot = { granted: Promise<void>; release: () => void; cancel: () => void };
const take = (b: ConnectionBudget, ms = 5_000): Slot =>
  (b as unknown as { take: (ms: number) => Slot }).take(ms);

describe("PR 873 security: connection budget guards", () => {
  it("rejects a zero, negative, fractional or non-finite budget", () => {
    for (const bad of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY])
      expect(() => new ConnectionBudget(bad)).toThrow();
  });

  it("a new request cannot jump the queue while others wait (FIFO, no starvation)", async () => {
    const b = new ConnectionBudget(1);
    const first = take(b);
    await first.granted;
    const order: string[] = [];
    const waiter = take(b);
    void waiter.granted.then(() => order.push("waiter"));
    first.release(); // slot goes to the waiter, which counts it as used
    const late = take(b);
    void late.granted.then(() => order.push("late"));
    await new Promise((r) => setTimeout(r, 20));
    expect(order).toEqual(["waiter"]);
    expect(b.open).toBe(1);
    waiter.release();
    await late.granted;
    expect(order).toEqual(["waiter", "late"]);
    late.release();
    expect(b.open).toBe(0);
  });

  it("a timed-out waiter leaves the queue and never takes a slot", async () => {
    const b = new ConnectionBudget(1);
    const holder = take(b);
    await holder.granted;
    const waiter = take(b, 30);
    await expect(waiter.granted).rejects.toThrow(/timeout/i);
    expect(b.waiting).toBe(0);
    holder.release();
    expect(b.open).toBe(0);
  });
});

describe("ARC-01 FR 3: acquireConnection tags only the timeouts of acquiring a connection", () => {
  const failing = (message: string) => ({ connect: () => Promise.reject(new Error(message)) });
  for (const message of [
    "timeout exceeded when trying to connect",
    "timeout exceeded when waiting for a database connection slot",
    "Connection terminated due to connection timeout",
  ])
    it(`"${message}" becomes DatabaseBusyError`, async () => {
      await expect(acquireConnection(failing(message))).rejects.toBeInstanceOf(DatabaseBusyError);
    });

  it("another acquisition error stays as it is", async () => {
    const error = await acquireConnection(failing("password authentication failed")).catch((e: unknown) => e);
    expect(error).not.toBeInstanceOf(DatabaseBusyError);
    expect((error as Error).message).toBe("password authentication failed");
  });

  it("a query error with a timeout text after the connection was acquired is not tagged", async () => {
    const client = { query: () => Promise.reject(new Error("timeout exceeded when trying to connect")) };
    const acquired = await acquireConnection({ connect: () => Promise.resolve(client as never) });
    const error = await (acquired as unknown as typeof client).query().catch((e: unknown) => e);
    expect(error).not.toBeInstanceOf(DatabaseBusyError);
  });
});
