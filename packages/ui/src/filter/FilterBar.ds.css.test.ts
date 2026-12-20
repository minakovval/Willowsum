// @vitest-environment node
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  asDesignV1,
  colorValue,
  CONTRAST_MINIMUM,
  contrastRatio,
  cssDeclarations,
  designTokens,
  layout,
  space,
  THEMES,
  type ThemeName,
} from "../tokens/index.ts";

/**
 * CMP-32@ds FilterBar (the row above a list, the button «Фільтри · N», the chips) and the SelectionBar
 * E2 finding — design v2 (release ds, row C4c part 1) on the stylesheets: a rule as an element inside `[data-design="v2"]` computes it
 * (jsdom resolves no `var()`), and the same rules as design v1 computes them, which must not change. The real
 * rendering at 1280 px: the gallery screenshot (PR body) and apps/web/e2e/ds06-a11y-v2.spec.ts.
 */
const read = (name: string) =>
  readFileSync(fileURLToPath(new URL(`../styles/${name}`, import.meta.url)), "utf8");
const tokensCss = read("tokens.css");
const componentsCss = read("components.css");
const all = cssDeclarations(componentsCss);
const v1 = cssDeclarations(asDesignV1(componentsCss, tokensCss));
const v2 = designTokens("v2");

/** The declarations of the rules whose selector is exactly `selector` (no at-rule). */
function rule(selector: string, list = all): Record<string, string> {
  const out: Record<string, string> = {};
  for (const d of list)
    if (d.atRules.length === 0 && d.selector.split(",").some((p) => p.trim() === selector.trim()))
      out[d.property] = d.value;
  return out;
}

/** The custom properties an element inside `[data-design="v2"]` sees: the root tokens, then the v2 rules. */
const v2Vars = new Map<string, string>();
for (const d of cssDeclarations(`${tokensCss}\n${componentsCss}`))
  if (d.atRules.length === 0 && (d.selector === ":root" || d.selector === '[data-design="v2"]'))
    v2Vars.set(d.property, d.value);

/** `var(--ws-x, fallback)` resolved as design v2 computes it. */
function inV2(value: string): string {
  let out = value;
  for (let guard = 0; guard < 50; guard++) {
    const m = /var\((--ws-[a-z0-9-]+)(?:,\s*([^()]*(?:\([^()]*(?:\([^()]*\))?[^()]*\))?[^()]*))?\)/.exec(out);
    if (!m) return out;
    const own = v2Vars.get(m[1]!);
    out = out.replace(m[0], own !== undefined && own !== "initial" ? own : (m[2] ?? "").trim());
  }
  throw new Error(`cannot resolve ${value}`);
}

/** A length in design v2, in px. */
function px(value: string): number {
  const expr = inV2(value).replace(/px/g, "").replace(/calc/g, "");
  if (!/^[\d\s+\-*/().]+$/.test(expr)) throw new Error(`cannot resolve ${value} → ${expr}`);
  return Function(`return (${expr})`)() as number;
}

const tone = (name: string, theme: ThemeName) => colorValue(v2, name, theme)!;
const ratio = (fg: string, bg: string, theme: ThemeName) => contrastRatio(tone(fg, theme), tone(bg, theme));
const radiusControl = v2.addedRadii["radius-control"]!;
const V2 = '[data-design="v2"]';
const S = (n: 1 | 2 | 3 | 4 | 5 | 7 | 8) => space[`space-${n}`];
const VISIBLE = layout["touch-target"] - S(2);
const HIT = layout["touch-target"];

