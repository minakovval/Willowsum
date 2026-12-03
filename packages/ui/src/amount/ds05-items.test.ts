// @vitest-environment node
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { displayAmount, editAmount } from "../field/amount.ts";
import { layout, space } from "../tokens/index.ts";
import { placeTooltip } from "../tooltip/Tooltip.tsx";
import { formatCompactAmount, formatCompactNumber } from "./compact.ts";
import { chooseFit, FIT_FULL_MIN, FIT_MIN } from "./fit.ts";

/**
 * DS-05@PoC items 1–11 and criteria 1, 2, 5, 6 and the edge cases, checked on the pure fitting
 * and abbreviation functions and on the stylesheets (what a browser measures is covered by the CMP-07 and
 * CMP-25 component tests; the 40-character name counter is in `CMP-02@PoC AC1`, the sub-pixel behaviour of
 * item 4 needs a browser). The ladder numbers are copied from the DS-05@PoC view.
 */
const css = readFileSync(fileURLToPath(new URL("../styles/components.css", import.meta.url)), "utf8").replace(
  /\/\*[\s\S]*?\*\//g,
  "",
);
const base = readFileSync(fileURLToPath(new URL("../styles/base.css", import.meta.url)), "utf8");
const rule = (selector: string) =>
  css.match(
    new RegExp(`(?:^|\\n)${selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*\\{([^}]*)\\}`),
  )?.[1] ?? "";
const NBSP = " ";
const norm = (s: string) => s.replace(/[\u00A0\u202F]/g, " ");
/** A container that fits text of at most `width` px when a character is 10 px wide at 100 %. */
const box = (width: number) => (text: string, scale: number) => text.length * 10 * scale <= width;
const FULL = "4 512 300 000,00 €";
const SHORT = formatCompactAmount({ value: "4512300000.00", currency: "€", locale: "uk" });

