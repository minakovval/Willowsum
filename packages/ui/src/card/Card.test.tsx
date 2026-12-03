import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { colors } from "../tokens/index.ts";
import { Card } from "./Card.tsx";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const here = dirname(fileURLToPath(import.meta.url));
const css = readFileSync(join(here, "..", "styles", "components.css"), "utf8");
const tokens = readFileSync(join(here, "..", "styles", "tokens.css"), "utf8");
const rule = (selector: string) =>
  css.match(new RegExp(`\\n${selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} \\{([^}]*)\\}`))?.[1] ?? "";

const SIXTY = "Накопичувальний рахунок для великих витрат усієї родини на рік";
const mockLayout = (scrollW: number, scrollH: number) => {
  vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockReturnValue(scrollW);
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(100);
  vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(scrollH);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(40);
};

describe("CMP-53@PoC Card", () => {
  it("CMP-53@PoC AC2: a 60-character title that does not fit two lines is cut with an ellipsis and a tooltip with the full title; a title that fits two lines has no tooltip", () => {
    expect(SIXTY.length).toBeGreaterThanOrEqual(60);
    mockLayout(400, 400);
    const cut = render(<Card title={SIXTY} />);
    expect(screen.getByRole("heading", { level: 2, name: SIXTY })).toBeTruthy();
    expect(screen.getByRole("region", { name: SIXTY })).toBeTruthy();
    const title = cut.container.querySelector<HTMLElement>(".ws-card-title .ws-truncate")!;
    expect(title.dataset.fit).toBe("two");
    expect(title.tabIndex).toBe(0);
    fireEvent.focus(title);
    expect(screen.getByRole("tooltip").textContent).toBe(SIXTY);
    expect(css).toMatch(/\.ws-truncate--name\[data-fit="two"\] \{[^}]*line-clamp: 2;/);
    cut.unmount();
    vi.restoreAllMocks();
    mockLayout(50, 30);
    const fits = render(<Card title="Гроші разом" />);
    const short = fits.container.querySelector<HTMLElement>(".ws-card-title .ws-truncate")!;
    fireEvent.focus(short);
    expect(screen.queryByRole("tooltip")).toBeNull();
    expect(short.tabIndex).toBe(-1);
  });

  it("CMP-53@PoC AC4: an account card in the light theme — ground FFFFFF, 1 px E5E5E2 border, 8 px radius, title 13 px weight 500 in capitals in 566174; a state card has a 12 px radius", () => {
    expect(colors["surface-200"].light).toBe("#FFFFFF");
    expect(colors.line.light).toBe("#E5E5E2");
    expect(colors["ink-muted"].light).toBe("#566174");
    expect(tokens).toMatch(/--ws-radius-md: 8px;/);
    expect(tokens).toMatch(/--ws-text-label-size: 0\.8125rem;/);
    expect(tokens).toMatch(/--ws-text-label-weight: 500;/);
    expect(tokens).toMatch(/--ws-text-label-tracking: 0\.08em;/);
    expect(tokens).toMatch(/--ws-space-3: 12px;/);
    const card = rule(".ws-card");
    expect(card).toContain("border: 1px solid var(--ws-line);");
    expect(card).toContain("border-radius: var(--ws-radius-md);");
    expect(card).toContain("background: var(--ws-surface-200);");
    const title = rule(".ws-card-title");
    expect(title).toContain("color: var(--ws-ink-muted);");
    expect(title).toContain("font-size: var(--ws-text-label-size);");
    expect(title).toContain("font-weight: var(--ws-text-label-weight);");
    expect(title).toContain("text-transform: uppercase;");
    expect(rule('.ws-card[data-kind="state"]')).toContain("border-radius: var(--ws-space-3);");
    const { container } = render(<Card title="Поточний" />);
    expect(container.querySelector(".ws-card")!.getAttribute("data-kind")).toBe("default");
    cleanup();
    expect(
      render(<Card title="Порожньо" kind="state" />)
        .container.querySelector(".ws-card")!
        .getAttribute("data-kind"),
    ).toBe("state");
  });
});
