import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { I18nProvider } from "@willowsum/i18n";
import { Icon } from "../icons/Icon.tsx";
import { CHART_VIEWS, ChartViewButton, type ChartView } from "./ChartViewButton.tsx";

afterEach(cleanup);

const css = readFileSync(
  resolve(dirname(fileURLToPath(import.meta.url)), "../styles/components.css"),
  "utf8",
);
const rule = (selector: string) =>
  css.match(new RegExp(`\\n${selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} \\{([^}]*)\\}`))?.[1] ?? "";

const NAMES: Record<ChartView, { uk: string; en: string; icon: "bars" | "trend" }> = {
  bars: { uk: "Вигляд: Стовпчики", en: "View: Columns", icon: "bars" },
  band: { uk: "Вигляд: Смуга", en: "View: Band", icon: "bars" },
  lines: { uk: "Вигляд: Лінії", en: "View: Lines", icon: "trend" },
  chart: { uk: "Вигляд: Графік", en: "View: Chart", icon: "trend" },
};

describe("DS-01@PoC FR27: the chart view button", () => {
  it("DS-01@PoC FR27: a compact 28 × 28 icon button with a 44 × 44 hit area, the view's icon, aria-disabled (not disabled), name and tooltip «Вигляд: <current view>» in uk and en", () => {
    expect([...CHART_VIEWS].sort()).toEqual(Object.keys(NAMES).sort());
    for (const view of CHART_VIEWS) {
      for (const locale of ["uk", "en"] as const) {
        const { container, unmount } = render(
          <I18nProvider initialLocale={locale}>
            <ChartViewButton view={view} />
          </I18nProvider>,
        );
        const name = NAMES[view][locale];
        const button = screen.getByRole("button", { name });
        expect(button.getAttribute("aria-disabled")).toBe("true");
        expect(button.hasAttribute("disabled")).toBe(false);
        expect(button.getAttribute("aria-haspopup")).toBeNull();
        expect(button.classList.contains("ws-icon-button")).toBe(true);
        expect(button.classList.contains("ws-chart-view")).toBe(true);
        const icon = render(<Icon name={NAMES[view].icon} size={20} inButton />);
        expect(button.querySelector("svg")!.innerHTML).toBe(icon.container.querySelector("svg")!.innerHTML);
        icon.unmount();
        fireEvent.mouseEnter(button);
        expect(screen.getByRole("tooltip").textContent).toBe(name);
        expect(container.textContent).not.toMatch(/Вигляд|View/);
        unmount();
      }
    }
    const compact = rule(".ws-chart-view.ws-icon-button");
    expect(compact).toMatch(/min-width:\s*calc\(var\(--ws-space-5\) \+ var\(--ws-space-1\)\)/);
    expect(compact).toMatch(/min-height:\s*calc\(var\(--ws-space-5\) \+ var\(--ws-space-1\)\)/);
    expect(rule(".ws-chart-view.ws-icon-button::after")).toMatch(
      /inset:\s*calc\(\(var\(--ws-space-5\) \+ var\(--ws-space-1\) - var\(--ws-touch-target\)\) \/ 2\)/,
    );
    expect(css).toMatch(
      /\.ws-chart-view\.ws-icon-button\[aria-disabled="true"\][^{]*\{[^}]*cursor:\s*not-allowed/,
    );
  });

  it("DS-01@PoC FR27: hover, keyboard focus and click show the tooltip and open no view menu", () => {
    render(
      <I18nProvider>
        <ChartViewButton view="bars" />
      </I18nProvider>,
    );
    const button = screen.getByRole("button", { name: "Вигляд: Стовпчики" });
    act(() => button.focus());
    expect(document.activeElement).toBe(button);
    expect(screen.getByRole("tooltip").textContent).toBe("Вигляд: Стовпчики");
    fireEvent.click(button);
    fireEvent.keyDown(button, { key: "Enter" });
    fireEvent.keyDown(button, { key: " " });
    expect(screen.queryByRole("menu")).toBeNull();
    expect(button.getAttribute("aria-expanded")).toBeNull();
  });
});