describe("DS-05@PoC long texts and big numbers", () => {
  it("DS-05@PoC FR 1: nothing that may not fit wraps unpredictably: amounts never wrap, one-line text is cut with an ellipsis, not overlapped", () => {
    expect(rule(".ws-amount")).toMatch(/white-space:\s*nowrap/);
    expect(rule(".ws-amount-fit")).toMatch(/white-space:\s*nowrap/);
    expect(rule(".ws-amount-fit")).toMatch(/max-width:\s*100%/);
    const truncate = rule(".ws-truncate");
    expect(truncate).toMatch(/min-inline-size:\s*0/);
    expect(truncate).toMatch(/overflow:\s*hidden/);
    expect(truncate).toMatch(/text-overflow:\s*ellipsis/);
    expect(truncate).toMatch(/white-space:\s*nowrap/);
  });

  it("DS-05@PoC FR 2: the name ladder — one line, one line at 85 %, two lines, then an ellipsis after at most two lines", () => {
    expect(rule('.ws-truncate--name[data-fit="smaller"],\n.ws-truncate--name[data-fit="two"]')).toMatch(
      /font-size:\s*85%/,
    );
    const two = /\n\n\.ws-truncate--name\[data-fit="two"\]\s*\{([^}]*)\}/.exec(css)![1]!;
    expect(two).toMatch(/-webkit-line-clamp:\s*2/);
    expect(two).toMatch(/line-clamp:\s*2/);
    expect(two).toMatch(/white-space:\s*normal/);
    // The first step has no extra rule: the base class is one line with an ellipsis.
    expect(rule(".ws-truncate")).toMatch(/text-overflow:\s*ellipsis/);
  });

  it("DS-05@PoC FR 3: the amount ladder — full, full at 80 %, abbreviated at 80 %, abbreviated shrinking to 55 %; never an ellipsis and never a break", () => {
    expect(FIT_FULL_MIN).toBe(0.8);
    expect(FIT_MIN).toBe(0.55);
    expect(chooseFit(FULL, SHORT, box(1000))).toEqual({ text: FULL, scale: 1, abbreviated: false });
    expect(chooseFit(FULL, SHORT, box(150))).toEqual({ text: FULL, scale: 0.8, abbreviated: false });
    const abbreviated = chooseFit(FULL, SHORT, box(90));
    expect(abbreviated).toEqual({ text: SHORT, scale: 0.8, abbreviated: true });
    for (const width of [90, 70, 50, 20, 1]) {
      const choice = chooseFit(FULL, SHORT, box(width));
      expect(choice.scale).toBeGreaterThanOrEqual(FIT_MIN);
      expect(choice.scale).toBeLessThanOrEqual(1);
      expect(choice.text).not.toMatch(/…|\.\.\./);
      expect(choice.text).not.toMatch(/\n/);
    }
    expect(chooseFit(FULL, SHORT, box(1))).toEqual({ text: SHORT, scale: 0.55, abbreviated: true });
    // Neither the amount nor the fitting box has an ellipsis rule.
    for (const selector of [".ws-amount", ".ws-amount-fit", ".ws-amount-fit > .ws-amount"]) {
      expect(rule(selector)).not.toMatch(/text-overflow/);
    }
  });

  it("DS-05@PoC FR 4: abbreviation is automatic (only when the value does not fit); «always» mode (list rows, chart labels) is the abbreviation function; there is no mode that cuts an amount with an ellipsis", () => {
    // Automatic: a value that fits is never abbreviated, whatever the abbreviated form is.
    expect(chooseFit(FULL, SHORT, () => true).abbreviated).toBe(false);
    // Always: the function gives the abbreviation for any amount from 1 000, and nothing below.
    expect(formatCompactNumber({ value: "128400", locale: "uk" })).toBe(`128,4${NBSP}тис.`);
    expect(formatCompactNumber({ value: "950", locale: "uk" })).toBeNull();
    // Every ladder step result is the full value or the abbreviated one, never a third form.
    for (const width of [1000, 150, 90, 40, 1]) {
      expect([FULL, SHORT]).toContain(chooseFit(FULL, SHORT, box(width)).text);
    }
    // No compact form (a short amount) shrinks the full value, still without an ellipsis.
    const small = chooseFit("12,00 €", null, box(30));
    expect(small.text).toBe("12,00 €");
    expect(small.abbreviated).toBe(false);
    expect(small.scale).toBeGreaterThanOrEqual(FIT_MIN);
  });

  it("DS-05@PoC FR 5: a tooltip is only for what is not fully visible — a full or merely shrunk amount is not abbreviated, so it has no tooltip and no focus", () => {
    for (const width of [1000, 400, 150]) expect(chooseFit(FULL, SHORT, box(width)).abbreviated).toBe(false);
    for (const width of [90, 40, 1]) expect(chooseFit(FULL, SHORT, box(width)).abbreviated).toBe(true);
  });

  it("DS-05@PoC FR 6: the tooltip is at most 320 px wide, a white surface-200 panel with a 1 px line border, radius 8 px, shadow-popover, padding 6 × 10 px, 13/18 px ink, text only", () => {
    const tip = rule(".ws-tooltip");
    expect(space["space-8"] * 5).toBe(320);
    expect(tip).toMatch(/max-inline-size:\s*min\(calc\(var\(--ws-space-8\) \* 5\)/);
    expect(tip).toMatch(/white-space:\s*normal/);
    expect(tip).toMatch(/background:\s*var\(--ws-surface-200\)/);
    expect(tip).toMatch(/border:\s*1px solid var\(--ws-line\)/);
    expect(tip).toMatch(/border-radius:\s*var\(--ws-radius-md\)/);
    expect(tip).toMatch(/box-shadow:\s*var\(--ws-shadow-popover\)/);
    expect(tip).toMatch(/padding:\s*calc\(var\(--ws-space-1\) \* 1\.5\) calc\(var\(--ws-space-1\) \* 2\.5\)/);
    expect(tip).toMatch(/color:\s*var\(--ws-ink\)/);
    expect(tip).toMatch(/font-size:\s*var\(--ws-text-tooltip-size\)/);
    expect(tip).toMatch(/line-height:\s*var\(--ws-text-tooltip-line\)/);
    const tokens = readFileSync(fileURLToPath(new URL("../styles/tokens.css", import.meta.url)), "utf8");
    expect(tokens).toMatch(/--ws-text-tooltip-size:\s*0\.8125rem/);
    expect(tokens).toMatch(/--ws-text-tooltip-line:\s*1\.125rem/);
    // Text only, never an action: the stylesheet gives the tooltip no pointer interaction styling of a control.
    expect(tip).not.toMatch(/cursor:\s*pointer/);
  });

  it("DS-05@PoC FR 7: an input is 40 px tall visibly and never grows with its content; an abbreviated field shows «123,5 квдрлн» and gets the full value on focus", () => {
    expect(layout["touch-target"] - space["space-1"]).toBe(40);
    expect(rule(".ws-field-box")).toMatch(
      /block-size:\s*calc\(var\(--ws-touch-target\) - var\(--ws-space-1\)\)/,
    );
    expect(rule(".ws-field-input")).toMatch(/min-inline-size:\s*0/);
    expect(rule(".ws-field-input")).toMatch(/overflow:\s*hidden/);
    expect(rule(".ws-field-input[data-abbreviated]")).toMatch(
      /border-block-end:\s*1px (?:dotted|dashed) currentColor/,
    );
    expect(norm(formatCompactAmount({ value: "4512300000.00", currency: "", locale: "uk" })!)).toBe(
      "4,51 млрд",
    );
    expect(norm(formatCompactAmount({ value: "123456789012345678.00", currency: "", locale: "uk" })!)).toBe(
      "123,5 квдрлн",
    );
    // Editing shows every digit; the shown text is derived from the state, never the other way round.
    expect(norm(editAmount("uk", "123456789012345678.00", 2))).toBe("123 456 789 012 345 678,00");
    // A value with more digits than the currency has is rounded and flagged, shown as «≈».
    expect(displayAmount("uk", "0.3333", 2).approx).toBe(true);
    expect(displayAmount("uk", "0.33", 2).approx).toBe(false);
  });

  it("DS-05@PoC FR 8: a text field with a value wider than the field cuts it with an ellipsis", () => {
    const input = rule(".ws-field-input");
    expect(input).toMatch(/overflow:\s*hidden/);
    expect(input).toMatch(/text-overflow:\s*ellipsis/);
  });

  it("DS-05@PoC FR 9: a status badge is 20 px tall, never wraps and never grows in height (the ellipsis and tooltip for a long label wait for the full Badge, CMP-18)", () => {
    const badge = rule(".ws-badge");
    expect(badge).toMatch(/white-space:\s*nowrap/);
    expect(badge).toMatch(/block-size:\s*calc\(var\(--ws-space-4\) \+ var\(--ws-space-1\)\)/);
    expect(space["space-4"] + space["space-1"]).toBe(20);
    expect(badge).toMatch(/flex:\s*none/);
  });

  it("DS-05@PoC FR 11: running text is 45 to 75 characters per line (70ch)", () => {
    const measure = Number(/\.ws-prose\s*\{[^}]*max-width:\s*(\d+)ch/.exec(base)![1]);
    expect(measure).toBeGreaterThanOrEqual(45);
    expect(measure).toBeLessThanOrEqual(75);
  });

  it("DS-05@PoC FR 10: a category label on a chart and a legend name is one line with an ellipsis", () => {
    const legend = rule(".ws-chart-legend-item > .ws-muted,\n.ws-chart-legend-button > span");
    expect(legend).toMatch(/text-overflow:\s*ellipsis/);
    expect(legend).toMatch(/white-space:\s*nowrap/);
  });

  it("DS-05@PoC AC1: a card 280 px wide with 4 512 300 000,00 €: the amount first shrinks to 80 %, then «4,51 млрд €» is shown", () => {
    expect(norm(SHORT!)).toBe("4,51 млрд €");
    // A card whose box holds 170 px: the 18-character full value (10 px per character) fits at 80 %, not at 100 %.
    expect(chooseFit(FULL, SHORT, box(170))).toEqual({ text: FULL, scale: 0.8, abbreviated: false });
    expect(chooseFit(FULL, SHORT, box(130))).toEqual({ text: SHORT, scale: 0.8, abbreviated: true });
  });

  it("DS-05@PoC AC2: the abbreviated «12,35 трлн €» carries the full value «12 345 678 901 234,00 €» for the tooltip, and the tooltip is placed above the amount", () => {
    expect(norm(formatCompactAmount({ value: "12345678901234.00", currency: "€", locale: "uk" })!)).toBe(
      "12,35 трлн €",
    );
    expect(chooseFit("12 345 678 901 234,00 €", "12,35 трлн €", box(100)).abbreviated).toBe(true);
    const place = placeTooltip(
      { left: 100, top: 200, width: 80, bottom: 220 },
      { width: 150, height: 30 },
      { width: 1280, height: 800 },
    );
    expect(place.placement).toBe("top");
  });

  it("DS-05@PoC AC5: 123 456 789 012 345 678,00 in a number field is «123,5 квдрлн» when not focused and in full when focused", () => {
    expect(norm(formatCompactNumber({ value: "123456789012345678.00", locale: "uk" })!)).toBe("123,5 квдрлн");
    expect(norm(editAmount("uk", "123456789012345678.00", 2))).toContain("123 456 789 012 345 678");
  });

  it("DS-05@PoC AC6: when the container grows and the full value fits again, the amount is shown in full without abbreviation", () => {
    expect(chooseFit(FULL, SHORT, box(90)).abbreviated).toBe(true);
    expect(chooseFit(FULL, SHORT, box(150))).toEqual({ text: FULL, scale: 0.8, abbreviated: false });
    expect(chooseFit(FULL, SHORT, box(400))).toEqual({ text: FULL, scale: 1, abbreviated: false });
  });

  it("DS-05@PoC EC1: a value above 999 quintillion is «999+ квінтлн»", () => {
    expect(norm(formatCompactNumber({ value: "1000000000000000000000", locale: "uk" })!)).toBe(
      "999+ квінтлн",
    );
    expect(norm(formatCompactNumber({ value: "999000000000000000000", locale: "uk" })!)).toBe(
      "999,0 квінтлн",
    );
  });

  it("DS-05@PoC EC2: a tooltip near the edge of the window is moved inside it and never leaves the screen", () => {
    const view = { width: 1280, height: 800 };
    const tip = { width: 200, height: 30 };
    const right = placeTooltip({ left: 1250, top: 300, width: 20, bottom: 320 }, tip, view);
    expect(right.left + tip.width).toBeLessThanOrEqual(view.width);
    const left = placeTooltip({ left: 0, top: 300, width: 20, bottom: 320 }, tip, view);
    expect(left.left).toBeGreaterThanOrEqual(0);
    const top = placeTooltip({ left: 600, top: 2, width: 20, bottom: 22 }, tip, view);
    expect(top.top).toBeGreaterThanOrEqual(0);
    const bottom = placeTooltip(
      { left: 600, top: 790, width: 20, bottom: 798 },
      { width: 200, height: 60 },
      { width: 1280, height: 800 },
    );
    expect(bottom.top + 60).toBeLessThanOrEqual(view.height);
  });
});
