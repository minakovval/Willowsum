import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { I18nProvider } from "@willowsum/i18n";
import { BarChart } from "./BarChart.tsx";
import { placeTargets } from "./target.tsx";

afterEach(cleanup);

const norm = (s: string | null) => (s ?? "").replace(/\s/g, " ");
const texts = (selector: string) => [...document.querySelectorAll(selector)].map((n) => norm(n.textContent));

function chart(width: number, spent = ["1612", "1894"], plan: (string | null)[] = ["1700", "1780"]) {
  const onBarClick = vi.fn();
  render(
    <I18nProvider initialLocale="uk">
      <BarChart
        label="Витрати і план за періодами"
        width={width}
        currency="EUR"
        categories={spent.map((_v, i) => ({ id: String(i), label: `м${i}`, full: `місяць ${i}` }))}
        series={[{ id: "spent", name: "Витрати", values: spent }]}
        target={{
          name: "План",
          overName: "Понад план",
          values: plan,
          label: (a) => `план ${a}`,
          overLabel: (a) => `понад план ${a}`,
        }}
        onBarClick={onBarClick}
      />
    </I18nProvider>,
  );
  return onBarClick;
}

describe("BUD-06@poc FR 7: a column against the plan", () => {
  it("BUD-06@poc FR 7: a mark per plan, its label, the amount inside the column, the part above the plan named", () => {
    chart(960);
    expect(document.querySelectorAll(".ws-chart-target-mark")).toHaveLength(2);
    expect(texts(".ws-chart-target-label")).toEqual(["план 1 700 €", "план 1 780 €"]);
    expect(texts(".ws-chart-target-inside")).toEqual(["1 612 €", "1 894 €"]);
    expect(texts(".ws-chart-target-over")).toEqual(["понад план 114 €"]);
    expect(document.querySelectorAll(".ws-chart-over")).toHaveLength(1);
    // Not by colour alone: the column's name says it too.
    const second = screen.getAllByRole("button")[1]!;
    expect(norm(second.getAttribute("aria-label"))).toContain("понад план 114,00 €");
    expect(texts(".ws-chart-legend-item")).toEqual(["Витрати", "Понад план", "План"]);
  });

  it("BUD-06@poc FR 7: a column opens from the keyboard", () => {
    const onBarClick = chart(960);
    fireEvent.keyDown(screen.getAllByRole("button")[0]!, { key: "Enter" });
    expect(onBarClick).toHaveBeenCalledWith(0);
  });

  it("BUD-06@poc FR 7: a month without a plan has no mark and no over part", () => {
    chart(960, ["1612", "1894"], [null, null]);
    expect(document.querySelectorAll(".ws-chart-target-mark")).toHaveLength(0);
    expect(document.querySelectorAll(".ws-chart-over")).toHaveLength(0);
  });

  it("BUD-06@poc FR 7: with many periods in a narrow chart the labels give way to the names of the columns", () => {
    const spent = Array.from({ length: 24 }, () => "1894");
    chart(
      360,
      spent,
      spent.map(() => "1780"),
    );
    expect(texts(".ws-chart-target-label, .ws-chart-target-over, .ws-chart-target-inside")).toEqual([]);
    expect(document.querySelectorAll(".ws-chart-target-mark")).toHaveLength(24);
  });

  it("BUD-06@poc FR 7: the labels stand beside the mark, else above the column, else nowhere", () => {
    const at = (band: number) =>
      placeTargets([80, 80], [0, 100], { band, half: 50, left: 0, right: band * 2 }).plan;
    expect(at(300)).toBe("beside");
    expect(at(120)).toBe("above");
    expect(at(60)).toBe("none");
  });

  it("BUD-06@poc FR 7: the marks end sooner so that the last plan keeps its currency sign", () => {
    chart(1030, ["1811", "930", "1703", "1540"], ["1800", "1800", "1800", "1800"]);
    expect(texts(".ws-chart-target-label")).toEqual(Array.from({ length: 4 }, () => "план 1 800 €"));
    expect(texts(".ws-chart-target-over")).toEqual(["понад план 11 €"]);
  });

  it("BUD-06@poc FR 7: at a phone's width the plan is still named above each mark", () => {
    chart(260, ["1612", "1894", "1703"], ["1700", "1780", "1840"]);
    expect(texts(".ws-chart-target-label")).toEqual(["1 700", "1 780", "1 840"]);
  });
});

describe("BUD-06@poc FR 7: the legend of the columns against the plan", () => {
  it("BUD-06@poc FR 7: the key of the columns is filled like the columns, the key of «План» is the line alone, like its mark", () => {
    chart(960);
    const keys = [...document.querySelectorAll(".ws-chart-legend-item")];
    expect(keys[0]!.querySelector(".ws-chart-swatch--target")).not.toBeNull();
    expect(keys[1]!.querySelector(".ws-chart-swatch--target")).toBeNull();
    expect(keys[2]!.querySelector("line")).not.toBeNull();
    expect(keys[2]!.querySelector("[data-marker], .ws-chart-swatch-marker")).toBeNull();
  });
});
