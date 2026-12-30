// @vitest-environment node
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  accentUsageViolations,
  asDesignV1,
  colorValue,
  CONTRAST_MINIMUM,
  contrastRatio,
  cssDeclarations,
  designTokens,
  layout,
  THEMES,
  type ThemeName,
} from "../tokens/index.ts";

/**
 * CMP-01@ds Button, DS-14@ds FR 5 and 7, DS-09@ds FR 4, DS-08@ds (`action` 500) — the «Дія і введення» look of design
 * v2 (release ds, row C3a part 1) on the stylesheets: a rule as an element inside `[data-design="v2"]` computes it
 * (jsdom resolves no `var()`), and the same rules as design v1 computes them, which must not change. The real
 * rendering at 1280 px: the gallery screenshot (PR body) and apps/web/e2e/ds06-a11y-v2.spec.ts.
 */
const read = (name: string) =>
  readFileSync(fileURLToPath(new URL(`../styles/${name}`, import.meta.url)), "utf8");
const tokensCss = read("tokens.css");
const componentsCss = read("components.css");
const shellCss = read("shell.css");
const baseCss = read("base.css");
const all = cssDeclarations([baseCss, componentsCss, shellCss].join("\n"));
const v2 = designTokens("v2");

/** The declarations of the rules whose selector is exactly `selector` (no at-rule). */
function rule(selector: string, list = all): Record<string, string> {
  const out: Record<string, string> = {};
  for (const d of list) if (d.selector === selector && d.atRules.length === 0) out[d.property] = d.value;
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
  const expr = inV2(value).replace(/px/g, "").replace(/^calc/, "");
  if (!/^[\d\s+\-*/().]+$/.test(expr)) throw new Error(`cannot resolve ${value} → ${expr}`);
  return Function(`return (${expr})`)() as number;
}

const tone = (name: string, theme: ThemeName) => colorValue(v2, name, theme)!;
const ratio = (fg: string, bg: string, theme: ThemeName) => contrastRatio(tone(fg, theme), tone(bg, theme));
const radiusControl = v2.addedRadii["radius-control"]!;
const radiusSm = v2.radii["radius-sm"];
/** A `border` shorthand as width in px (a line width has no token role), style and colour. */
function border(value: string): [number, string, string] {
  const [width, style, colour] = value.split(" ");
  return [px(width!), style!, colour!];
}

const DANGER = '[data-design="v2"] .ws-dialog-action[data-variant="danger"]';
const DANGER_IN_BAR = '[data-design="v2"] .ws-dialog-actions .ws-button-danger';
const notInert = ':not([aria-disabled="true"], [aria-busy="true"])';

