import { readFileSync } from "node:fs";
import { join } from "node:path";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { Button } from "../button/Button.tsx";
import { colors } from "../tokens/index.ts";
import { PageHeader } from "./PageHeader.tsx";

/**
 * CMP-10@PoC PageHeader. jsdom has no layout, so the measured widths are set; the styles are read by the browser-like
 * cascade of jsdom from the real stylesheet, the colours from the tokens.
 */
const css = readFileSync(join(process.cwd(), "src/styles/components.css"), "utf8");
const tokens = readFileSync(join(process.cwd(), "src/styles/tokens.css"), "utf8");

beforeAll(() => {
  const style = document.createElement("style");
  style.textContent = css;
  document.head.append(style);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const LONG = "Дуже довга назва сторінки яка точно не вміститься в один рядок навіть зменшена "
  .repeat(2)
  .trim();
const controls = [
  { icon: "download", label: "Експорт" },
  { icon: "settings", label: "Налаштування сторінки" },
] as const;

function measured(client: number, scroll: number) {
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(client);
  vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockReturnValue(scroll);
}

const titleText = () => screen.getByRole("heading", { level: 1 }).querySelector<HTMLElement>(".ws-truncate")!;

describe("CMP-10@PoC PageHeader", () => {
  it("CMP-10@PoC AC2: a title wider than the space is cut off with an ellipsis on one line and gets a tooltip with the full title", () => {
    measured(200, 900);
    render(<PageHeader title={LONG} />);
    const text = titleText();
    const style = getComputedStyle(text);
    expect(style.overflow).toBe("hidden");
    expect(style.textOverflow).toBe("ellipsis");
    expect(style.whiteSpace).toBe("nowrap");
    expect(text.textContent).toBe(LONG);
    fireEvent.mouseEnter(text);
    expect(screen.getByRole("tooltip").textContent).toBe(LONG);
  });

  it("CMP-10@PoC AC2: a title that fits has no tooltip and does not take the focus", () => {
    measured(900, 300);
    render(<PageHeader title="Операції" />);
    const text = titleText();
    fireEvent.mouseEnter(text);
    fireEvent.focus(text);
    expect(screen.queryByRole("tooltip")).toBeNull();
    expect(text.hasAttribute("tabindex")).toBe(false);
  });

  it("CMP-10@PoC AC3: a secondary action beside the primary one is `ink-muted` (566174, light) and has no border until hovered, then `link`", () => {
    render(
      <PageHeader
        title="Операції"
        primary={<Button variant="primary" label="Імпорт" />}
        controls={controls}
      />,
    );
    const secondary = screen.getByRole("button", { name: "Експорт" });
    const style = getComputedStyle(secondary);
    expect(style.color).toBe("var(--ws-ink-muted)");
    expect(style.borderWidth).toBe("0px");
    expect(css).toMatch(/\.ws-page-header \.ws-icon-button:hover \{[^}]*color:\s*var\(--ws-link\)/);
    const token = (name: string) =>
      new RegExp(`--ws-${name}:\\s*#([0-9A-Fa-f]{6})`).exec(tokens)![1]!.toUpperCase();
    expect(token("ink-muted")).toBe("566174");
    expect(colors["ink-muted"].light.toUpperCase()).toBe("#566174");
    expect(token("link")).toBe("1D4E89");
  });

  it("CMP-10@PoC AC4: every secondary control is an icon button with an accessible name and a tooltip, there is no text secondary button and no update time", () => {
    render(
      <PageHeader
        title="Операції"
        subtitle="Березень 2026"
        primary={<Button variant="primary" label="Імпорт" />}
        controls={controls}
        pageControl={{ icon: "info", label: "Про сторінку" }}
      />,
    );
    const header = screen.getByRole("banner");
    const buttons = within(header).getAllByRole("button");
    const primary = within(header).getByRole("button", { name: "Імпорт" });
    const secondary = buttons.filter((b) => b !== primary);
    expect(secondary.map((b) => b.getAttribute("aria-label")).sort()).toEqual(
      ["Експорт", "Налаштування сторінки", "Про сторінку"].sort(),
    );
    for (const b of secondary) {
      expect(b.textContent).toBe("");
      expect(b.querySelector("svg")).not.toBeNull();
      fireEvent.focus(b);
      expect(screen.getByRole("tooltip").textContent).toBe(b.getAttribute("aria-label"));
      fireEvent.blur(b);
    }
    expect(header.textContent).not.toMatch(/оновлен|\d{1,2}:\d{2}/i);
  });
});
