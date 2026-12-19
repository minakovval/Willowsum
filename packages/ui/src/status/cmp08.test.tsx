import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { I18nProvider } from "@willowsum/i18n";
import { HideAmountsProvider } from "../privacy/HideAmounts.tsx";
import { ListRow } from "../list/ListRow.tsx";
import { colors } from "../tokens/index.ts";
import { DeviationMark } from "./DeviationMark.tsx";

/**
 * CMP-08@poc «Зміна»: the coloured change is the deviation mark of DS-23 family Б (colour says better or
 * worse, the arrow the direction, two steps at 10 %). View: docs/requirements/cmp/CMP-08.poc.md.
 */
const here = dirname(fileURLToPath(import.meta.url));
const css = readFileSync(resolve(here, "../styles/components.css"), "utf8");
const tokens = readFileSync(resolve(here, "../styles/tokens.css"), "utf8");
const light = (name: string) => tokens.match(new RegExp(`--ws-${name}:\\s*(#[0-9A-Fa-f]{6})`))?.[1];
const norm = (s: string | null | undefined) => (s ?? "").replace(/[\u00A0\u202F]/g, " ").trim();
const mark = (props: {
  value: string;
  base: string;
  kind: "expense" | "income";
  amount: string;
  spokenAmount?: string;
}) =>
  render(
    <I18nProvider initialLocale="uk">
      <DeviationMark currency="EUR" {...props} />
    </I18nProvider>,
  );
const shown = (c: HTMLElement) =>
  norm(
    [...c.querySelectorAll("[aria-hidden='true']")]
      .filter((n) => !n.querySelector("[aria-hidden='true']"))
      .map((n) => n.textContent)
      .join(" "),
  );
const inkOf = (c: HTMLElement) => c.querySelector(".ws-deviation-amount")!.getAttribute("data-ink");

afterEach(cleanup);

describe("CMP-08@poc: the change", () => {
  it("CMP-08@poc AC3: a list row with an amount carries exactly one change", () => {
    const { container } = render(
      <I18nProvider initialLocale="uk">
        <HideAmountsProvider initialHidden={false}>
          <ListRow
            title="Іпотека"
            amount={{ value: "-180000.00", currency: "EUR" }}
            delta={{ amount: { value: "-500", currency: "EUR" }, percent: "-0.3" }}
            onOpen={() => undefined}
          />
        </HideAmountsProvider>
      </I18nProvider>,
    );
    expect(container.querySelectorAll(".ws-row-delta")).toHaveLength(1);
    // The amount and the percent of the same change are one change, one element.
    expect(container.querySelectorAll(".ws-delta")).toHaveLength(1);
  });

  it("CMP-08@poc AC4: liabilities down by 500 € (4,17 %) are «▼ 500,00 € · 4,2 %» without «−», in the soft `gain-soft`", () => {
    const { container } = mark({
      value: "11500",
      base: "12000",
      kind: "expense",
      amount: "500,00 € · 4,2 %",
    });
    expect(shown(container)).toBe("▼ 500,00 € · 4,2 %");
    expect(container.textContent).not.toContain("−");
    expect(inkOf(container)).toBe("gain-soft");
    expect(container.querySelector(".ws-status")!.getAttribute("data-ink")).toBe("gain-soft");
    expect(light("gain-soft")).toBe(colors["gain-soft"].light); // value: tokens/tokens.test.ts
    expect(css).toMatch(
      /\.ws-deviation-amount\[data-ink="gain-soft"\]\s*\{\s*color:\s*var\(--ws-gain-soft\)/,
    );
  });

  it("CMP-08@poc AC5: no change over the period is «—» in `brand` 0B2545, announced «без змін»", () => {
    const { container } = mark({ value: "5600", base: "5600", kind: "income", amount: "0,00 €" });
    expect(shown(container)).toBe("—");
    expect(container.querySelector(".ws-status")!.getAttribute("data-ink")).toBe("brand");
    expect(css).toMatch(/\.ws-status\[data-ink="brand"\]\s*\{\s*color:\s*var\(--ws-brand\)/);
    expect(light("brand")).toBe(colors.brand.light); // value: tokens/tokens.test.ts
    expect(norm(container.querySelector(".ws-visually-hidden")!.textContent)).toContain("без змін");
  });

  it("CMP-08@poc AC6: value +12,5 % is saturated `gain` 27704C; spending +10,0 % is still the soft `loss-soft` C34A48", () => {
    const value = mark({ value: "11250", base: "10000", kind: "income", amount: "12,5 %" });
    expect(shown(value.container)).toBe("▲ 12,5 %");
    expect(inkOf(value.container)).toBe("gain");
    expect(light("gain")).toBe(colors.gain.light); // value: tokens/tokens.test.ts
    cleanup();
    const spend = mark({ value: "1100", base: "1000", kind: "expense", amount: "10,0 %" });
    expect(shown(spend.container)).toBe("▲ 10,0 %");
    expect(inkOf(spend.container)).toBe("loss-soft");
    expect(light("loss-soft")).toBe(colors["loss-soft"].light); // value: tokens/tokens.test.ts
  });

  it("CMP-08@poc AC7: the step follows the shown percent: 10,04 % is «▲ 10,0 %» `loss-soft`, 10,06 % is «▲ 10,1 %» `loss`", () => {
    const first = mark({ value: "11004", base: "10000", kind: "expense", amount: "10,0 %" });
    expect(shown(first.container)).toBe("▲ 10,0 %");
    expect(inkOf(first.container)).toBe("loss-soft");
    cleanup();
    const second = mark({ value: "11006", base: "10000", kind: "expense", amount: "10,1 %" });
    expect(shown(second.container)).toBe("▲ 10,1 %");
    expect(inkOf(second.container)).toBe("loss");
    expect(light("loss")).toBe(colors.loss.light); // value: tokens/tokens.test.ts
  });
});
