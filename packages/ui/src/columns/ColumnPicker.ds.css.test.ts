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
 * CMP-63@ds ColumnPicker, CMP-62@ds FR 1 (the button over the table), the panel under a table and the page-size list of
 * Pagination — design v2 (release ds, row C4b part 2) on the stylesheets: a rule as an element inside `[data-design="v2"]` computes it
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
const radiusCard = v2.addedRadii["radius-card"]!;
const V2 = '[data-design="v2"]';

const S = (n: 1 | 2 | 3 | 4 | 7 | 8) => space[`space-${n}`];
const BUTTON = layout["touch-target"] - S(2);
const GLYPH = S(1) * 5;
const ROW = S(1) * 9;

describe("CMP-63@ds / CMP-62@ds: the two buttons over the table (design v2)", () => {
  it("CMP-63@ds FR1, AC5 / CMP-62@ds FR1, AC4: «Сортувати» and «Колонки» are 36 px icon buttons with `radius-control` and a 20 px glyph", () => {
    const button = rule(".ws-icon-button");
    expect(px(button["min-width"]!)).toBe(BUTTON);
    expect(px(button["min-height"]!)).toBe(BUTTON);
    expect(px(button["border-radius"]!)).toBe(radiusControl);
    expect(button.color).toBe("var(--ws-ink-muted)");
    const glyph = rule(`${V2} .ws-toolbar-sort .ws-icon-button svg`);
    expect(px(glyph["inline-size"]!)).toBe(GLYPH);
    expect(px(glyph["block-size"]!)).toBe(GLYPH);
  });

  it("CMP-62@ds FR1: over the table «Сортувати» is shown in design v2 and hidden in design v1", () => {
    expect(rule(".ws-toolbar-sort[hidden]").display).toBe("none");
    expect(rule(`${V2} .ws-toolbar-sort[hidden]`).display).toBe("contents");
  });
});

describe("CMP-63@ds ColumnPicker panel (design v2)", () => {
  it("CMP-63@ds FR2, FR3, AC5: 240 px wide, 12 px padding; the title is a `label` in `ink-muted`, a row and its checkbox row are 36 px, the reset stands under a `line` divider", () => {
    const panel = rule(".ws-column-picker .ws-popover");
    expect(px(panel["inline-size"]!)).toBe(S(8) * 3 + S(7));
    expect(px(panel.padding!)).toBe(S(3));
    expect(rule(`${V2} .ws-column-picker-title`)).toEqual({
      color: "var(--ws-ink-muted)",
      "font-weight": "var(--ws-text-label-weight)",
    });
    expect(px(rule(`${V2} .ws-column-picker-list li`)["min-block-size"]!)).toBe(ROW);
    expect(px(rule(`${V2} .ws-column-picker-reset`)["min-block-size"]!)).toBe(ROW);
    expect(rule(`${V2} .ws-column-picker-list`)["border-block-end"]).toBe(`${1}px solid var(--ws-line)`);
    expect(rule(".ws-column-picker-list li:hover").background).toBe("var(--ws-surface-300)");
  });

  it("CMP-63@ds FR2, FR3: the checkbox square is 20 px with `radius-sm` and a 1.5 px `border-control`, the selected one `brand` with `on-brand`", () => {
    expect(px(rule(V2)["--ws-checkbox-size"]!)).toBe(S(4) + S(1));
    const box = rule(".ws-checkbox-box");
    expect(box["border-radius"]).toBe("var(--ws-radius-sm)");
    expect(box.border).toContain("var(--ws-border-control)");
    expect(rule('.ws-checkbox[data-state="checked"] .ws-checkbox-box').background).toBe("var(--ws-brand)");
  });

  it("CMP-63@ds FR4, AC2: a required column's checkbox is `disabled-bg` without a border, its mark and name `disabled-ink`, and the cursor is «not allowed»", () => {
    const row = rule('.ws-checkbox[data-disabled="true"] .ws-checkbox-row');
    expect(row.color).toBe("var(--ws-disabled-ink)");
    expect(row.cursor).toBe("not-allowed");
    const box = rule('.ws-checkbox[data-disabled="true"] .ws-checkbox-box');
    expect(box.background).toBe("var(--ws-disabled-bg)");
    expect(box["border-color"] ?? box.border).toMatch(/transparent|none|0/);
  });

  it("CMP-63@ds FR8, AC6: in both themes the names are 4.5 : 1 to the panel, a disabled name 4.5 : 1 to `disabled-bg`, the box border 3 : 1", () => {
    for (const theme of THEMES) {
      expect(ratio("ink", "surface-200", theme)).toBeGreaterThanOrEqual(CONTRAST_MINIMUM.text);
      expect(ratio("ink-muted", "surface-200", theme)).toBeGreaterThanOrEqual(CONTRAST_MINIMUM.text);
      expect(ratio("disabled-ink", "disabled-bg", theme)).toBeGreaterThanOrEqual(CONTRAST_MINIMUM.text);
      expect(ratio("border-control", "surface-200", theme)).toBeGreaterThanOrEqual(CONTRAST_MINIMUM.ui);
    }
  });
});

describe("Pagination and the panel under a table (design v2)", () => {
  it("CMP-26@ds FR7: the page-size list is 36 px with `radius-control`; disabled it keeps the full colour (E2 finding, 4.5 : 1)", () => {
    const select = rule(`${V2} .ws-pagination__select`);
    expect(px(select["block-size"]!)).toBe(ROW);
    expect(px(select["border-radius"]!)).toBe(radiusControl);
    expect(rule(`${V2} .ws-pagination__select:disabled`).opacity).toBe("1");
    expect(rule(".ws-pagination__select:disabled").color).toBe("var(--ws-disabled-ink)");
    for (const theme of THEMES)
      expect(ratio("disabled-ink", "disabled-bg", theme)).toBeGreaterThanOrEqual(CONTRAST_MINIMUM.text);
  });

  it("CMP-26@ds FR7: the panel under a table has `radius-card` and a 36 px button in design v2, `radius-md` in design v1", () => {
    const panel = rule(".ws-dtable-panel");
    expect(px(panel["border-radius"]!)).toBe(radiusCard);
    expect(rule(".ws-dtable-panel", v1)["border-radius"]).toBe("var(--ws-radius-md)");
    expect(px(rule(`${V2} .ws-dtable-panel .ws-button`)["min-height"]!)).toBe(ROW);
  });
});
