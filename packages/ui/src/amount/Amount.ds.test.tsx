import { cleanup, render, screen } from "@testing-library/react";
import { I18nProvider } from "@willowsum/i18n";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { HideAmountsProvider } from "../privacy/HideAmounts.tsx";
import { Delta } from "./Delta.tsx";
import { FitAmount, splitCurrency } from "./FitAmount.tsx";

/** CMP-07@ds and CMP-08@ds (release ds, row C4a part 1): the display amount and the change in two steps. */
afterEach(cleanup);

const wrap = (ui: ReactNode) => (
  <I18nProvider>
    <HideAmountsProvider>{ui}</HideAmountsProvider>
  </I18nProvider>
);
const delta = (container: HTMLElement) => container.querySelector<HTMLElement>(".ws-delta")!;
const shown = (container: HTMLElement) =>
  delta(container).firstElementChild!.textContent!.replace(/\u00A0/g, " ");
const spoken = (container: HTMLElement) =>
  delta(container).lastElementChild!.textContent!.replace(/\u00A0/g, " ");

describe("CMP-08@ds: the change colours", () => {
  it("CMP-08@ds AC1: value up 2,4 % is «▲ 2,4 %» with no «+», better and in the soft step, spoken «зросло на 2,4 %»", () => {
    const { container } = render(wrap(<Delta percent="2.4" />));
    expect(shown(container)).toBe("▲ 2,4 %");
    expect(delta(container).dataset["tone"]).toBe("good");
    expect(delta(container).dataset["tier"]).toBe("soft");
    expect(spoken(container).trim()).toBe("зросло на 2,4 %");
  });

  it("CMP-08@ds AC2: value down 1,1 % is «▼ 1,1 %» with no «−», worse and in the soft step", () => {
    const { container } = render(wrap(<Delta percent="-1.1" />));
    expect(shown(container)).toBe("▼ 1,1 %");
    expect(delta(container).dataset["tone"]).toBe("bad");
    expect(delta(container).dataset["tier"]).toBe("soft");
  });

  it("CMP-08@ds AC3: growth and fall differ by the arrow alone, whatever the colour", () => {
    const up = render(wrap(<Delta percent="2.4" />)).container;
    const down = render(wrap(<Delta percent="-2.4" />)).container;
    expect(shown(up)[0]).toBe("▲");
    expect(shown(down)[0]).toBe("▼");
  });

  it("CMP-08@ds AC5: liabilities down by 500,00 € (4,2 %) are «▼ 500,00 € · 4,2 %», better (less is better) and soft", () => {
    const { container } = render(
      wrap(<Delta better="down" amount={{ value: "-500", currency: "EUR", digits: 2 }} percent="-4.17" />),
    );
    expect(shown(container)).toBe("▼ 500,00 € · 4,2 %");
    expect(delta(container).dataset["tone"]).toBe("good");
    expect(delta(container).dataset["tier"]).toBe("soft");
    expect(delta(container).classList.contains("ws-gain")).toBe(true);
  });

  it("CMP-08@ds AC6: no change has the tone `none` (drawn `brand` in design v2) and is read as «без змін»", () => {
    const { container } = render(wrap(<Delta percent="0" />));
    expect(delta(container).dataset["tone"]).toBe("none");
    expect(spoken(container).trim()).toBe("без змін");
  });

  it("CMP-08@ds AC6, FR 1: the no-change marker is «—» in design v2 and «–» in design v1 — two layers, the design shows one", () => {
    const { container } = render(wrap(<Delta percent="0" />));
    const mark = delta(container).firstElementChild!;
    expect(mark.querySelector(".ws-glyph-main")!.textContent).toBe("\u2014");
    expect(mark.querySelector(".ws-glyph-v1")!.textContent).toBe("\u2013");
    expect(
      mark
        .textContent!.replace(/[\u2013\u2014]/g, "")
        .replace(/\u00A0/g, " ")
        .trim(),
    ).toBe("0,0 %");
    expect(shown(render(wrap(<Delta percent="2.4" />)).container)).toBe("▲ 2,4 %");
  });

  it("CMP-08@ds AC7: value up 12,5 % is saturated; spending up 10,0 % is still soft (10 % is inclusive)", () => {
    const value = render(wrap(<Delta percent="12.5" />)).container;
    const spend = render(wrap(<Delta better="down" percent="10.0" />)).container;
    expect(delta(value).dataset["tier"]).toBe("strong");
    expect(delta(value).dataset["tone"]).toBe("good");
    expect(shown(spend)).toBe("▲ 10,0 %");
    expect(delta(spend).dataset["tier"]).toBe("soft");
    expect(delta(spend).dataset["tone"]).toBe("bad");
  });

  it("CMP-08@ds AC8: the step follows the percent as shown — 10,04 % is «10,0 %» and soft, 10,06 % is «10,1 %» and saturated", () => {
    const first = render(wrap(<Delta better="down" percent="10.04" />)).container;
    const second = render(wrap(<Delta better="down" percent="10.06" />)).container;
    expect(shown(first)).toBe("▲ 10,0 %");
    expect(delta(first).dataset["tier"]).toBe("soft");
    expect(shown(second)).toBe("▲ 10,1 %");
    expect(delta(second).dataset["tier"]).toBe("strong");
  });

  it("CMP-08@ds FR 3: a change with no percent has no base to compare with, so it takes the saturated step", () => {
    const { container } = render(wrap(<Delta points="2" />));
    expect(delta(container).dataset["tier"]).toBe("strong");
  });
});

describe("CMP-07@ds: the display amount", () => {
  it("CMP-07@ds AC11: «412 380 €» in uk has the sign after the number, drawn apart so it can be smaller", () => {
    expect(splitCurrency("412 380\u00A0€")).toEqual({ before: "412 380\u00A0", sign: "€", after: "" });
    const { container } = render(wrap(<FitAmount value="412 380 €" compact={null} size="display" />));
    const sign = container.querySelector(".ws-amount-currency")!;
    expect(sign.textContent).toBe("€");
    expect(container.querySelector(".ws-amount")!.textContent!.replace(/\u00A0/g, " ")).toBe("412 380 €");
    expect(container.querySelector(".ws-amount-fit")!.getAttribute("data-size")).toBe("display");
  });

  it("CMP-07@ds AC11: «€412,380» in en has the sign before the number, drawn apart", () => {
    expect(splitCurrency("€412,380")).toEqual({ before: "", sign: "€", after: "412,380" });
    const { container } = render(wrap(<FitAmount value="€412,380" compact={null} size="display" />));
    expect(container.querySelector(".ws-amount")!.firstElementChild!.className).toBe("ws-amount-currency");
  });

  it("CMP-07@ds AC11: the size `l` keeps the sign at the size of the digits — no separate sign element", () => {
    const { container } = render(wrap(<FitAmount value="262 000 €" compact={null} size="amount-l" />));
    expect(container.querySelector(".ws-amount-currency")).toBeNull();
    expect(container.querySelector(".ws-amount-fit")!.hasAttribute("data-size")).toBe(false);
  });

  it("CMP-07@ds AC3: a debt is «−1 240,00 €» with the real minus and no tone class — the amount stays `ink`", () => {
    const { container } = render(wrap(<FitAmount value="−1 240,00 €" compact={null} size="amount-m" />));
    expect(screen.queryByText(/-/)).toBeNull();
    expect(container.textContent!.startsWith("\u2212")).toBe(true);
    expect(container.querySelector(".ws-amount-fit")!.className).not.toMatch(/ws-(gain|loss|muted)/);
  });
});
