// @vitest-environment node
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { radii } from "../tokens/index.ts";

/** CMP-72@poc: the measures of the picker on the stylesheet (jsdom does not resolve `var(--ws-…)`) and on the tokens they name. */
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

describe("CMP-72@poc PeriodPicker styles", () => {
  it("CMP-60@poc / CMP-32@poc / CMP-72@poc (lead decision 2026-12-11): the search, «Фільтри · N» and the period group have the same visible height, 36 px, and the hit area stays 44 px", () => {
    const h = "block-size: calc(var(--ws-touch-target) - var(--ws-space-2));";
    expect(rule(".ws-period-picker")).toContain(h);
    expect(rule(".ws-filter-button")).toContain(h);
    expect(rule('.ws-field-box[data-size="search"]')).toContain(h);
    expect(px("touch-target") - px("space-2")).toBe(36);
  });

  it("CMP-72@poc AC8: the main mode and «Бюджет» are one look — arrows 36 × 36 px without a border, the field 36 px high with a 1 px `border-control` (7B8494) border, radius 8 and `surface-200`", () => {
    const side = "calc(var(--ws-touch-target) - var(--ws-space-2))";
    expect(px("touch-target") - px("space-2")).toBe(36);
    // No modifier of a mode in the stylesheet: the tabs of «Бюджет» cannot look different.
    expect(css).not.toContain("ws-period-picker--");
    expect(rule(".ws-period-picker")).not.toContain("border:");
    const arrow = rule(".ws-period-current > .ws-icon-button");
    expect(arrow).toContain(`inline-size: ${side};`);
    expect(arrow).toContain(`block-size: ${side};`);
    const button = rule(".ws-period-button");
    expect(button).toContain(`block-size: ${side};`);
    expect(button).toContain("border: 1px solid var(--ws-border-control);");
    expect(button).toContain("border-radius: var(--ws-radius-md);");
    expect(radii["radius-md"]).toBe(8);
    expect(button).toContain("background: var(--ws-surface-200);");
    expect(button).toContain("font-weight: 600;");
  });

  it("CMP-72@poc AC9: the hit area of each of the three controls is at least 44 × 44 px", () => {
    expect(rule(".ws-period-current > .ws-icon-button")).toContain("position: relative;");
    expect(rule(".ws-period-button")).toContain("position: relative;");
    for (const selector of [".ws-period-current > .ws-icon-button::after", ".ws-period-button::after"]) {
      const hit = rule(selector);
      expect(hit).toContain("width: max(100%, var(--ws-touch-target));");
      expect(hit).toContain("height: max(100%, var(--ws-touch-target));");
    }
    expect(px("touch-target")).toBe(44);
  });
});
