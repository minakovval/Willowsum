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
  space,
  THEMES,
  type ThemeName,
} from "../tokens/index.ts";

/** One hairline frame in the `line` role (the same form as Table.ds.css.test.ts). */
const HAIRLINE = `${1}px solid var(--ws-line)`;

/**
 * Banner, PartialDataBanner, Toast, ToastStack, Tooltip, Popover, Disclosure, Skeleton in design v2 (release ds, row
 * C5a) on the stylesheets, by the ds slices of the shared rules (these components have no `@ds` slice of their own):
 * DS-09@ds radii, DS-06@ds roles, DS-08@ds type, NFR-08@ds contrast. A rule as an element inside `[data-design="v2"]`
 * computes it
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

const radiusBanner = v2.addedRadii["radius-banner"]!;
const radiusMd = v2.radii["radius-md"];

describe("DS-09@ds: radii of the states and windows (design v2)", () => {
  it("DS-09@ds FR3, FR4, AC1: the banner (and so PartialDataBanner, its `warning` tone) is `radius-banner` in design v2 and `radius-md` in design v1", () => {
    expect(px(rule(".ws-banner")["border-radius"]!)).toBe(radiusBanner);
    expect(rule(".ws-banner", v1)["border-radius"]).toBe("var(--ws-radius-md)");
    expect(radiusBanner).toBeGreaterThan(radiusMd);
  });

  it("DS-09@ds FR3, FR4: Toast, Tooltip and Popover are menus and hints, so `radius-md` in both designs; the Skeleton is the one 6 px scale exception", () => {
    for (const selector of [".ws-toast", ".ws-tooltip", ".ws-popover"]) {
      expect(px(rule(selector)["border-radius"]!)).toBe(radiusMd);
      expect(rule(selector, v1)["border-radius"]).toBe(rule(selector)["border-radius"]);
    }
    const skeleton = cssDeclarations(read("base.css")).find(
      (d) => d.selector === ".ws-skeleton" && d.property === "border-radius",
    )!;
    expect(px(skeleton.value)).toBe(radiusMd - space["space-1"] / 2);
  });

  it("DS-09@ds FR5: Tooltip and Popover carry `shadow-popover`, the Toast too; none has a second shadow", () => {
    for (const selector of [".ws-toast", ".ws-tooltip", ".ws-popover"])
      expect(rule(selector)["box-shadow"]).toBe("var(--ws-shadow-popover)");
  });

  it("DS-09@ds FR7: the Toast stands on `layer-toast`, Tooltip and Popover on their own layers, never a number", () => {
    expect(rule(".ws-toast")["z-index"]).toBe("var(--ws-layer-toast)");
    expect(rule(".ws-toast-stack")["z-index"]).toBe("var(--ws-layer-toast)");
    expect(rule(".ws-tooltip")["z-index"]).toBe("var(--ws-layer-top)");
    expect(rule(".ws-popover")["z-index"]).toBe("var(--ws-layer-tooltip)");
  });
});

describe("DS-08@ds: type of the states and windows (design v2)", () => {
  it("DS-08@ds FR1, AC8: the text of Banner, Toast and Tooltip resolves to Onest first in design v2; the tooltip is the `tooltip` size", () => {
    for (const selector of [".ws-banner-title", ".ws-toast", ".ws-tooltip"]) {
      const family = inV2(rule(selector)["font-family"]!);
      expect(family.startsWith('"Onest"')).toBe(true);
    }
    expect(rule(".ws-banner-text")["font-size"]).toBe("var(--ws-text-tooltip-size)");
    expect(rule(".ws-tooltip")["font-size"]).toBe("var(--ws-text-tooltip-size)");
    expect(rule(".ws-toast")["font-size"]).toBe("var(--ws-text-body-size)");
  });
});

describe("DS-06@ds roles and NFR-08@ds contrast of the states and windows (both themes)", () => {
  it("DS-06@ds FR1, FR3: the banner is `surface-inset` with a `line` frame, the inline text and the disclosure are `ink`, none draws a literal colour", () => {
    const banner = rule(".ws-banner");
    expect(banner["background-color"]).toBe("var(--ws-surface-inset)");
    expect(banner.border).toBe(HAIRLINE);
    expect(rule('.ws-banner[data-variant="inline"] .ws-banner-text').color).toBe("var(--ws-ink)");
    expect(rule(".ws-toast")["background-color"]).toBe("var(--ws-ink)");
    expect(rule(".ws-toast").color).toBe("var(--ws-surface-100)");
    expect(rule(".ws-tooltip").background).toBe("var(--ws-surface-200)");
    for (const d of all.filter((x) =>
      /^\.ws-(banner|toast|tooltip|popover|disclosure|skeleton)/.test(x.selector),
    ))
      expect(d.value).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(/i);
  });

  it("NFR-08@ds FR3, DS-06@ds FR4: banner text 4.5 : 1 and the tone markers 3 : 1 on `surface-inset`; Toast and Tooltip text 4.5 : 1", () => {
    for (const theme of THEMES) {
      expect(ratio("ink", "surface-inset", theme)).toBeGreaterThanOrEqual(CONTRAST_MINIMUM.text);
      expect(ratio("ink-muted", "surface-inset", theme)).toBeGreaterThanOrEqual(CONTRAST_MINIMUM.text);
      for (const marker of ["link", "gain", "on-warning", "loss"])
        expect(ratio(marker, "surface-inset", theme)).toBeGreaterThanOrEqual(CONTRAST_MINIMUM.ui);
      expect(ratio("surface-100", "ink", theme)).toBeGreaterThanOrEqual(CONTRAST_MINIMUM.text);
      expect(ratio("ink", "surface-200", theme)).toBeGreaterThanOrEqual(CONTRAST_MINIMUM.text);
    }
  });

  it("NFR-08@ds FR3: the banner frame, Tooltip and Popover frames are `line`, the focus ring of «×» and the actions keeps the `focus` colour 3 : 1", () => {
    expect(rule(".ws-popover").border).toBe(HAIRLINE);
    expect(rule(".ws-tooltip").border).toBe(HAIRLINE);
    expect(rule(".ws-banner-close:focus-visible")["outline"]).toBe(
      "var(--ws-focus-ring-width) solid var(--ws-focus-ring-color)",
    );
    for (const theme of THEMES)
      expect(ratio("focus", "surface-inset", theme)).toBeGreaterThanOrEqual(CONTRAST_MINIMUM.ui);
  });
});
