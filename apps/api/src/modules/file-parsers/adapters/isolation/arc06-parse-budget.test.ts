import { describe, expect, it, vi } from "vitest";
import type { runIsolated } from "../../../../platform/process/isolated.ts";
import { isolatedStatementParser, parseBudget, PARSE_LIMITS, type ParseBudget } from "./run.ts";

/**
 * The limit of a reading holds for every read of one job or one request together: they share one budget of worker time.
 * The worker and the clock are fakes: no worker starts and no test waits.
 */
const file = new TextEncoder().encode("Date;Amount\n01.03.2026;1.00\n");
const load = async () => file;
/** The fake worker reads none of it. */
const input = {} as Parameters<ReturnType<typeof isolatedStatementParser>["readEngine"]>[1];

/** A parser whose «worker» takes `takes[n]` ms of the fake clock; `limits` keeps the time each one was given. */
function world(takes: readonly number[], failing?: "timeout" | "crash") {
  let clock = 0;
  const limits: number[] = [];
  const isolate = (async (_url: URL, _data: unknown, _transfer: unknown, given: { timeoutMs: number }) => {
    clock += takes[limits.length] ?? 0;
    limits.push(given.timeoutMs);
    return failing ? { ok: false, failure: failing } : { ok: true, value: {} };
  }) as unknown as typeof runIsolated;
  const parser = isolatedStatementParser({ isolate, now: () => clock });
  return { parser, limits, pass: (ms: number) => (clock += ms) };
}

const reads: readonly (readonly [
  string,
  (p: ReturnType<typeof world>["parser"], b?: ParseBudget) => Promise<unknown>,
])[] = [
  ["parse", (p, b) => p.parse(file, {}, {}, undefined, b)],
  ["readEngine", (p, b) => p.readEngine(load, input, {}, b)],
  ["readBoth", (p, b) => p.readBoth(load, {}, input, {}, b)],
];

describe("ARC-06@poc FR 4: one budget of worker time for all reads of one job or request", () => {
  it.each(reads)("ARC-06@poc FR 4: a second %s gets only what the first left", async (_name, read) => {
    const w = world([400_000, 150_000, 10]);
    const budget = parseBudget();
    for (let i = 0; i < 3; i++) await read(w.parser, budget);
    expect(w.limits).toEqual([600_000, 200_000, 50_000]);
    expect(budget.leftMs()).toBe(49_990);
  });

  it.each(reads)(
    "ARC-06@poc FR 4: a spent budget refuses %s as a timeout and starts no worker",
    async (_n, read) => {
      const w = world([600_000]);
      const budget = parseBudget();
      await read(w.parser, budget);
      await expect(read(w.parser, budget)).rejects.toMatchObject({ code: "PARSE_TIMEOUT" });
      expect(w.limits).toHaveLength(1);
    },
  );

  it("ARC-06@poc FR 4: a spent budget takes neither the file nor the account opener", async () => {
    const w = world([]);
    const budget = parseBudget(0);
    const taken = vi.fn(load);
    await expect(w.parser.readEngine(taken, input, {}, budget)).rejects.toThrow();
    await expect(w.parser.readBoth(taken, {}, input, {}, budget)).rejects.toThrow();
    expect(taken).not.toHaveBeenCalled();
    const binding = vi.fn();
    await expect(w.parser.parse(file, {}, {}, binding, budget)).rejects.toThrow();
    expect(binding).not.toHaveBeenCalled();
    const key = new Uint8Array([1, 2, 3]);
    const opener = { householdId: "h", field: "f", key: key.buffer };
    await expect(
      w.parser.parse(file, {}, {}, { by: "iban", sealedValue: "ws1.x", opener }, budget),
    ).rejects.toThrow();
    expect([...key]).toEqual([0, 0, 0]);
    expect(w.limits).toEqual([]);
  });

  it("ARC-06@poc FR 4: a worker ended by its time has used all it was given", async () => {
    // The timer fires a moment early.
    const w = world([999], "timeout");
    const budget = parseBudget(1000);
    await expect(w.parser.parse(file, {}, {}, undefined, budget)).rejects.toMatchObject({
      code: "PARSE_TIMEOUT",
    });
    expect(budget.leftMs()).toBe(0);
  });

  it("ARC-06@poc FR 4: a read that fails takes only the time it ran", async () => {
    const w = world([100], "crash");
    const budget = parseBudget(1000);
    await expect(w.parser.parse(file, {}, {}, undefined, budget)).rejects.toThrow();
    expect(budget.leftMs()).toBe(900);
  });

  it("IMP-19@main-flows FR 2: the wait for a turn is not taken from the budget", async () => {
    let clock = 0;
    const limits: number[] = [];
    const release: (() => void)[] = [];
    const isolate = (async (_u: URL, _d: unknown, _t: unknown, given: { timeoutMs: number }) => {
      limits.push(given.timeoutMs);
      await new Promise<void>((done) => release.push(done));
      return { ok: true, value: {} };
    }) as unknown as typeof runIsolated;
    const parser = isolatedStatementParser({ isolate, now: () => clock });
    const budget = parseBudget(1000);
    const other = parser.parse(file);
    const mine = parser.parse(file, {}, {}, undefined, budget);
    await vi.waitFor(() => expect(release).toHaveLength(1));
    clock += 500_000;
    release[0]!();
    await vi.waitFor(() => expect(release).toHaveLength(2));
    release[1]!();
    await Promise.all([other, mine]);
    expect(limits).toEqual([PARSE_LIMITS.timeoutMs, 1000]);
    expect(budget.leftMs()).toBe(1000);
  });

  it.each(reads)(
    "ARC-06@poc FR 4: %s without a budget keeps the whole limit each time",
    async (_name, read) => {
      const w = world([600_000, 600_000]);
      await read(w.parser);
      await read(w.parser);
      expect(w.limits).toEqual([600_000, 600_000]);
    },
  );
});
