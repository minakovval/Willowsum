import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * ARC-03@PoC FR 7 (#1099, #1100): module categories calls `entries` and `release` under its own row lock. The budget
 * reads `today(space)` (module household's database) once, before its own transaction opens — never inside the locked
 * call's transaction. Space in Pacific/Auckland: the first read is 2026-11-15, a second would be 2026-11-16.
 */
const order: string[] = [];
vi.mock("../application/index.ts", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  byId: (x: unknown) => x,
  categoryEntries: vi.fn(async (deps: { today: (h: string) => Promise<string> }, ...rest: unknown[]) => {
    order.push(
      `entries uses ${await deps.today(rest[1] as string)} and ${await deps.today(rest[1] as string)}`,
    );
    return { limit: null, stored: false, planCells: 0 };
  }),
  releaseCategory: vi.fn(async (deps: { today: (h: string) => Promise<string> }) => {
    order.push(`release uses ${await deps.today("hh-1")} and ${await deps.today("hh-1")}`);
    return { result: { limit: null, stored: false, planCells: 0 }, handOffs: [] };
  }),
}));
vi.mock("./http/services.ts", () => ({ handOffNow: vi.fn(async () => undefined) }));
vi.mock("./db/store.ts", () => ({ budgetTx: (q: unknown) => q }));

const { budgetCategoryUsage } = await import("./category-limits.ts");

const reads: string[] = [];
const dates = ["2026-11-15", "2026-11-16"];
const services = {
  audit: {},
  deps: {
    reads: { categories: async () => [] },
    today: async () => {
      order.push("today read");
      reads.push("read");
      return dates[Math.min(reads.length - 1, 1)]!;
    },
  },
} as never;
const db = {
  inHousehold: async (_h: string, work: (q: unknown) => Promise<unknown>) => {
    order.push("transaction begins");
    return work({});
  },
} as never;

beforeEach(() => {
  order.length = 0;
  reads.length = 0;
});

describe("ARC-03@PoC FR 7 (#1100): the budget's category usage reads today before its transaction", () => {
  it("ARC-03@PoC FR 7 (#1099, #1100): entries reads today once, before the transaction, and the use case sees the same date twice", async () => {
    const usage = budgetCategoryUsage(db, services);
    await usage.limits!.entries("hh-1", "cat-1");
    expect(order).toEqual(["today read", "transaction begins", "entries uses 2026-11-15 and 2026-11-15"]);
  });

  it("ARC-03@PoC FR 7 (#1099, #1100): release reads today once, before the transaction, and the use case sees the same date twice", async () => {
    const usage = budgetCategoryUsage(db, services);
    await usage.limits!.release({ householdId: "hh-1" } as never, "cat-1");
    expect(order).toEqual(["today read", "transaction begins", "release uses 2026-11-15 and 2026-11-15"]);
  });

  it("ARC-03@PoC FR 7 (#1100): a failed read of today fails the call before any transaction opens", async () => {
    const failing = {
      ...(services as object),
      deps: {
        reads: { categories: async () => [] },
        today: async () => {
          throw new Error("household unavailable");
        },
      },
    } as never;
    const usage = budgetCategoryUsage(db, failing);
    await expect(usage.limits!.entries("hh-1", "cat-1")).rejects.toThrow("household unavailable");
    expect(order).toEqual([]);
  });
});
