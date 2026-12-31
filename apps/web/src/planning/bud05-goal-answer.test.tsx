import { cleanup, render } from "@testing-library/react";
import { I18nProvider } from "@willowsum/i18n";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { plain, resetAuthState } from "../auth/testing.tsx";
import { GoalProjection } from "./goals/GoalProjection.tsx";
import type { Goal } from "./goals/model.ts";

/** BUD-05@PoC, UX guide 4.8: the chart «Проєкція» also answers in words whether the goal is on track. */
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
    overdue: false,
    pace: eur("250.00"),
    part: { accountId: null, freeBalance: null, kind: "marks", startAmount: eur("1000.00") },
    spends: [],
    target: eur("4000.00"),
    targetDate: "2027-07-01",
    ...over,
  }) as unknown as Goal;

beforeEach(() => {
  installMatchMedia({ width: 1280 });
  resetAuthState();
});
afterEach(cleanup);

const answer = (over: Record<string, unknown> = {}, locale: "uk" | "en" = "uk") => {
  const { container } = render(
    <I18nProvider initialLocale={locale}>
      <GoalProjection goal={goal(over)} today="2026-11-02" />
    </I18nProvider>,
  );
  return plain(container.querySelector(".goal-projection-answer")?.textContent ?? "");
};

describe("BUD-05@poc guide 4.8: the worded answer of the goal chart", () => {
  it("a forecast before the goal's date: in time, with the amount and both dates, the month in full", () => {
    expect(answer()).toBe(
      "Встигаєте: за поточним темпом 4 000,00 € збереться 1 березня 2027 р., це вчасно для цілі на 1 липня 2027 р.",
    );
  });

  it("a forecast on the goal's date is in time", () => {
    expect(answer({ forecastDate: "2027-07-01" })).toMatch(/^Встигаєте:/);
  });

  it("a forecast after the goal's date: later than planned, with both dates", () => {
    expect(answer({ forecastDate: "2027-09-15" })).toBe(
      "Не встигаєте: за поточним темпом 4 000,00 € збереться 15 вересня 2027 р., а це пізніше, ніж заплановано на 1 липня 2027 р.",
    );
  });

  it("no pace: says why — the collected sum has not grown over the months the pace looks at", () => {
    expect(answer({ forecastDate: null, pace: null })).toBe(
      "Прогнозу поки немає, бо за останні 3 місяці зібрана сума не зросла: зібрано 1 000,00 € з 4 000,00 €, а вся сума потрібна до 1 липня 2027 р.",
    );
  });

  it("no pace of a goal younger than those months: counted from the day it was created", () => {
    expect(answer({ forecastDate: null, pace: null, createdOn: "2026-09-01" })).toBe(
      "Прогнозу поки немає, бо відколи створено ціль, зібрана сума не зросла: зібрано 1 000,00 € з 4 000,00 €, а вся сума потрібна до 1 липня 2027 р.",
    );
  });

  it("a pace but no date (further than 100 years): the neutral sentence, without a reason", () => {
    expect(answer({ forecastDate: null, pace: eur("0.01") })).toBe(
      "Прогнозу за темпом поки немає: зібрано 1 000,00 € з 4 000,00 €, а вся сума потрібна до 1 липня 2027 р.",
    );
  });

  it("no forecast and the date has passed: says it was needed", () => {
    const passed = { forecastDate: null, targetDate: "2026-10-01", overdue: true };
    expect(answer({ ...passed, pace: null })).toBe(
      "Прогнозу поки немає, бо за останні 3 місяці зібрана сума не зросла: зібрано 1 000,00 € з 4 000,00 €, а вся сума була потрібна до 1 жовтня 2026 р.",
    );
    cleanup();
    expect(answer({ ...passed, pace: eur("0.01") })).toBe(
      "Прогнозу за темпом поки немає: зібрано 1 000,00 € з 4 000,00 €, а вся сума була потрібна до 1 жовтня 2026 р.",
    );
  });

  it("en: the answer is in English", () => {
    expect(answer({}, "en")).toBe(
      "On track: at the current pace €4,000.00 will be collected on 1 March 2027, in time for the goal date of 1 July 2027.",
    );
    cleanup();
    expect(answer({ forecastDate: null, pace: null }, "en")).toBe(
      "No forecast yet, because the collected amount has not grown in the last 3 months: €1,000.00 of €4,000.00 is collected, and the full amount is needed by 1 July 2027.",
    );
  });
});
