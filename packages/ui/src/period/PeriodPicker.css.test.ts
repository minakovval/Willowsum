// @vitest-environment node
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { colors, radii } from "../tokens/index.ts";

/** CMP-72@PoC: the measures of the picker on the stylesheet (jsdom does not resolve `var(--ws-…)`) and on the tokens they name. */
const css = readFileSync(fileURLToPath(new URL("../styles/components.css", import.meta.url)), "utf8").replace(
  /\/\*[\s\S]*?\*\//g,
  "",
);
const tokensCss = readFileSync(fileURLToPath(new URL("../styles/tokens.css", import.meta.url)), "utf8");
const rule = (selector: string): string =>
  new RegExp(`(?:^|[}{])\\s*${selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*\\{([^}]*)\\}`).exec(
    css,
  )?.[1] ?? "";
const px = (name: string) => Number(new RegExp(`--ws-${name}:\\s*(\\d+)px`).exec(tokensCss)?.[1]);

describe("CMP-72@PoC PeriodPicker styles", () => {
  it("CMP-60@PoC / CMP-32@PoC / CMP-72@PoC (lead decision 2026-12-11): the search, «Фільтри · N» and the period group have the same visible height, 36 px, and the hit area stays 44 px", () => {
    const h = "block-size: calc(var(--ws-touch-target) - var(--ws-space-2));";
    expect(rule(".ws-period-picker")).toContain(h);
    expect(rule(".ws-filter-button")).toContain(h);
    expect(rule('.ws-field-box[data-size="search"]')).toContain(h);
    expect(px("touch-target") - px("space-2")).toBe(36);
  });

  it("CMP-72@PoC AC8: one group 36 px high (the same visible height as the search and «Фільтри · N») with a 1 px `border-control` (7B8494) border, radius 8 and `surface-200`; the two controls are divided by a 1 px `line`; each hit area is 44 px", () => {
    const group = rule(".ws-period-picker");
    expect(group).toContain("block-size: calc(var(--ws-touch-target) - var(--ws-space-2));");
    expect(px("touch-target") - px("space-2")).toBe(36);
    expect(group).toContain("border: 1px solid var(--ws-border-control);");
    expect(colors["border-control"].light).toBe("#7B8494");
    expect(group).toContain("border-radius: var(--ws-radius-md);");
    expect(radii["radius-md"]).toBe(8);
    expect(group).toContain("background: var(--ws-surface-200);");
    expect(rule(".ws-period-current")).toContain("border-inline-start: 1px solid var(--ws-line);");
    // The visible control is not taller than the group; the 44 px hit area is a pseudo-element, not the height.
    expect(rule(".ws-period-button")).not.toContain("min-block-size: var(--ws-touch-target);");
    expect(rule(".ws-period-button")).toContain("block-size: 100%;");
    for (const selector of [".ws-period-button::after", ".ws-period-current .ws-icon-button::after"]) {
      const hit = rule(selector);
      expect(hit).toContain("width: max(100%, var(--ws-touch-target));");
      expect(hit).toContain("height: max(100%, var(--ws-touch-target));");
    }
    expect(px("touch-target")).toBe(44);
  });

  it("CMP-72@PoC AC9: on «Бюджет» the arrows are 36 × 36 px without a border, the period button is 36 px high with a 1 px `border-control` (7B8494) border, and the hit area of each of the three is at least 44 × 44 px", () => {
    const side = "calc(var(--ws-touch-target) - var(--ws-space-2))";
    expect(px("touch-target") - px("space-2")).toBe(36);
    expect(rule(".ws-period-picker--budget")).toContain("border: 0;");
    const arrow = rule(".ws-period-picker--budget .ws-period-current .ws-icon-button");
    expect(arrow).toContain(`inline-size: ${side};`);
    expect(arrow).toContain(`block-size: ${side};`);
    expect(arrow).toContain("position: relative;");
    const button = rule(".ws-period-picker--budget .ws-period-button");
    expect(button).toContain(`block-size: ${side};`);
    expect(button).toContain("border: 1px solid var(--ws-border-control);");
    expect(colors["border-control"].light).toBe("#7B8494");
    expect(button).toContain("border-radius: var(--ws-radius-md);");
    expect(button).toContain("font-weight: 600;");
    expect(button).toContain("position: relative;");
    for (const selector of [
      ".ws-period-picker--budget .ws-period-current .ws-icon-button::after",
      ".ws-period-picker--budget .ws-period-button::after",
    ]) {
      const hit = rule(selector);
      expect(hit).toContain("width: max(100%, var(--ws-touch-target));");
      expect(hit).toContain("height: max(100%, var(--ws-touch-target));");
    }
    expect(px("touch-target")).toBe(44);
  });
});
