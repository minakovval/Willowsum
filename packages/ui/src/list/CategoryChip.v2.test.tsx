import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { I18nProvider } from "@willowsum/i18n";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CategoryDisc } from "../icons/CategoryIcon.tsx";
import { Icon } from "../icons/Icon.tsx";
import { HideAmountsProvider } from "../privacy/HideAmounts.tsx";
import { CategoryChip, TransactionRow } from "./TransactionRow.tsx";

/** Release ds, row D1: the category chip in design v2 (its icon, its circle and a long name). */
const css = readFileSync(join(import.meta.dirname, "../styles/components.css"), "utf8");

/** The declarations of the first rule whose selector is exactly `selector`. */
function rule(selector: string): string {
  const start = css.indexOf(`\n${selector} {`);
  if (start < 0) throw new Error(`No rule for ${selector}`);
  return css.slice(start, css.indexOf("}", start));
}

const layer = (root: Element, name: "v1" | "main") => root.querySelector(`.ws-glyph-${name}`)?.innerHTML;
const chip = (categoryIcon?: string) =>
  render(
    <I18nProvider>
      <CategoryChip category={{ name: "Кафе і ресторани", categoryIcon, tone: 2 }} />
    </I18nProvider>,
  ).container.querySelector(".ws-tx-category-dot")!;

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("CategoryChip in design v2", () => {
  it("draws the category's own glyph in v2 and keeps the fallback drawing in v1", () => {
    const disc = render(
      <CategoryDisc color="var(--ws-color-action-primary)" icon="coffee" iconTone="white" />,
    ).container;
    const other = render(<Icon name="other" size={16} />).container;
    const dot = chip("coffee");
    expect(layer(dot, "main")).toBe(layer(disc, "main"));
    const v1 = (e: Element) => layer(e, "v1")?.replace(/ws-m-[a-zA-Z0-9_-]+/g, "id");
    expect(v1(dot)).toBe(v1(other));
  });

  it("draws an unknown icon name as «shapes»", () => {
    const known = layer(chip("shapes"), "main");
    cleanup();
    expect(layer(chip("no-such-icon"), "main")).toBe(known);
  });

  it("keeps the icon circle's size and cuts a long name with an ellipsis", () => {
    expect(rule('[data-design="v2"] .ws-tx-category-dot')).toMatch(/flex:\s*none/);
    expect(rule('[data-design="v2"] .ws-tx-category')).toMatch(/min-inline-size:\s*0;/);
    const name = rule('[data-design="v2"] .ws-tx-category-name');
    expect(name).toMatch(/min-inline-size:\s*0;/);
    expect(name).toMatch(/overflow:\s*hidden/);
    expect(name).toMatch(/text-overflow:\s*ellipsis/);
  });

  it("carries the whole name in our tooltip only while it is cut", () => {
    expect(chip().parentElement!.getAttribute("aria-describedby")).toBeNull();
    cleanup();
    vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockReturnValue(200);
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(100);
    const cut = chip().parentElement!;
    fireEvent.mouseEnter(cut);
    expect(screen.getByRole("tooltip").textContent).toBe("Кафе і ресторани");
    expect(cut.hasAttribute("title")).toBe(false);
  });

  it("opens the row by a click on a cut chip", () => {
    vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockReturnValue(200);
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(100);
    const onOpen = vi.fn();
    const { container } = render(
      <I18nProvider>
        <HideAmountsProvider>
          <TransactionRow
            layout="table"
            merchant="Сільпо"
            date="2026-12-09"
            amount={{ value: "-42.90", currency: "EUR" }}
            category={{ name: "Кафе і ресторани" }}
            onOpen={onOpen}
          />
        </HideAmountsProvider>
      </I18nProvider>,
    );
    fireEvent.click(container.querySelector(".ws-tx-category")!);
    expect(onOpen).toHaveBeenCalledTimes(1);
  });
});