describe("CMP-01@ds Button styles (design v2)", () => {
  it("CMP-01@ds AC10, DS-14@ds FR 7, AC8: `md` is control-md (40 px) visible with radius-control (12 px), 14 px weight 500; the hit area at least 44 × 44 px", () => {
    const md = rule(".ws-button");
    expect(layout["control-md"]).toBe(40);
    expect(px(md["min-height"]!)).toBe(layout["control-md"]);
    expect(px(md["border-radius"]!)).toBe(radiusControl);
    expect(inV2(md["font-weight"]!)).toBe("500");
    expect(v2.typeStyles["action"]!.weight).toBe(500);
    expect(md["font-size"]).toBe("var(--ws-text-body-sm-size)");
    expect(md["white-space"]).toBe("nowrap");
    const after = rule(".ws-button::after");
    expect(after["width"]).toBe("max(100%, var(--ws-touch-target))");
    expect(after["height"]).toBe("max(100%, var(--ws-touch-target))");
    expect(layout["touch-target"]).toBe(44);
  });

  it("CMP-01@ds AC10: `secondary` is surface-200 with a 1 px border-control border and ink text", () => {
    const md = rule(".ws-button");
    expect(md["background"]).toBe("var(--ws-surface-200)");
    expect(border(md["border"]!)).toEqual([1, "solid", "var(--ws-border-control)"]);
    expect(md["color"]).toBe("var(--ws-ink)");
  });

  it("CMP-01@ds AC8, DS-14@ds AC8: `sm` stays 32 px visible with a 44 px hit area; a small icon-only button has radius-sm", () => {
    expect(px(rule(".ws-button-sm")["min-height"]!)).toBe(32);
    const small = rule(".ws-button-sm.ws-button-icon-only");
    expect(px(small["min-width"]!)).toBe(32);
    expect(px(small["border-radius"]!)).toBe(radiusSm);
  });

  it("CMP-01@ds FR 2, AC7: an icon-only `md` button is square at control-md, so a row of `md` buttons is one height", () => {
    expect(px(rule(".ws-button-icon-only")["min-width"]!)).toBe(layout["control-md"]);
    expect(rule(".ws-button-row")["align-items"]).toBe("center");
  });

  it("CMP-01@ds AC1, AC2: the primary fill is brand (never accent); hover brand-hover, pressed brand-pressed", () => {
    expect(rule(".ws-button-primary")["background"]).toBe("var(--ws-brand)");
    expect(rule(".ws-button-primary:hover")["background"]).toBe("var(--ws-brand-hover)");
    expect(rule(".ws-button-primary:active")["background"]).toBe("var(--ws-brand-pressed)");
    expect(accentUsageViolations(componentsCss)).toEqual([]);
  });

  it("CMP-01@ds AC12: in a confirmation dialog's action bar `danger` is a solid loss fill, surface-200 text, no visible border; hover danger-hover, pressed danger-pressed", () => {
    for (const selector of [`${DANGER},\n${DANGER_IN_BAR}`]) {
      const rest = rule(selector.replace("\n", " "));
      expect(rest).toMatchObject({ background: "var(--ws-loss)", color: "var(--ws-surface-200)" });
      expect(border(rest["border"]!)).toEqual([1, "solid", "transparent"]);
    }
    expect(rule(`${DANGER}${notInert}:hover, ${DANGER_IN_BAR}${notInert}:hover`)["background"]).toBe(
      "var(--ws-danger-hover)",
    );
    expect(rule(`${DANGER}${notInert}:active, ${DANGER_IN_BAR}${notInert}:active`)["background"]).toBe(
      "var(--ws-danger-pressed)",
    );
  });

  it("CMP-01@ds AC12, DS-06@ds: danger-hover 9A2F2F / F1A09E and danger-pressed 7F2626 / F2ADAA; surface-200 on loss, danger-hover and danger-pressed at least 4.5 : 1 (5.9 / 5.7, 7.4 / 6.4, 9.5 / 7.1)", () => {
    // The hex values of danger-hover and danger-pressed: tokens.test.ts («design v2 values»).
    expect(designTokens("v1").addedColors["danger-hover"]).toBeUndefined();
    const expected: Record<string, [number, number]> = {
      loss: [5.9, 5.7],
      "danger-hover": [7.44, 6.43],
      "danger-pressed": [9.51, 7.1],
    };
    for (const [bg, [light, dark]] of Object.entries(expected)) {
      expect(ratio("surface-200", bg, "light")).toBeCloseTo(light, 1);
      expect(ratio("surface-200", bg, "dark")).toBeCloseTo(dark, 1);
      for (const theme of THEMES)
        expect(ratio("surface-200", bg, theme)).toBeGreaterThanOrEqual(CONTRAST_MINIMUM.text);
    }
  });

  it("CMP-01@ds AC11: in the dark theme every variant's label has at least 4.5 : 1 to its fill ", () => {
    // The reference ratio of `tonal` (brand on brand-tint, 8.0 : 1) is pinned in tokens/contrast.test.ts.
    const pairs: [string, string][] = [
      ["on-brand", "brand"],
      ["on-brand", "brand-hover"],
      ["on-brand", "brand-pressed"],
      ["brand", "brand-tint"],
      ["ink", "surface-200"],
      ["ink", "surface-300"],
      ["link", "surface-200"],
      ["surface-200", "loss"],
    ];
    for (const theme of THEMES)
      for (const [fg, bg] of pairs)
        expect(ratio(fg, bg, theme), `${fg} on ${bg} ${theme}`).toBeGreaterThanOrEqual(CONTRAST_MINIMUM.text);
  });

  it("CMP-01@ds AC5: disabled is `disabled-ink` on `disabled-bg` at full opacity in every variant, «not allowed» cursor, no hover or press change; at least 4.5 : 1; a busy button keeps its look", () => {
    const off = '[data-design="v2"] .ws-button:not([aria-busy="true"])[aria-disabled="true"]';
    expect(rule(`[data-design="v2"] .ws-button:disabled, ${off}, ${off}:hover, ${off}:active`)).toEqual({
      "border-color": "transparent",
      background: "var(--ws-disabled-bg)",
      color: "var(--ws-disabled-ink)",
      opacity: "1",
    });
    expect(
      rule(
        '.ws-button:disabled, .ws-button[aria-disabled="true"], .ws-button[aria-disabled="true"]:hover, .ws-button[aria-disabled="true"]:active',
      ),
    ).toMatchObject({ cursor: "not-allowed", "text-decoration": "none" });
    for (const theme of THEMES)
      expect(ratio("disabled-ink", "disabled-bg", theme)).toBeGreaterThanOrEqual(CONTRAST_MINIMUM.text);
  });

  it("design v1 does not change: md 36 px, radius-md, weight 600; the v2-only sizes fall back to the v1 values", () => {
    const v1 = cssDeclarations(asDesignV1(componentsCss, tokensCss));
    expect(rule(".ws-button", v1)).toMatchObject({
      "min-height": "calc(var(--ws-touch-target) - var(--ws-space-2))",
      "border-radius": "var(--ws-radius-md)",
      "font-weight": "600",
    });
    expect(rule(".ws-icon-button", v1)).toMatchObject({
      "min-width": "var(--ws-space-6)",
      "border-radius": "var(--ws-radius-md)",
    });
    expect(rule('[data-design="v1"]', cssDeclarations(componentsCss))).toMatchObject({
      "--ws-button-md": "initial",
      "--ws-button-weight": "initial",
      "--ws-icon-button-size": "initial",
      "--ws-small-icon-radius": "initial",
    });
    // The danger fill exists only under [data-design="v2"].
    expect(
      cssDeclarations(componentsCss)
        .filter((d) => /danger-(hover|pressed)/.test(d.value))
        .every((d) => d.selector.includes('[data-design="v2"]')),
    ).toBe(true);
  });
});

