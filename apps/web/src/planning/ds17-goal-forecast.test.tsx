import { cleanup, render, within } from "@testing-library/react";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { resetAuthState } from "../auth/testing.tsx";
import { GoalProjection } from "./goals/GoalProjection.tsx";
import { projectionSeries } from "./goals/projection.ts";
import type { Goal } from "./goals/model.ts";

/**
 * DS-17@PoC FR 1, FR 2, AC 1 on the goals screen (issue #1048): the chart «Проєкція» takes the plan curve and the forecast
 * from `LineChart` — the «Сьогодні» marker, a solid actual part, the plan dashed and the forecast dotted in `brand`.
 * DS-16@PoC EC 1 (issue #1042): the legend stays inside the card, a long text ends in an ellipsis; the 1280 px case is
 * the Playwright screenshot in the PR body.
 */
const eur = (amount: string) => ({ amount, currency: "EUR" });
const goal = (over: Record<string, unknown> = {}): Goal =>
  ({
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
  }) as unknown as Goal;
const TODAY = "2026-11-02";

beforeEach(() => {
  installMatchMedia({ width: 1280 });
  resetAuthState();
});
afterEach(cleanup);

describe("DS-17@PoC forecast on the goal chart", () => {
  it("DS-17@PoC FR 2: the chart has the «Сьогодні» marker on today's date", () => {
    const { container } = render(<GoalProjection goal={goal()} today={TODAY} />);
    const marker = within(container).getByRole("img", { name: /^Сьогодні, 2\sлистопада\s2026$/ });
    expect(marker.classList.contains("ws-chart-today")).toBe(true);
  });

  it("DS-17@PoC FR 1: «Зібрано» is solid, the plan dashed 4 / 4 and the forecast dotted 1 / 5 in brand, not a second legend entry «Прогноз»", () => {
    const { container } = render(<GoalProjection goal={goal()} today={TODAY} />);
    const path = (id: string, kind?: string) =>
      container.querySelector(`[data-series="${id}"] path${kind ? `[data-part="${kind}"]` : ""}`)!;
    expect(path("collected", "actual").getAttribute("stroke-dasharray")).toBeNull();
    expect(path("plan").getAttribute("stroke-dasharray")).toBe("4 4");
    expect(path("forecast", "forecast").getAttribute("stroke-dasharray")).toBe("1 5");
    expect(path("forecast", "forecast").getAttribute("stroke")).toBe("var(--ws-brand)");
    expect(container.querySelector(".ws-chart-legend-item--forecast")).toBeNull();
  });

  it("DS-17@PoC AC 1: a goal with a forecast shows the marker, the solid actual part and the dotted forecast; the series pass the plan as `plan`", () => {
    const series = projectionSeries(goal(), TODAY, { collected: "З", plan: "П", forecast: "Пр" })!;
    expect(series.find((s) => s.id === "plan")!.plan).toBe(true);
    expect(series.find((s) => s.id === "forecast")!.plan).toBeUndefined();
    const { container } = render(<GoalProjection goal={goal()} today={TODAY} />);
    expect(container.querySelector(".ws-chart-today")).not.toBeNull();
    expect(container.querySelector('path[data-part="forecast"]')).not.toBeNull();
  });

  it("DS-17@PoC AC 1: a goal without a pace has the marker and the plan, and no forecast line", () => {
    const { container } = render(
      <GoalProjection goal={goal({ forecastDate: null, pace: null })} today={TODAY} />,
    );
    expect(container.querySelector(".ws-chart-today")).not.toBeNull();
    expect(container.querySelector('[data-series="forecast"]')).toBeNull();
  });

  it("DS-16@PoC EC 1 (#1042): every legend entry is a row of the legend inside the chart, with a name that can end in an ellipsis", () => {
    const { container } = render(<GoalProjection goal={goal()} today={TODAY} />);
    const legend = container.querySelector(".ws-chart-legend")!;
    expect(legend.closest(".ws-chart")).not.toBeNull();
    const items = legend.querySelectorAll(".ws-chart-legend-item");
    expect(items).toHaveLength(3);
    for (const item of items) expect(item.querySelector(".ws-truncate")).not.toBeNull();
  });
});
