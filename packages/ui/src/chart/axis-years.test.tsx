import { cleanup, render } from "@testing-library/react";
import { installMatchMedia } from "../test-utils/matchMedia.ts";
import { LineChart } from "./LineChart.tsx";
import { labelWidth } from "./shared.tsx";

/** UX guide 19.2: an axis that covers more than one calendar year shows the year with 4 digits. */
const chart = (dates: readonly string[], width = 900) => {
  const { container } = render(
    <LineChart
      label="Ціль"
      currency="EUR"
      width={width}
      series={[{ id: "a", name: "A", points: dates.map((date, i) => ({ date, value: String(100 + i) })) }]}
    />,
  );
  return [...container.querySelectorAll("text.ws-chart-axis[text-anchor='middle']")].map((t) => ({
    x: Number(t.getAttribute("x")),
    text: (t.textContent ?? "").replace(/\s+/g, " "),
  }));
};
const days = (from: string, count: number, every = 1) =>
  Array.from({ length: count }, (_, i) =>
    new Date(Date.parse(`${from}T00:00:00Z`) + i * every * 86_400_000).toISOString().slice(0, 10),
  );
const expectApart = (labels: { x: number; text: string }[]) => {
  for (let i = 1; i < labels.length; i++) {
    const [a, b] = [labels[i - 1]!, labels[i]!];
    expect(b.x - a.x).toBeGreaterThanOrEqual((labelWidth(a.text) + labelWidth(b.text)) / 2);
  }
  expect(labels[0]!.x - labelWidth(labels[0]!.text) / 2).toBeGreaterThanOrEqual(0);
};

beforeEach(() => installMatchMedia({ width: 1280 }));
afterEach(cleanup);

describe("UX guide 19.2: the years on the time axis", () => {
  for (const [name, width] of [
    ["wide", 900],
    ["narrow", 360],
  ] as const)
    it(`two years, day steps (${name}): the first label and the first of the new year name it, labels do not collide`, () => {
      const labels = chart(days("2026-11-20", 90), width);
      expect(labels[0]!.text).toMatch(/2026$/);
      const firstNew = labels.findIndex((l) => l.text.endsWith("2027"));
      expect(firstNew).toBeGreaterThan(0);
      expect(labels.filter((l) => /\d{4}$/.test(l.text))).toHaveLength(2);
      expectApart(labels);
    });

  it("two years, week steps: the same", () => {
    const labels = chart(days("2026-03-01", 100, 7));
    expect(labels[0]!.text).toMatch(/2026$/);
    expect(labels.some((l) => l.text.endsWith("2027"))).toBe(true);
    expectApart(labels);
  });

  it("two years, month steps: the year is on the first label and on the first label of each new year", () => {
    const labels = chart(days("2025-10-31", 140, 8));
    expect(labels[0]!.text).toMatch(/2025/);
    for (const year of ["2026", "2027", "2028"]) expect(labels.some((l) => l.text.includes(year))).toBe(true);
    expectApart(labels);
  });

  it("one year: the day labels stay without a year", () => {
    const labels = chart(days("2026-03-01", 60));
    expect(labels.length).toBeGreaterThan(1);
    expect(labels.some((l) => /\d{4}/.test(l.text))).toBe(false);
  });
});