describe("CMP-59 IconButton, DS-14@ds (design v2)", () => {
  it("DS-14@ds FR 7, DS-09@ds FR 4: an icon button is 36 px visible with radius-control, the compact one 28 px with radius-sm; the hit area stays 44 px", () => {
    const button = rule(".ws-icon-button");
    expect(px(button["min-width"]!)).toBe(36);
    expect(px(button["min-height"]!)).toBe(36);
    expect(px(button["border-radius"]!)).toBe(radiusControl);
    const compact = rule(".ws-icon-button-compact");
    expect(px(compact["min-width"]!)).toBe(28);
    expect(compact["border-radius"]).toBe("var(--ws-radius-sm)");
    expect(rule(".ws-icon-button::after")).toMatchObject({
      width: "var(--ws-touch-target)",
      height: "var(--ws-touch-target)",
    });
  });

  it("DS-09@ds FR 3, FR 4: every icon button drawn 28–32 px visible (compact, chart view) has radius-sm in design v2 and keeps its v1 radius", () => {
    const budgetCss = readFileSync(
      fileURLToPath(new URL("../../../../apps/web/src/planning/budget/budget.css", import.meta.url)),
      "utf8",
    );
    const decls = cssDeclarations([componentsCss, shellCss, budgetCss].join("\n")).filter(
      (d) => d.atRules.length === 0,
    );
    const value = (selector: string, property: string) =>
      decls.find((d) => d.selector === selector && d.property === property)?.value;
    const small = new Set(
      decls
        .filter(
          (d) =>
            d.selector.includes(".ws-icon-button") &&
            !d.selector.includes("::") &&
            /^min-(width|inline-size)$/.test(d.property) &&
            px(d.value) > 0 &&
            px(d.value) <= 32,
        )
        .map((d) => d.selector),
    );
    // The dialog's «✕» is space-6 too, but CMP-21@ds FR 2 names it and gives it radius-pill: the specific rule of
    // the component stands against «малі кнопки-іконки» of DS-09@ds (checked here, not dropped from the list).
    const dialogClose = '[data-design="v2"] .ws-dialog-close.ws-icon-button';
    expect(value(".ws-dialog-close.ws-icon-button", "border-radius")).toBe("var(--ws-radius-pill)");
    expect(value(dialogClose, "border-radius")).toBeUndefined();
    expect(small.delete(dialogClose)).toBe(true);
    expect([...small].sort()).toEqual([".ws-icon-button-compact"]);
    const base = value(".ws-icon-button", "border-radius")!;
    for (const selector of small) {
      const own = value(selector, "border-radius");
      const v2 = value(`[data-design="v2"] ${selector}`, "border-radius") ?? own ?? base;
      expect(px(v2), selector).toBe(radiusSm);
      // Design v1 keeps the radius it had before C3a: radius-sm for the compact one, radius-md for the others.
      const v1 = cssDeclarations(
        asDesignV1(`.x { border-radius: ${own ?? base}; }`, componentsCss, tokensCss),
      )[0]!.value;
      expect(v1, selector).toBe(
        selector === ".ws-icon-button-compact" ? "var(--ws-radius-sm)" : "var(--ws-radius-md)",
      );
    }
  });

  it("DS-14@ds FR 5: a disabled icon button has disabled-bg under a disabled-ink icon (not only dimmed), «not allowed» cursor; at least 4.5 : 1", () => {
    expect(
      rule(
        '[data-design="v2"] .ws-icon-button[aria-disabled="true"], [data-design="v2"] .ws-icon-button[aria-disabled="true"]:hover',
      ),
    ).toEqual({ background: "var(--ws-disabled-bg)", color: "var(--ws-disabled-ink)", opacity: "1" });
    expect(
      rule('.ws-icon-button[aria-disabled="true"], .ws-icon-button[aria-disabled="true"]:hover')["cursor"],
    ).toBe("not-allowed");
    for (const theme of THEMES)
      expect(ratio("disabled-ink", "disabled-bg", theme)).toBeGreaterThanOrEqual(CONTRAST_MINIMUM.text);
  });
});

