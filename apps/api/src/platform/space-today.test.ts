import { describe, expect, it } from "vitest";
import { servicesWithTodayOnce, withTodayOnce } from "./space-today.ts";

/**
 * ARC-03@PoC FR 7 (#1099, #1100): `today(space)` is read once per operation, before any transaction. The clock of these
 * tests runs over the midnight of a space in Pacific/Auckland: the first read says 2026-11-15, a second would say
 * 2026-11-16.
 */
const HH = "hh-1";

function midnightToday() {
  const reads: string[] = [];
  const dates = ["2026-11-15", "2026-11-16"];
  return {
    reads,
    today: async (householdId: string) => {
      reads.push(householdId);
      return dates[Math.min(reads.length - 1, dates.length - 1)]!;
    },
  };
}

describe("ARC-03@PoC FR 7 (#1099): withTodayOnce", () => {
  it("ARC-03@PoC FR 7 (#1099): the space's today is read once, and every later call of the operation gets the same date across midnight", async () => {
    const clock = midnightToday();
    const deps = await withTodayOnce({ today: clock.today, other: 1 }, HH);
    expect(clock.reads).toEqual([HH]);
    expect(await deps.today(HH)).toBe("2026-11-15");
    expect(await deps.today(HH)).toBe("2026-11-15");
    expect(clock.reads).toHaveLength(1);
    expect(deps.other).toBe(1);
  });

  it("ARC-03@PoC FR 7 (#1100): the read is finished before the operation's transaction begins", async () => {
    const order: string[] = [];
    const deps = await withTodayOnce(
      {
        today: async (householdId: string) => {
          order.push(`read the time zone of ${householdId}`);
          return "2026-11-15";
        },
      },
      HH,
    );
    order.push("transaction begins");
    await deps.today(HH);
    expect(order).toEqual(["read the time zone of hh-1", "transaction begins"]);
  });

  it("ARC-03@PoC FR 7 (#1099): a failed read fails the operation before it starts, and nothing is cached", async () => {
    await expect(
      withTodayOnce(
        {
          today: async () => {
            throw new Error("household unavailable");
          },
        },
        HH,
      ),
    ).rejects.toThrow("household unavailable");
  });
});

describe("ARC-03@PoC FR 7 (#1099): servicesWithTodayOnce", () => {
  it("ARC-03@PoC FR 7 (#1099): one request shares one read between its handler and helpers; another request reads again", async () => {
    const clock = midnightToday();
    const services = { deps: { today: clock.today } };
    const ctx = {};
    const first = await servicesWithTodayOnce(ctx, services, HH);
    const second = await servicesWithTodayOnce(ctx, services, HH);
    expect(second).toBe(first);
    expect(await first.deps.today(HH)).toBe("2026-11-15");
    expect(clock.reads).toHaveLength(1);
    const next = await servicesWithTodayOnce({}, services, HH);
    expect(await next.deps.today(HH)).toBe("2026-11-16");
    expect(clock.reads).toHaveLength(2);
  });

  it("ARC-03@PoC FR 7 (#1099): a failed read of one request rejects every call of that request", async () => {
    const services = {
      deps: {
        today: async (): Promise<string> => {
          throw new Error("household unavailable");
        },
      },
    };
    const ctx = {};
    await expect(servicesWithTodayOnce(ctx, services, HH)).rejects.toThrow("household unavailable");
    await expect(servicesWithTodayOnce(ctx, services, HH)).rejects.toThrow("household unavailable");
  });
});
