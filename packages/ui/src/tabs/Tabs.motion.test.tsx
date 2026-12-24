import { fireEvent, render, screen } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { useState } from "react";
import { cssDeclarations, motion } from "../tokens/index.ts";
import { PageTabs } from "./PageTabs.tsx";
import { Tabs, type TabItem } from "./Tabs.tsx";

/**
 * CMP-11@ds and DS-13@ds item 10 on the components (release ds, row C7). jsdom lays nothing out, so every element gets
 * its box from `BOXES` by its label; the real layout and transition: apps/web/e2e/ds13-motion.spec.ts.
 */
const read = (name: string) =>
  readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), `../styles/${name}`), "utf8");
const css = cssDeclarations(read("components.css"));
const value = (selector: string, property: string) =>
  css.find((d) => d.selector === selector && d.property === property && d.atRules.length === 0)?.value;
const V2 = '[data-design="v2"]';

/** Left edge and width of the row and of each tab, by text content. */
const ROW = { left: 100, width: 600 };
const BOXES: Record<string, [number, number]> = {
  Огляд: [104, 52.5],
  Документи4: [136, 98.25],
  "Дуже довга назва вкладки": [760, 190],
  Транзакції: [104, 90],
  "До розбору · 12": [198, 120],
  Пари: [322, 60],
};

beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    const list = this.closest('[role="tablist"]') as HTMLElement | null;
    const scrolled = list?.scrollLeft ?? 0;
    const [left, width] =
      this.getAttribute("role") === "tablist"
        ? [ROW.left, ROW.width]
        : [(BOXES[this.textContent ?? ""]?.[0] ?? 0) - scrolled, BOXES[this.textContent ?? ""]?.[1] ?? 0];
    return { left, width, right: left + width, top: 0, bottom: 0, height: 0, x: left, y: 0 } as DOMRect;
  });
});
afterEach(() => vi.restoreAllMocks());

const TABS: TabItem[] = [
  { id: "overview", label: "Огляд" },
  { id: "documents", label: "Документи", count: 4 },
  { id: "long", label: "Дуже довга назва вкладки" },
];

function Card({ initial = "overview" }: { initial?: string }) {
  const [selected, setSelected] = useState(initial);
  return (
    <Tabs label="Актив" tabs={TABS} selected={selected} onSelect={setSelected} panelId="p">
      <p>Вміст</p>
    </Tabs>
  );
}

/** A measured length as the component writes it. */
const px = (n: number) => `${n}px`;

const bar = () => {
  const row = screen.getByRole("tablist");
  return {
    x: row.style.getPropertyValue("--ws-tab-x"),
    w: row.style.getPropertyValue("--ws-tab-w"),
    moves: row.hasAttribute("data-tab-moves"),
  };
};

