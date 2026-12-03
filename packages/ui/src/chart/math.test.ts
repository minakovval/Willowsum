import {
  addDecimal,
  chooseStep,
  compareDecimal,
  niceScale,
  percentChange,
  stepEnd,
  subDecimal,
} from "./math.ts";

describe("CHT-00@PoC shared chart arithmetic", () => {
  it("CHT-00@PoC AC2: sums are decimal strings added and subtracted exactly, with no floating-point error", () => {
    expect(addDecimal("0.1", "0.2")).toBe("0.3");
    expect(subDecimal("3144.46", "3000")).toBe("144.46");
    expect(subDecimal("2455.99", "3144.46")).toBe("-688.47");
    expect(compareDecimal("1.10", "1.1")).toBe(0);
    expect(percentChange("3288.69", "2496.07")).toBe("31.8");
    expect(percentChange("5", "0")).toBeNull();
    expect(() => addDecimal("1e3", "1")).toThrow(RangeError);
  });

  it("CMP-42@PoC AC5: values from 300 000 to 344 200 give an axis from 290 000 to 350 000, not from zero (DS-15@PoC FR 5)", () => {
    const s = niceScale([300000, 344200], false);
    expect([s.min, s.max]).toEqual([290000, 350000]);
    expect(s.ticks[0]).toBe(290000);
  });

  it("CMP-42@PoC FR scale: the scale is not tied to zero, runs 10 % beyond the data and ends on round ticks (DS-15@PoC FR 5)", () => {
    const s = niceScale([1000, 1100], false);
    expect(s.min).toBeGreaterThan(0);
    expect(s.min).toBeLessThanOrEqual(990);
    expect(s.max).toBeGreaterThanOrEqual(1110);
    expect(s.ticks.every((t) => Number.isInteger(t))).toBe(true);
    expect(niceScale([-20, 50], true).min).toBe(-20);
    expect(niceScale([3, 9], true).min).toBe(0);
  });

  it("CMP-42@PoC FR step: the step is the finest of event, day, week, month, quarter, year with at most 120 points", () => {
    const days = Array.from({ length: 400 }, (_, i) =>
      new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10),
    );
    expect(chooseStep(days.slice(0, 100))).toBe("day"); // a daily series: «Δ д/д» (CHT-01 AC 2)
    expect(chooseStep(days.filter((_, i) => i % 9 === 0).slice(0, 40))).toBe("event"); // scattered events
    expect(chooseStep(days.slice(0, 200))).toBe("week");
    expect(chooseStep(days)).toBe("week");
    const years = Array.from({ length: 300 }, (_, i) => `${1800 + i}-06-01`);
    expect(chooseStep(years)).toBe("year");
    expect(stepEnd("2026-09-23", "week")).toBe("2026-09-27");
    expect(stepEnd("2026-02-10", "month")).toBe("2026-02-28");
    expect(stepEnd("2026-08-10", "quarter")).toBe("2026-09-30");
  });

  it("CHT-01@PoC EC 3: data on one side of zero and close to it get a scale that includes zero when the 10 % margin crosses it", () => {
    const near = niceScale([5, 105], false); // margin 10 reaches below zero
    expect(near.min).toBeLessThanOrEqual(0);
    expect(near.ticks).toContain(0);
    const negative = niceScale([-105, -5], false); // the same on the negative side
    expect(negative.max).toBeGreaterThanOrEqual(0);
    expect(negative.ticks).toContain(0);
    const far = niceScale([300, 400], false); // margin 10 does not reach zero
    expect(far.min).toBeGreaterThan(0);
  });
});