describe("Link, MenuButton, MoreActions (design v2: no value of their own changes)", () => {
  it("DS-14@ds FR 10: a link in running text is underlined; a standalone link is link colour, 500, underlined on hover and focus", () => {
    expect(rule(".ws-link")).toMatchObject({
      color: "var(--ws-link)",
      "font-weight": "500",
      "text-decoration": "none",
    });
    expect(rule(".ws-link:hover, .ws-link:focus-visible")["text-decoration"]).toBe("underline");
    expect(rule("p .ws-link, li .ws-link")["text-decoration"]).toBe("underline");
  });

  it("DS-09@ds FR 4, FR 5: a menu has radius-md and shadow-popover; a dangerous item is loss text; the «…» trigger is the 36 px icon button", () => {
    expect(rule(".ws-menu")).toMatchObject({
      "border-radius": "var(--ws-radius-md)",
      "box-shadow": "var(--ws-shadow-popover)",
    });
    expect(rule('.ws-menu-item[data-tone="danger"]')["color"]).toBe("var(--ws-loss)");
    expect(rule('.ws-icon-button[aria-haspopup="menu"][aria-expanded="true"]')["background"]).toBe(
      "var(--ws-surface-300)",
    );
    for (const theme of THEMES)
      expect(ratio("loss", "surface-200", theme)).toBeGreaterThanOrEqual(CONTRAST_MINIMUM.text);
  });
});

describe("asDesignV1", () => {
  it("replaces a v2-only property by its fallback and leaves every other var() alone", () => {
    const sheet =
      '[data-design="v1"] { --ws-a: initial; }\n.x { height: var(--ws-a, calc(var(--ws-b) * 2)); color: var(--ws-c, red); }';
    expect(asDesignV1(sheet)).toContain("height: calc(var(--ws-b) * 2);");
    expect(asDesignV1(sheet)).toContain("color: var(--ws-c, red);");
  });
});
