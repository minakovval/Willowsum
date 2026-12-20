import { act, render, screen, within } from "@testing-library/react";
import { installMatchMedia, setViewport } from "../test-utils/matchMedia.ts";
import { THEME_STORAGE_KEY, ThemeProvider, useTheme } from "./ThemeProvider.tsx";
import { ThemeSwitch } from "./ThemeSwitch.tsx";

function Probe() {
  const { theme, preference } = useTheme();
  return <output data-testid="theme">{`${preference}:${theme}`}</output>;
}

const ui = () =>
  render(
    <ThemeProvider>
      <ThemeSwitch />
      <Probe />
    </ThemeProvider>,
  );

describe("ThemeProvider (DS-11@ds)", () => {
  beforeEach(() => {
    localStorage.clear();
    document.documentElement.removeAttribute("data-theme");
  });

  it("DS-11@ds FR 2: follows the device by default with no data-theme attribute", () => {
    installMatchMedia({ dark: true });
    ui();
    expect(screen.getByTestId("theme").textContent).toBe("system:dark");
    expect(document.documentElement.hasAttribute("data-theme")).toBe(false);
  });

  it("DS-11@ds FR 4, AC3: applies a system change at once in «Як у системі», on the same page (no reload)", () => {
    installMatchMedia({ dark: false });
    const { container } = ui();
    const marker = container.firstChild;
    act(() => setViewport({ dark: true }));
    expect(screen.getByTestId("theme").textContent).toBe("system:dark");
    // Still no attribute: the stylesheet's prefers-color-scheme rule draws the dark theme; the tree was not remounted.
    expect(document.documentElement.hasAttribute("data-theme")).toBe(false);
    expect(container.firstChild).toBe(marker);
  });

  it("DS-11@ds FR 11: the chosen option applies at once — the root attribute changes in the same click, the switch shows it", () => {
    installMatchMedia({ dark: false });
    const { container } = ui();
    const marker = container.firstChild;
    act(() => screen.getByRole("radio", { name: "Темна" }).click());
    expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
    expect((screen.getByRole("radio", { name: "Темна" }) as HTMLInputElement).checked).toBe(true);
    act(() => screen.getByRole("radio", { name: "Як у системі" }).click());
    expect(document.documentElement.hasAttribute("data-theme")).toBe(false);
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBeNull();
    expect(container.firstChild).toBe(marker);
  });

  it("DS-11@ds FR 3: one radio group «Тема» with «Світла», «Темна», «Як у системі», exactly one chosen", () => {
    installMatchMedia({ dark: false });
    ui();
    const group = screen.getByRole("radiogroup", { name: "Тема" });
    const radios = within(group).getAllByRole<HTMLInputElement>("radio");
    expect(radios.map((r) => r.labels?.[0]?.textContent)).toEqual(["Світла", "Темна", "Як у системі"]);
    expect(new Set(radios.map((r) => r.name)).size).toBe(1);
    expect(radios.map((r) => r.checked)).toEqual([false, false, true]);
  });

  it("DS-11@ds FR 3, AC2: keeps a manual «Світла» when the device turns dark, and stores the choice", () => {
    installMatchMedia({ dark: false });
    ui();
    act(() => screen.getByLabelText("Світла").click());
    act(() => setViewport({ dark: true }));
    expect(screen.getByTestId("theme").textContent).toBe("light:light");
    expect(document.documentElement.getAttribute("data-theme")).toBe("light");
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe("light");
  });

  it("DS-11@ds FR 8, AC4: restores «Темна» on the next visit", () => {
    installMatchMedia({ dark: false });
    localStorage.setItem(THEME_STORAGE_KEY, "dark");
    ui();
    expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
    expect((screen.getByLabelText("Темна") as HTMLInputElement).checked).toBe(true);
  });

  it("DS-11@ds EC1: falls back to the system theme when storage is unavailable; the choice still works for this page view", () => {
    installMatchMedia({ dark: true });
    const spy = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    const set = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    ui();
    expect(screen.getByTestId("theme").textContent).toBe("system:dark");
    act(() => screen.getByLabelText("Темна").click());
    expect(screen.getByTestId("theme").textContent).toBe("dark:dark");
    spy.mockRestore();
    set.mockRestore();
  });
});
