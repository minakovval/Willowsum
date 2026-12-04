import { cleanup, render } from "@testing-library/react";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { resetAuthState } from "../auth/testing.tsx";
import { GoalProjection } from "./goals/GoalProjection.tsx";
import { canProject, projectionSeries } from "./goals/projection.ts";
import type { Goal } from "./goals/model.ts";

/**
 * BUD-05@PoC AC 8: the chart «Проєкція» on the goal card — the series «Зібрано», «План» (dashed to the target on the date)
 * and «Прогноз за темпом» with the legend, on a synthetic goal; the chart itself is `LineChart` (CMP-42).
 */
const eur = (amount: string) => ({ amount, currency: "EUR" });
function goal(over: Record<string, unknown> = {}): Goal {
  return {
    achieved: false,
    collected: eur("1000.00"),
    contributions: [],
    createdOn: "2026-07-14",
    forecastDate: "2027-03-01",
    id: "a0000000-0000-4000-8000-000000000001",
    name: "Відпустка в Італії",
    pace: eur("250.00"),
    part: { accountId: null, freeBalance: null, kind: "marks", startAmount: eur("1000.00") },
    spends: [],
    target: eur("4000.00"),
    targetDate: "2027-07-01",
    ...over,
  } as unknown as Goal;
}
const NAMES = { collected: "Зібрано", plan: "План", forecast: "Прогноз за темпом" };

beforeEach(() => {
  installMatchMedia({ width: 1280 });
  resetAuthState();
});
afterEach(cleanup);

describe("BUD-05@PoC AC8: the chart «Проєкція»", () => {
  it("BUD-05@PoC AC8: a goal for 1 July with 4 000 € and 1 000 € collected shows «Зібрано», «План» (dashed to 4 000 € on 1 July) and «Прогноз за темпом» in the legend", () => {
    const { container } = render(<GoalProjection goal={goal()} today="2026-11-02" />);
    expect(container.querySelector("h3")?.textContent).toBe("Проєкція");
    const legend = [...container.querySelectorAll(".ws-chart-legend-item")].map((li) =>
      (li.textContent ?? "").replace(/\s+/g, " ").trim(),
    );
    expect(legend.map((l) => l.replace(/\s*[\d\u00a0\u202f].*$/, ""))).toEqual([
      "Зібрано",
      "План",
      "Прогноз за темпом",
    ]);
    const series = projectionSeries(goal(), "2026-11-02", NAMES)!;
    expect(series.map((s) => s.name)).toEqual(["Зібрано", "План", "Прогноз за темпом"]);
    // «План»: a straight line to 4 000 € on 1 July; the chart gives the second series its dashed style.
    expect(series[1]!.points.at(-1)).toEqual({ date: "2027-07-01", value: "4000.00" });
    // Straight: every point of «План» lies on the line from the start (1 000 € on 14 July) to 4 000 € on 1 July.
    expect(series[1]!.points[0]).toEqual({ date: "2026-07-14", value: "1000.00" });
    const [p0, p1, pN] = [
      series[1]!.points[0]!,
      series[1]!.points.find((p) => p.date === "2026-11-02")!,
      series[1]!.points.at(-1)!,
    ];
    const d = (a: string, b: string) => (Date.parse(b) - Date.parse(a)) / 86_400_000;
    const expected = 1000 + (3000 * d(p0.date, p1.date)) / d(p0.date, pN.date);
    expect(Math.abs(Number(p1.value) - expected)).toBeLessThan(0.01);
    expect(series[0]!.points.at(-1)).toEqual({ date: "2026-11-02", value: "1000.00" });
    // DS-17: the plan is dashed 4 / 4 and the forecast beside it dotted 1 / 5 (checked in ds17-goal-forecast.test.tsx).
    expect(container.querySelector("path[stroke-dasharray='4 4']")).not.toBeNull();
  });

  it("BUD-05@PoC AC8: «Зібрано» steps by the contributions and the spends and ends at the collected sum, exactly", () => {
    const g = goal({
      collected: eur("1100.10"),
      part: { accountId: null, freeBalance: null, kind: "marks", startAmount: eur("500.00") },
      contributions: [
        { id: "c1", date: "2026-09-01", amount: eur("400.10") },
        { id: "c2", date: "2026-10-01", amount: eur("400.00") },
      ],
      spends: [{ id: "s1", transactionId: "t1", accountId: "x", date: "2026-10-20", amount: eur("200.00") }],
    });
    const [collected] = projectionSeries(g, "2026-11-02", NAMES)!;
    expect(collected!.points).toEqual([
      { date: "2026-07-14", value: "500.00" },
      { date: "2026-09-01", value: "900.10" },
      { date: "2026-10-01", value: "1300.10" },
      { date: "2026-10-20", value: "1100.10" },
      { date: "2026-11-02", value: "1100.10" },
    ]);
  });

  it("BUD-05@PoC AC8: without a pace there is no forecast series; without a date, or achieved, there is no chart at all", () => {
    expect(
      projectionSeries(goal({ forecastDate: null, pace: null }), "2026-11-02", NAMES)!.map((s) => s.id),
    ).toEqual(["collected", "plan"]);
    expect(canProject(goal({ targetDate: null }))).toBe(false);
    expect(canProject(goal({ achieved: true }))).toBe(false);
    const { container } = render(<GoalProjection goal={goal({ targetDate: null })} today="2026-11-02" />);
    expect(container.innerHTML).toBe("");
  });
});