describe("CMP-11@ds card tabs: the underline and the row", () => {
  it("CMP-11@ds AC5, FR 5, DS-13@ds AC7, FR 10: the underline takes the chosen tab's exact position and width, slides there only after a change of tab, in 200 ms", () => {
    render(<Card />);
    // First placement: no transition, so nothing slides in from the edge.
    expect(bar()).toEqual({ x: px(4), w: px(52.5), moves: false });
    fireEvent.click(screen.getByRole("tab", { name: "Документи, 4" }));
    expect(bar()).toEqual({ x: px(36), w: px(98.25), moves: true });
    const transition = value(`${V2} .ws-tabs[data-tab-moves]::after`, "transition")!.replace(/\s+/g, " ");
    expect(transition).toBe(
      "transform var(--ws-duration-tab-slide) var(--ws-easing-standard), inline-size var(--ws-duration-tab-slide) var(--ws-easing-standard)",
    );
    expect(motion["duration-tab-slide"]).toBe(200);
    expect(value(`${V2} .ws-tabs::after`, "transition")).toBeUndefined();
    // Reduced motion: the global rule and the token both make it instant (DS-13).
    expect(read("tokens.css")).toMatch(
      /prefers-reduced-motion: reduce\) \{\s*:root \{[^}]*--ws-duration-tab-slide: 0\.01ms;/,
    );
    expect(motion["duration-reduced"]).toBeLessThanOrEqual(1);
  });

  it("CMP-11@ds FR 5: the underline follows a tab that changes its size (a count, a font)", () => {
    const callbacks: (() => void)[] = [];
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(callback: () => void) {
          callbacks.push(callback);
        }
        observe() {}
        disconnect() {}
      },
    );
    render(<Card />);
    BOXES["Огляд"] = [104, 70];
    callbacks.forEach((run) => run());
    expect(bar().w).toBe(px(70));
    BOXES["Огляд"] = [104, 52.5];
    vi.unstubAllGlobals();
  });

  it("CMP-11@ds AC1: → moves the focus to the next tab, selects it (read as selected) and takes the underline there", () => {
    render(<Card />);
    fireEvent.keyDown(screen.getByRole("tab", { name: "Огляд" }), { key: "ArrowRight" });
    const next = screen.getByRole("tab", { name: "Документи, 4" });
    expect(document.activeElement).toBe(next);
    expect(screen.getByRole("tab", { selected: true })).toBe(next);
    expect(bar().w).toBe(px(98.25));
  });

  it("CMP-11@ds FR 10: a selected tab outside the row is scrolled into view, sideways in the row only", () => {
    render(<Card />);
    const row = screen.getByRole("tablist");
    expect(row.scrollLeft).toBe(0);
    fireEvent.click(screen.getByRole("tab", { name: "Дуже довга назва вкладки" }));
    // Right edge 950 in a row that ends at 700.
    expect(row.scrollLeft).toBe(250);
    // The underline is placed in the row's content, so scrolling does not move it off the tab.
    expect(bar().x).toBe(px(660));
    fireEvent.click(screen.getByRole("tab", { name: "Огляд" }));
    expect(row.scrollLeft).toBe(4);
    expect(value(".ws-tabs", "overflow-x")).toBe("auto");
  });

  it("CMP-11@ds FR 10: a page tab row scrolls to its selected tab too", () => {
    render(
      <PageTabs
        label="Транзакції"
        panelId="p"
        selected="long"
        tabs={[
          { id: "a", label: "Транзакції", href: "#/a" },
          { id: "long", label: "Дуже довга назва вкладки", href: "#/b" },
        ]}
      >
        <p>Вміст</p>
      </PageTabs>,
    );
    expect(screen.getByRole("tablist").scrollLeft).toBe(250);
  });

  it("CMP-11@ds FR 5: in a scrolled row the underline stays on the selected tab", () => {
    render(<Card />);
    fireEvent.click(screen.getByRole("tab", { name: "Дуже довга назва вкладки" }));
    fireEvent.click(screen.getByRole("tab", { name: "Огляд" }));
    // Measured while the row was scrolled by 250: the position is in the row's content, not on the screen.
    expect(bar().x).toBe(px(4));
  });

  it("CMP-11@ds FR 10: a render with the same selection leaves the user's own scrolling alone", () => {
    const view = render(<Card />);
    const row = screen.getByRole("tablist");
    row.scrollLeft = 120;
    view.rerender(<Card />);
    expect(row.scrollLeft).toBe(120);
  });

  it("CMP-11@ds FR 10: a resize watches the row and every tab, also a new one, brings the selected tab back into view and stops watching on unmount", () => {
    const observers: { run: () => void; seen: Element[]; off: boolean }[] = [];
    vi.stubGlobal(
      "ResizeObserver",
      class {
        own: (typeof observers)[number];
        constructor(run: () => void) {
          this.own = { run, seen: [], off: false };
          observers.push(this.own);
        }
        observe(el: Element) {
          this.own.seen.push(el);
        }
        disconnect() {
          this.own.off = true;
        }
      },
    );
    const card = (tabs: TabItem[]) => (
      <Tabs label="Актив" tabs={tabs} selected="long" onSelect={() => {}} panelId="p">
        <p>Вміст</p>
      </Tabs>
    );
    const view = render(card(TABS));
    const watched = () => [screen.getByRole("tablist"), ...screen.getAllByRole("tab")];
    expect(observers.at(-1)!.seen).toEqual(watched());
    const row = screen.getByRole("tablist");
    row.scrollLeft = 0;
    observers.at(-1)!.run();
    expect(row.scrollLeft).toBe(250);
    view.rerender(card([...TABS, { id: "new", label: "Пари" }]));
    expect(observers.at(-1)!.seen).toEqual(watched());
    view.unmount();
    expect(observers.every((o) => o.off)).toBe(true);
    vi.unstubAllGlobals();
  });

  it("CMP-11@ds FR 10: only the row scrolls, never the page (no scrollIntoView)", () => {
    const intoView = vi.fn();
    Object.defineProperty(HTMLElement.prototype, "scrollIntoView", { configurable: true, value: intoView });
    render(<Card />);
    fireEvent.click(screen.getByRole("tab", { name: "Дуже довга назва вкладки" }));
    expect(intoView).not.toHaveBeenCalled();
    delete (HTMLElement.prototype as Partial<HTMLElement>).scrollIntoView;
  });

  it("CMP-11@ds FR 1: two variants, their colours only from token roles, digits of one width", () => {
    const { container } = render(<Card />);
    expect(container.querySelector(".ws-tabs")).not.toBeNull();
    const colours = css.filter(
      (d) =>
        /\.ws-(tabs?|page-tabs?)(?![a-z])/.test(d.selector) &&
        /^(color|background|border-color|outline)$/.test(d.property),
    );
    expect(colours.length).toBeGreaterThan(8);
    for (const d of colours) expect(d.value, d.selector).toMatch(/var\(--ws-|transparent/);
    expect(value(".ws-tab__count", "font-variant-numeric")).toBe("tabular-nums");
    expect(value(`${V2} .ws-page-tab`, "font-variant-numeric")).toBe("tabular-nums");
  });

  it("CMP-11@ds FR 8: the labels never wrap to a second line", () => {
    expect(value(".ws-tab", "white-space")).toBe("nowrap");
    expect(value(".ws-page-tab", "white-space")).toBe("nowrap");
    expect(value(".ws-tabs", "flex-wrap")).toBeUndefined();
    expect(value(".ws-tab", "flex")).toBe("none");
  });

  it("CMP-11@ds AC6: the page tabs «Транзакції», «До розбору · 12», «Пари» are underline tabs that lead only to sub-pages of the page; «Пари» has no number", () => {
    render(
      <PageTabs
        label="Транзакції"
        panelId="p"
        selected="tx"
        tabs={[
          { id: "tx", label: "Транзакції", href: "#/money/transactions" },
          { id: "review", label: "До розбору · 12", href: "#/money/transactions/review" },
          { id: "pairs", label: "Пари", href: "#/money/transactions/pairs" },
        ]}
      >
        <p>Вміст</p>
      </PageTabs>,
    );
    const tabs = screen.getAllByRole("tab");
    expect(tabs.map((t) => t.textContent)).toEqual(["Транзакції", "До розбору · 12", "Пари"]);
    for (const tab of tabs) {
      expect(tab.className).toBe("ws-page-tab");
      expect(tab.getAttribute("href")).toMatch(/^#\/money\/transactions/);
    }
    expect(value(`${V2} .ws-page-tab`, "border-radius")).toBe("0");
    expect(value(`${V2} .ws-page-tabs[data-tab-moves]::after`, "transition")).toContain(
      "var(--ws-duration-tab-slide)",
    );
  });
});
