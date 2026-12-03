import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { I18nProvider } from "@willowsum/i18n";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { App } from "./App.tsx";
import { BalanceChartTools } from "./accounts/BalanceChart.tsx";
import { ScheduleChart } from "./debts/ScheduleChart.tsx";
import { resetNavigationSession } from "./routing/session.ts";

/**
 * NFR-08@PoC on the real screens: the skip links and the focus after a route change (FR 2), and the chart view
 * button that is shown inactive (FR 6, AC3). The view: docs/requirements/nfr/NFR-08.poc.md. Synthetic data only.
 */
const go = (hash: string) =>
  act(() => {
    window.location.hash = hash;
    window.dispatchEvent(new HashChangeEvent("hashchange"));
  });
const nav = () => screen.getByRole("navigation", { name: "Основна навігація" });

describe("NFR-08@PoC skip links and focus after navigation", () => {
  beforeEach(() => {
    installMatchMedia({ width: 1280 });
    window.location.hash = "#/";
    localStorage.clear();
    sessionStorage.clear();
    resetNavigationSession();
    vi.spyOn(window, "scrollTo").mockImplementation(() => undefined);
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("NFR-08@PoC FR 2: «Перейти до вмісту» is the first stop and moves focus to the main area; «Перейти до навігації» moves it into the navigation", () => {
    render(<App />);
    const stops = [...document.querySelectorAll<HTMLElement>("a[href], button")];
    expect(stops[0]!.textContent).toBe("Перейти до вмісту");
    expect(stops[1]!.textContent).toBe("Перейти до навігації");
    fireEvent.click(stops[0]!);
    expect(document.activeElement).toBe(screen.getByRole("main"));
    fireEvent.click(stops[1]!);
    expect(nav().contains(document.activeElement)).toBe(true);
  });

  it("NFR-08@PoC FR 2: after every route change focus is on the main area, even when it sat in the navigation", () => {
    render(<App />);
    for (const hash of ["#/planning/goals", "#/money/accounts", "#/planning/budget"]) {
      const link = within(nav()).getAllByRole("link")[0]!;
      act(() => link.focus());
      expect(nav().contains(document.activeElement)).toBe(true);
      go(hash);
      expect(document.activeElement, hash).toBe(screen.getByRole("main"));
    }
  });
});

const eur = (amount: string) => ({ amount, currency: "EUR" });

/** The only rendering a chart view button may have in the PoC (FR 6): inactive, named, does nothing. */
function expectInactiveViewButton(name: string) {
  const buttons = screen.getAllByRole("button", { name });
  expect(buttons).toHaveLength(1);
  const view = buttons[0]!;
  expect(view.getAttribute("aria-disabled")).toBe("true");
  expect(view.hasAttribute("disabled")).toBe(false);
  expect(view.getAttribute("aria-haspopup")).toBeNull();
  expect(view.getAttribute("aria-expanded")).toBeNull();
  const before = document.body.innerHTML;
  fireEvent.click(view);
  fireEvent.keyDown(view, { key: "Enter" });
  fireEvent.keyDown(view, { key: " " });
  expect(document.body.innerHTML).toBe(before);
  expect(screen.queryByRole("menu")).toBeNull();
  expect(screen.queryByRole("switch")).toBeNull();
  expect(screen.queryByRole("tab")).toBeNull();
  expect(screen.queryByRole("radio", { name: /таблиц/i })).toBeNull();
}

describe("NFR-08@PoC chart view button", () => {
  afterEach(cleanup);

  it("NFR-08@PoC AC3: the balance chart of an account card has one view; its view button is inactive, named and does nothing", () => {
    const onRange = vi.fn();
    render(
      <I18nProvider>
        <BalanceChartTools range="3m" onRange={onRange} />
      </I18nProvider>,
    );
    expectInactiveViewButton("Вигляд: Графік");
    expect(onRange).not.toHaveBeenCalled();
  });

  it("NFR-08@PoC AC3: the same on the debt balance chart — «Вигляд: Лінії» is inactive and opens nothing", () => {
    render(
      <I18nProvider>
        <ScheduleChart
          base={[
            { month: "2026-12", balance: eur("1000.00") },
            { month: "2027-01", balance: eur("900.00") },
          ]}
          scenario={[
            { month: "2026-12", balance: eur("1000.00") },
            { month: "2027-01", balance: eur("800.00") },
          ]}
          currency="EUR"
          busy={false}
        />
      </I18nProvider>,
    );
    expectInactiveViewButton("Вигляд: Лінії");
  });

  it("NFR-08@PoC FR 6: in English the button keeps its accessible name and aria-disabled", () => {
    render(
      <I18nProvider initialLocale="en">
        <BalanceChartTools range="3m" onRange={() => undefined} />
      </I18nProvider>,
    );
    expect(screen.getByRole("button", { name: "View: Chart" }).getAttribute("aria-disabled")).toBe("true");
  });
});
