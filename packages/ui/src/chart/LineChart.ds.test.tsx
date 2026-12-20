import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { I18nProvider } from "@willowsum/i18n";
import { LineChart } from "./LineChart.tsx";

/**
 * DS-07@ds items 6, 7 and DS-16@ds FR11 (CHT-01@ds FR3, AC10, AC11) on the line chart — the markup design v2 draws
 * from (release ds, row C6 part 1; the owner's answer Q-108: a step point appears on hover and focus, the last point
 * is always visible). The rules that draw it are checked in `LineChart.ds.css.test.ts`.
 */
afterEach(cleanup);

const dates = ["2026-07-31", "2026-08-31", "2026-09-30", "2026-10-31"];
const series = (id: string, base: number) => ({
  id,
  name: id,
  points: dates.map((date, i) => ({ date, value: String(base + i * 100) })),
});
function chart(ids: string[] = ["a"]) {
  return render(
    <I18nProvider initialLocale="uk">
      <LineChart
        label="Залишки рахунків"
        series={ids.map((id, i) => series(id, 1000 + i * 500))}
        currency="EUR"
        width={480}
        area
      />
    </I18nProvider>,
  );
}

describe("DS-16@ds FR11, CHT-01@ds FR3: the line and the area under it", () => {
  it("DS-16@ds FR11, DS-07@ds FR6, FR7: the first series line carries its tone and the `chart-line` weight mark", () => {
    const { container } = chart();
    const line = container.querySelector("[data-series] path.ws-chart-line")!;
    expect(line.getAttribute("data-tone")).toBe("brand-2");
    expect(line.getAttribute("data-weight")).toBe("line");
  });

  it("DS-16@ds FR11, DS-07@ds FR6, FR7: the area has a gradient `chart-area` of `chart-cat-1` from the top to the bottom opacity token", () => {
    const { container } = chart();
    const area = container.querySelector<SVGPathElement>("path.ws-chart-area")!;
    expect(area.style.getPropertyValue("--ws-chart-area-fill")).toMatch(/^url\(#ws-chart-area-/);
    const stops = [...container.querySelectorAll("stop")] as SVGStopElement[];
    expect(stops.map((s) => s.style.stopOpacity)).toEqual([
      "var(--ws-chart-area-top)",
      "var(--ws-chart-area-bottom)",
    ]);
    expect(stops.every((s) => s.style.stopColor === "var(--ws-chart-cat-1)")).toBe(true);
    expect(area.getAttribute("fill-opacity")).toBe("var(--ws-chart-area-opacity)");
  });

  it("DS-16@ds FR11, DS-07@ds FR6, FR7: the legend swatch of the first series carries its tone", () => {
    const { container } = chart();
    expect(container.querySelector(".ws-chart-swatch-stroke")!.getAttribute("data-tone")).toBe("brand-2");
    expect(container.querySelector(".ws-chart-swatch-marker")!.getAttribute("data-tone")).toBe("brand-2");
  });
});

describe("DS-16@ds FR11, CHT-01@ds AC10, AC11, Q-108: step points on hover and focus, the last point always", () => {
  it("CHT-01@ds AC10, Q-108: without hover and focus no step point is drawn and each series has its last marker", () => {
    const { container } = chart();
    expect(container.querySelector(".ws-chart-marker-point")).toBeNull();
    expect(container.querySelectorAll(".ws-chart-marker-last")).toHaveLength(1);
  });

  it("CHT-01@ds AC11, Q-108: focus on a step draws its point on every series; leaving removes it and the last marker stays", () => {
    const { container } = chart(["a", "b"]);
    const group = screen.getByRole("group", { name: "Залишки рахунків" });
    fireEvent.focus(group);
    fireEvent.keyDown(group, { key: "ArrowLeft" });
    expect(container.querySelectorAll("circle.ws-chart-marker-v2")).toHaveLength(2);
    fireEvent.keyDown(group, { key: "Escape" });
    fireEvent.blur(group);
    expect(container.querySelector(".ws-chart-marker-point")).toBeNull();
    expect(container.querySelectorAll(".ws-chart-marker-last")).toHaveLength(2);
  });

  it("CHT-01@ds AC10: with 4 and more series only the highlighted one has a last marker, the rest a minor mark", () => {
    const { container } = chart(["a", "b", "c", "d"]);
    expect(container.querySelectorAll(".ws-chart-marker-last")).toHaveLength(1);
    expect(container.querySelectorAll(".ws-chart-marker-minor")).toHaveLength(3);
  });
});
