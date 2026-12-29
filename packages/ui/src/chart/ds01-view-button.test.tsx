import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { I18nProvider } from "@willowsum/i18n";
import { Icon, type IconName } from "../icons/Icon.tsx";
import { ChartViewButton, type ChartView } from "./ChartViewButton.tsx";

afterEach(cleanup);

const css = readFileSync(
  resolve(dirname(fileURLToPath(import.meta.url)), "../styles/components.css"),
  "utf8",
);
const rule = (selector: string) =>
  css.match(new RegExp(`\\n${selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} \\{([^}]*)\\}`))?.[1] ?? "";

const NAMES: Record<ChartView, { uk: string; en: string; icon: IconName }> = {
  bars: { uk: "Стовпчики", en: "Columns", icon: "bars" },
  lines: { uk: "Лінії", en: "Lines", icon: "trend" },
  band: { uk: "Смуга", en: "Band", icon: "chart-stacked" },
  donut: { uk: "Кільце", en: "Donut", icon: "pie" },
  waterfall: { uk: "Водоспад", en: "Waterfall", icon: "chart-waterfall" },
  deviation: { uk: "Відхилення", en: "Deviation", icon: "deviation" },
};

/** The sets of the product's cards (FR 27): the built view first, then the planned ones. */
const SETS: readonly (readonly [ChartView, ChartView, ...ChartView[]])[] = [
  ["bars", "lines", "deviation"],
  ["band", "donut", "waterfall"],
  ["bars", "lines"],
  ["lines", "bars"],
];

const SOON = { uk: "Сірі вигляди з'являться пізніше", en: "Greyed views will come later" };

const iconMarkup = (name: IconName) => {
  const { container, unmount } = render(<Icon name={name} size={16} />);
  const markup = container.querySelector("svg")!.innerHTML;
  unmount();
  return markup;
};

describe("DS-01@poc FR27: the chart view button", () => {
  it("DS-01@poc FR27: a compact 28 × 28 icon button with a 44 × 44 hit area, named and tipped «Вигляд: <built view>», that opens a menu, in uk and en", () => {
    const covered = new Set(SETS.flat());
    expect([...covered].sort()).toEqual(Object.keys(NAMES).sort());
    for (const views of SETS) {
      for (const locale of ["uk", "en"] as const) {
        const { container, unmount } = render(
          <I18nProvider initialLocale={locale}>
            <ChartViewButton views={views} />
          </I18nProvider>,
        );
        const name = `${locale === "uk" ? "Вигляд" : "View"}: ${NAMES[views[0]][locale]}`;
        const button = screen.getByRole("button", { name });
        expect(button.hasAttribute("aria-disabled")).toBe(false);
        expect(button.hasAttribute("disabled")).toBe(false);
        expect(button.getAttribute("aria-haspopup")).toBe("menu");
        expect(button.getAttribute("aria-expanded")).toBe("false");
        expect(button.classList.contains("ws-view-button")).toBe(true);
        expect(button.querySelector("svg")!.getAttribute("width")).toBe("16");
        fireEvent.mouseEnter(button);
        expect(screen.getByRole("tooltip").textContent).toBe(name);
        expect(container.textContent).not.toMatch(/(Вигляд|View)(?!:)/);
        unmount();
      }
    }
    const button = rule(".ws-view-button");
    expect(button).toMatch(/inline-size:\s*calc\(var\(--ws-space-5\) \+ var\(--ws-space-1\)\)/);
    expect(button).toMatch(/block-size:\s*calc\(var\(--ws-space-5\) \+ var\(--ws-space-1\)\)/);
    expect(rule(".ws-view-button::after")).toMatch(
      /inset:\s*calc\(\(var\(--ws-space-5\) \+ var\(--ws-space-1\) - var\(--ws-touch-target\)\) \/ 2\)/,
    );
  });

  it("DS-01@poc FR27: the menu lists the card's views with their own icons, the built one ticked, the planned ones greyed with the note; a greyed one cannot be picked by click, Enter or Space", () => {
    for (const views of SETS) {
      for (const locale of ["uk", "en"] as const) {
        const { unmount } = render(
          <I18nProvider initialLocale={locale}>
            <ChartViewButton views={views} />
          </I18nProvider>,
        );
        const name = `${locale === "uk" ? "Вигляд" : "View"}: ${NAMES[views[0]][locale]}`;
        const button = screen.getByRole("button", { name });
        act(() => button.focus());
        fireEvent.click(button);
        const items = screen.getAllByRole("menuitemradio");
        expect(items.map((i) => i.textContent)).toEqual(views.map((v) => NAMES[v][locale]));
        expect(items.map((i) => i.getAttribute("aria-checked"))).toEqual(
          views.map((_, i) => String(i === 0)),
        );
        expect(items.map((i) => i.getAttribute("aria-disabled"))).toEqual(
          views.map((_, i) => (i === 0 ? null : "true")),
        );
        expect(items.map((i) => i.querySelector("svg")!.innerHTML)).toEqual(
          views.map((v) => iconMarkup(NAMES[v].icon)),
        );
        const note = screen.getByText(SOON[locale]);
        for (const item of items.slice(1)) {
          expect(item.getAttribute("aria-describedby")).toBe(note.id);
          expect(item.hasAttribute("disabled")).toBe(false);
        }
        expect(document.activeElement).toBe(items[0]);
        for (let i = 1; i < items.length; i++) {
          fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
          expect(document.activeElement).toBe(items[i]);
          fireEvent.click(items[i]!); // Enter and Space on a native button are a click
          fireEvent.keyDown(items[i]!, { key: "Enter" });
          fireEvent.keyDown(items[i]!, { key: " " });
          expect(screen.getByRole("menu")).toBeTruthy();
          expect(items[i]!.getAttribute("aria-checked")).toBe("false");
          expect(button.getAttribute("aria-label")).toBe(name);
        }
        expect(screen.getByRole("status").textContent).toBe("");
        unmount();
      }
    }
  });
});
