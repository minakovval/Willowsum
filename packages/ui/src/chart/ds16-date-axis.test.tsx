import { cleanup, render } from "@testing-library/react";
import { I18nProvider } from "@willowsum/i18n";
import { LineChart } from "./LineChart.tsx";
import { SpendingVsBudgetChart } from "./SpendingVsBudgetChart.tsx";

/** DS-16: a date on the time axis keeps the whole short month; only the «р.» of a year is dropped. */
afterEach(cleanup);
const axis = (node: React.ReactNode) =>
  [
    ...render(<I18nProvider initialLocale="uk">{node}</I18nProvider>).container.querySelectorAll(
      "text.ws-chart-axis",
    ),
  ].map((t) => (t.textContent ?? "").replace(/[\u00A0\u202F]/g, " "));

describe("DS-16: the date labels of the time axis", () => {
  it("DS-16: the line chart writes «30 вер.», not «30 ве»", () => {
    const labels = axis(
      <LineChart
        label="Залишок"
        currency="EUR"
        width={520}
        series={[
          {
            id: "s",
            name: "Залишок",
            points: [
              { date: "2026-09-30", value: "100" },
              { date: "2026-10-01", value: "120" },
            ],
          },
        ]}
      />,
    );
    expect(labels).toContain("30 вер.");
  });

  it("DS-16: spending against the budget writes «30 вер.»", () => {
    const labels = axis(
      <SpendingVsBudgetChart
        label="Витрати проти бюджету"
        currency="EUR"
        budget="1000"
        today="2026-09-30"
        width={520}
        days={[
          { date: "2026-09-29", plan: "500", spent: "400", forecast: null, payments: [] },
          { date: "2026-09-30", plan: "1000", spent: "600", forecast: "600", payments: [] },
        ]}
      />,
    );
    expect(labels).toContain("30 вер.");
  });
});