describe("CMP-32@ds FilterBar (design v2)", () => {
  it("CMP-32@ds FR1, FR3, AC9, AC12: the search field and «Фільтри · N» are 36 px (44 px hit area) with `radius-control` and `surface-200`", () => {
    const button = rule(".ws-filter-button");
    expect(px(button["block-size"]!)).toBe(VISIBLE);
    expect(px(button["border-radius"]!)).toBe(radiusControl);
    expect(button.background).toBe("var(--ws-surface-200)");
    expect(button.border).toBe("1px solid var(--ws-border-control)");
    expect(VISIBLE - 2 * px(rule(".ws-filter-button::after")["inset-block"]!)).toBe(HIT);
    const search = rule(".ws-field-box");
    expect(px(search["border-radius"]!)).toBe(radiusControl);
    expect(px(rule('.ws-field-box[data-size="search"]')["block-size"]!)).toBe(VISIBLE);
  });

  it("CMP-32@ds FR3, AC9: the chip stays 32 px, a pill, `tint-info` under `brand`; the glyph of «×» is 14 px and its hit area 44 × 44 px", () => {
    const chip = rule(".ws-filter-chip");
    expect(px(chip["block-size"]!)).toBe(S(5) + S(2));
    expect(chip.background).toBe("var(--ws-tint-info)");
    expect(chip.color).toBe("var(--ws-brand)");
    const glyph = rule(`${V2} .ws-filter-chip__remove svg`);
    expect(px(glyph["inline-size"]!)).toBe(S(3) + S(1) / 2);
    expect(px(glyph["block-size"]!)).toBe(S(3) + S(1) / 2);
    const remove = px(rule(".ws-filter-chip__remove")["inline-size"]!);
    expect(remove + 2 * Math.abs(px(rule(".ws-filter-chip__remove::after").inset!))).toBe(HIT);
  });

  it("CMP-32@ds FR1, FR3: design v1 keeps `radius-md` on the button and the 16 px glyph (the rule is only in design v2)", () => {
    expect(rule(".ws-filter-button", v1)["border-radius"]).toBe("var(--ws-radius-md)");
    expect(rule(".ws-filter-chip__remove svg", v1)).toEqual({});
  });

  it("CMP-32@ds FR10, AC13: in both themes the chip text is 4.5 : 1 to `tint-info`, the button text to `surface-200`, the borders 3 : 1", () => {
    for (const theme of THEMES) {
      expect(ratio("brand", "tint-info", theme)).toBeGreaterThanOrEqual(CONTRAST_MINIMUM.text);
      expect(ratio("ink", "surface-200", theme)).toBeGreaterThanOrEqual(CONTRAST_MINIMUM.text);
      expect(ratio("ink", "tint-info", theme)).toBeGreaterThanOrEqual(CONTRAST_MINIMUM.text);
      expect(ratio("border-control", "surface-200", theme)).toBeGreaterThanOrEqual(CONTRAST_MINIMUM.ui);
      expect(ratio("ink-muted", "surface-200", theme)).toBeGreaterThanOrEqual(CONTRAST_MINIMUM.text);
    }
  });
});

describe("CMP-73 SelectionBar «оновлюється» (E2 finding, design v2)", () => {
  /** `color-mix(in srgb, on-brand P%, brand)` as the browser computes it. */
  function mixed(theme: ThemeName, percent: number): string {
    const channels = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
    const a = channels(tone("on-brand", theme));
    const b = channels(tone("brand", theme));
    return `#${a
      .map((x, i) =>
        Math.round((x * percent + b[i]! * (100 - percent)) / 100)
          .toString(16)
          .padStart(2, "0"),
      )
      .join("")}`;
  }
  const percentOf = (value: string) => Number(/ (\d+)%/.exec(value)![1]);

  it("E2 / a11y-v2 baseline row C4c: the sum of a bar being updated is 4.5 : 1 to `brand` in both themes (it was 3.87 : 1 in the dark one)", () => {
    const color = rule(`${V2} .ws-selection-sum-updating .ws-tabular`).color!;
    for (const theme of THEMES)
      expect(contrastRatio(mixed(theme, percentOf(color)), tone("brand", theme))).toBeGreaterThanOrEqual(
        CONTRAST_MINIMUM.text,
      );
    expect(
      contrastRatio(
        mixed("dark", percentOf(rule(".ws-selection-sum-updating .ws-tabular").color!)),
        tone("brand", "dark"),
      ),
    ).toBeLessThan(CONTRAST_MINIMUM.text);
  });

  it("E2 / a11y-v2 baseline row C4c: design v1 keeps its value", () => {
    expect(rule(".ws-selection-sum-updating .ws-tabular", v1).color).toContain("60%");
    expect(rule(".ws-selection-sum-updating .ws-tabular", v1).color).not.toBe(
      rule(`${V2} .ws-selection-sum-updating .ws-tabular`).color,
    );
  });
});
