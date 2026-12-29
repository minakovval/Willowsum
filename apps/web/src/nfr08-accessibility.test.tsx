import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { I18nProvider } from "@willowsum/i18n";
import { ChartViewButton } from "@willowsum/ui";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { App } from "./App.tsx";
import { resetNavigationSession } from "./routing/session.ts";

/**
 * NFR-08@poc on the real screens: the skip links and the focus after a route change (FR 2), and the planned
 * views of the chart view button, which are inactive (FR 6, AC3). The view: docs/requirements/nfr/NFR-08.poc.md. Synthetic data only.
 */
const go = (hash: string) =>
  act(() => {
    window.location.hash = hash;
    window.dispatchEvent(new HashChangeEvent("hashchange"));
  });
const nav = () => screen.getByRole("navigation", { name: "Основна навігація" });

describe("NFR-08@poc skip links and focus after navigation", () => {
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

  it("NFR-08@poc FR 2: «Перейти до вмісту» is the first stop and moves focus to the main area; «Перейти до навігації» moves it into the navigation", () => {
    render(<App />);
    const stops = [...document.querySelectorAll<HTMLElement>("a[href], button")];
    expect(stops[0]!.textContent).toBe("Перейти до вмісту");
    expect(stops[1]!.textContent).toBe("Перейти до навігації");
    fireEvent.click(stops[0]!);
    expect(document.activeElement).toBe(screen.getByRole("main"));
    fireEvent.click(stops[1]!);
    expect(nav().contains(document.activeElement)).toBe(true);
  });

  it("NFR-08@poc FR 2: after every route change focus is on the main area, even when it sat in the navigation", () => {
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

/** A planned view is inactive (FR 6): reached by keyboard, named, aria-disabled with the reason, does nothing. */
describe("NFR-08@poc chart view button", () => {
  afterEach(cleanup);

  it("NFR-08@poc AC3: the built view and the planned ones are reached by keyboard; a planned one is aria-disabled, described by the note and does nothing", () => {
    render(
      <I18nProvider>
        <ChartViewButton views={["bars", "lines"]} />
      </I18nProvider>,
    );
    const view = screen.getByRole("button", { name: "Вигляд: Стовпчики" });
    act(() => view.focus());
    fireEvent.keyDown(view, { key: "ArrowDown" });
    const [built, planned] = screen.getAllByRole("menuitemradio");
    expect(document.activeElement).toBe(built);
    fireEvent.keyDown(built!, { key: "ArrowDown" });
    expect(document.activeElement).toBe(planned);
    expect(planned!.getAttribute("aria-disabled")).toBe("true");
    expect(planned!.hasAttribute("disabled")).toBe(false);
    expect(document.getElementById(planned!.getAttribute("aria-describedby")!)!.textContent).toBe(
      "Сірі вигляди з'являться пізніше",
    );
    fireEvent.click(planned!);
    expect(screen.getByRole("menu")).toBeTruthy();
    expect(planned!.getAttribute("aria-checked")).toBe("false");
  });

  it("NFR-08@poc FR 6: in English the button and the greyed view keep their accessible names and aria-disabled", () => {
    render(
      <I18nProvider initialLocale="en">
        <ChartViewButton views={["bars", "lines"]} />
      </I18nProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "View: Columns" }));
    expect(screen.getByRole("menuitemradio", { name: "Lines" }).getAttribute("aria-disabled")).toBe("true");
    expect(screen.getByText("Greyed views will come later")).toBeTruthy();
  });
});
