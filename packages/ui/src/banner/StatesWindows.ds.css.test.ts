// @vitest-environment node
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { layers } from "../tokens/elevation.ts";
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

/**
 * Banner, PartialDataBanner, Toast, ToastStack, Tooltip and Skeleton in design v2 (release ds, row C5a) on the
 * stylesheets, by the @ds slices of CMP-19, 20, 22, 25 and DS-09 (board DS14). A rule as design v2 computes it
 * (jsdom resolves no `var()`), and the same sheet as design v1 computes it, which must not change. Behaviour:
 * StatesWindows.ds.test.tsx; the rendering: the gallery screenshot (PR body).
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

/** A spacing token as `inV2` prints it. */
const s = (name: keyof typeof space) => `${space[name]}px`;

/** A rule of design v2 alone. */
const V2 = '[data-design="v2"]';
const of2 = (selector: string) => rule(`${V2} ${selector}`);
const PAGE = '.ws-banner[data-variant="page"]';

describe("CMP-19@ds Banner", () => {
  it("CMP-19@ds FR1, FR2, AC4: tinted, no frame, `radius-lg`, 14 / 12 / 14 / 16 px, 12 px gap, a 20 px icon cell and a 32 px «×» with a 44 px target", () => {
    const box = of2(PAGE);
    expect(px(box["border-radius"]!)).toBe(v2.radii["radius-lg"]);
    expect(box.border).toBe("0");
    expect(inV2(box.padding!).replace(/\s+/g, " ")).toBe(
      `calc(${s("space-3")} + ${s("space-1")} / 2) ${s("space-3")} calc(${s("space-3")} + ${s("space-1")} / 2) ${s("space-4")}`,
    );
    expect(px(rule(".ws-banner").gap!)).toBe(12);
    const cell = of2(`${PAGE} .ws-banner-marker`);
    expect(px(cell["inline-size"]!)).toBe(20);
    expect(px(rule(`${PAGE} .ws-banner-marker svg`)["inline-size"]!)).toBe(18);
    expect(cell["align-self"]).toBe("center");
    expect(of2(`${PAGE} .ws-banner-action`)["align-self"]).toBe("center");
    const close = of2(`${PAGE} .ws-banner-close`);
    expect(px(close["inline-size"]!)).toBe(32);
    expect(px(close["border-radius"]!)).toBe(v2.radii["radius-md"]);
    expect(of2(`${PAGE} .ws-banner-close::after`).inset).toBe(
      "calc((var(--ws-space-6) - var(--ws-touch-target)) / 2)",
    );
    expect(of2(`${PAGE} .ws-banner-text`).color).toBe("var(--ws-ink)");
    expect(of2(`${PAGE} .ws-banner-text`)["font-size"]).toBe("var(--ws-text-body-sm-size)");
  });

  it("DS-09@ds FR3, FR4, AC1: a message banner (PartialDataBanner too) is `radius-lg` in design v2; design v1 keeps `radius-md`", () => {
    expect(px(of2(PAGE)["border-radius"]!)).toBe(14);
    expect(rule(".ws-banner", v1)["border-radius"]).toBe("var(--ws-radius-md)");
  });

  it("CMP-19@ds FR3: each tone has its tint; an error hides «×» and keeps its place", () => {
    for (const [name, tint] of [
      ["info", "tint-info"],
      ["success", "tint-positive"],
      ["warning", "tint-warning"],
      ["error", "tint-negative"],
    ] as const)
      expect(of2(`${PAGE}[data-tone="${name}"]`)["background-color"]).toBe(`var(--ws-${tint})`);
    expect(of2(`${PAGE}[data-tone="error"] .ws-banner-close`).visibility).toBe("hidden");
    expect(
      all.find(
        (d) => d.selector.endsWith(":not( :has(.ws-banner-close) )::after") && d.property === "inline-size",
      )?.value,
    ).toBe("var(--ws-space-6)");
  });

  it("CMP-19@ds FR4, AC5: the inline variant keeps the frame, `surface-inset`, radius 8 and 12 × 14 px", () => {
    expect(all.some((d) => d.selector.includes(`${V2} .ws-banner[data-variant="inline"]`))).toBe(false);
    const box = rule(".ws-banner");
    expect(box["background-color"]).toBe("var(--ws-surface-inset)");
    expect(box.border).toBe(`${1}px solid var(--ws-line)`);
    expect(px(box["border-radius"]!)).toBe(8);
    expect(px(rule('.ws-banner[data-variant="inline"]').padding!.split(" ")[0]!)).toBe(12);
  });

  it("CMP-19@ds AC6: title, text and icon are at least 4.5 : 1 on their tint in both themes", () => {
    for (const theme of THEMES)
      for (const [bg, icon] of [
        ["tint-info", "link"],
        ["tint-positive", "gain"],
        ["tint-warning", "on-warning"],
        ["tint-negative", "loss"],
      ] as const) {
        expect(ratio("ink", bg, theme)).toBeGreaterThanOrEqual(CONTRAST_MINIMUM.text);
        expect(ratio(icon, bg, theme)).toBeGreaterThanOrEqual(CONTRAST_MINIMUM.text);
      }
  });
});

describe("CMP-20@ds Toast", () => {
  it("CMP-20@ds FR3, FR4, FR8, AC10: 25 × space-4 wide, 12 / 14 / 12 / 16 px, `radius-lg`, `ink`, `shadow-toast`, bottom centre", () => {
    const box = of2(".ws-toast");
    expect(px(box["inline-size"]!)).toBe(25 * space["space-4"]);
    expect(box["max-inline-size"]).toBe("calc(100vw - 2 * var(--ws-space-4))");
    expect(inV2(box.padding!).replace(/\s+/g, " ")).toBe(
      `${s("space-3")} calc(${s("space-3")} + ${s("space-1")} / 2) ${s("space-3")} ${s("space-4")}`,
    );
    expect(px(box["border-radius"]!)).toBe(v2.radii["radius-lg"]);
    expect(box.color).toBe("var(--ws-surface-200)");
    expect(rule(".ws-toast")["background-color"]).toBe("var(--ws-ink)");
    expect(box["box-shadow"]).toBe("var(--ws-shadow-toast)");
    expect(box["margin-inline"]).toBe("auto");
    expect(box["inset-inline"]).toBe("var(--ws-space-4)");
    expect(of2(".ws-toast-stack")["align-items"]).toBe("center");
    expect(rule(".ws-toast")["z-index"]).toBe("var(--ws-layer-toast)");
    // design v1: still bottom left, with the popover shadow.
    expect(rule(".ws-toast", v1)["inset-inline-start"]).toBeDefined();
    expect(rule(".ws-toast", v1)["box-shadow"]).toBe("var(--ws-shadow-popover)");
  });

  it("CMP-20@ds FR 4, AC11: in the stack the success stands above an open error, whichever was raised first", () => {
    expect(rule('.ws-toast-stack > .ws-toast[data-tone="error"]')["order"]).toBe("1");
  });

  it("CMP-20@ds FR 5 (issue 2719): while a popover is open the messages lie under its layer", () => {
    expect(rule(":root:has(.ws-popover) .ws-toast-stack")["z-index"]).toBe("var(--ws-layer-sticky)");
    expect(layers["layer-sticky"]).toBeLessThan(layers["layer-tooltip"]);
    expect(rule(".ws-popover")["z-index"]).toBe("var(--ws-layer-tooltip)");
  });

  it("CMP-20@ds FR2: an 18 px symbol without a circle; the action has no underline, weight 500", () => {
    expect(of2(".ws-toast-marker").background).toBe("transparent");
    expect(px(of2(".ws-toast-marker svg")["inline-size"]!)).toBe(18);
    expect(of2(".ws-toast-action")["text-decoration"]).toBe("none");
    expect(of2(".ws-toast-action")["font-weight"]).toBe("500");
    expect(of2('.ws-toast[data-tone="success"] .ws-toast-marker').color).toBe("var(--ws-inverse-gain)");
    expect(of2('.ws-toast[data-tone="error"] .ws-toast-marker').color).toBe("var(--ws-inverse-loss)");
    expect(of2(".ws-toast-action").color).toBe("var(--ws-inverse-link)");
  });

  it("CMP-20@ds FR5, DS-06@ds FR 7: the `focus` ring of the action and «×» lies on a `surface-200` band, at least 3 : 1 in both themes", () => {
    const width = px("var(--ws-focus-ring-width)");
    const offset = px("var(--ws-focus-ring-offset)");
    for (const part of [".ws-toast-action", ".ws-toast-close"]) {
      // The ring itself keeps `focus`, 3 px.
      const ring = rule(`${part}:focus-visible`);
      expect(ring.outline).toBe("var(--ws-focus-ring-width) solid var(--ws-focus-ring-color)");
      // A band painted with the border, under the outline, so the ring does not lie on the `ink` panel.
      const band = of2(`${part}:focus-visible`);
      expect(band["border-image-source"]).toBe(
        "linear-gradient(var(--ws-surface-200), var(--ws-surface-200))",
      );
      expect(band["border-image-slice"]).toBe("1");
      // It starts at the button's edge and reaches past the ring, so both edges of the ring border `surface-200`.
      expect(band["border-image-width"]).toBe(band["border-image-outset"]);
      expect(px(band["border-image-outset"]!)).toBeGreaterThan(offset + width);
      expect(rule(`${part}:focus-visible`, v1)["border-image-source"]).toBeUndefined();
    }
    for (const theme of THEMES)
      expect(ratio("focus", "surface-200", theme)).toBeGreaterThanOrEqual(CONTRAST_MINIMUM.ui);
  });

  it("DS-06@ds forced colours: no author-coloured band under the system-coloured focus ring of the toast", () => {
    const forced = all
      .filter((d) => d.atRules.includes("@media (forced-colors: active)"))
      .map((d) => ({ ...d, atRules: [] }));
    for (const part of [".ws-toast-action", ".ws-toast-close"])
      expect(rule(`[data-design="v2"] ${part}:focus-visible`, forced)["border-image-source"]).toBe("none");
  });

  it("CMP-20@ds FR3, AC12: text, state symbol and action are at least 4.5 : 1 on `ink` in both themes", () => {
    for (const theme of THEMES)
      for (const fg of ["surface-200", "inverse-gain", "inverse-loss", "inverse-link"])
        expect(ratio(fg, "ink", theme)).toBeGreaterThanOrEqual(CONTRAST_MINIMUM.text);
  });
});

describe("CMP-25@ds Tooltip", () => {
  it("CMP-25@ds FR2, AC5, DS-09@ds AC2: a dark panel without frame, with shadow-popover, 8 / 10 px, 13 px at 1.4, `radius-md`, at most 320 px", () => {
    const box = of2(".ws-tooltip");
    expect(box.background).toBe("var(--ws-ink)");
    expect(box.color).toBe("var(--ws-surface-200)");
    expect(box.border).toBe("0");
    expect(box["box-shadow"]).toBeUndefined();
    expect(rule(".ws-tooltip")["box-shadow"]).toBe("var(--ws-shadow-popover)");
    expect(inV2(box.padding!)).toBe(`${s("space-2")} calc(${s("space-2")} + ${s("space-1")} / 2)`);
    expect(box["line-height"]).toBe("1.4");
    expect(px(rule(".ws-tooltip")["border-radius"]!)).toBe(8);
    expect(rule(".ws-tooltip")["font-size"]).toBe("var(--ws-text-tooltip-size)");
    expect(rule(".ws-tooltip")["max-inline-size"]).toContain("var(--ws-space-8) * 5");
    const arrow = of2(".ws-tooltip::after");
    expect(px(arrow["inline-size"]!)).toBe(10);
    expect(px(arrow["block-size"]!)).toBe(10);
    expect(arrow.background).toBe("var(--ws-ink)");
    expect(arrow.transform).toBe("rotate(45deg)");
    expect(px("var(--ws-tooltip-arrow, var(--ws-space-5))")).toBe(24);
    expect(rule(".ws-tooltip", v1).background).toBe("var(--ws-surface-200)");
  });

  it("CMP-25@ds FR2: the chart tooltip stays the white panel", () => {
    expect(all.some((d) => d.selector.startsWith(`${V2} .ws-chart-tip`))).toBe(false);
  });

  it("CMP-25@ds AC5: `surface-200` on `ink` is at least 4.5 : 1 in both themes", () => {
    for (const theme of THEMES)
      expect(ratio("surface-200", "ink", theme)).toBeGreaterThanOrEqual(CONTRAST_MINIMUM.text);
  });
});

describe("CMP-22@ds Skeleton", () => {
  const gradient = all.find((d) => d.selector === `${V2} .ws-skeleton` && d.property === "background-image")!;

  it("CMP-22@ds FR1, AC1: a 44 px row tile `radius-lg`, rows 14 / 20 px with a `line` between, the fill a gradient from `surface-300` to `skeleton-highlight`", () => {
    const tile = of2(".ws-skeleton--tile");
    expect(px(tile["inline-size"]!)).toBe(space["space-7"] - space["space-1"]);
    expect(px(tile["border-radius"]!)).toBe(v2.radii["radius-lg"]);
    expect(px(of2(".ws-skeleton--field")["border-radius"]!)).toBe(10);
    expect(inV2(of2(".ws-skeleton-shapes--row .ws-skeleton-row").padding!)).toBe(
      `calc(${s("space-3")} + ${s("space-1")} / 2) calc(${s("space-5")} - ${s("space-1")})`,
    );
    expect(of2(".ws-skeleton-row + .ws-skeleton-row")["border-block-start"]).toBe(
      `${1}px solid var(--ws-line)`,
    );
    expect(gradient.value.replace(/\s+/g, " ")).toBe(
      "linear-gradient( 90deg, var(--ws-surface-300) 0%, var(--ws-skeleton-highlight) 50%, var(--ws-surface-300) 100% )",
    );
    // The hex values are in the token snapshot (tokens.test.ts).
    for (const theme of THEMES)
      expect(tone("skeleton-highlight", theme)).not.toBe(tone("surface-300", theme));
  });

  it("CMP-22@ds FR2, AC7: pending shapes are not seen (they keep their place)", () => {
    for (const shapes of ["shapes", "table", "calendar"])
      expect(rule(`.ws-skeleton-${shapes}[data-pending]`).visibility).toBe("hidden");
  });

  it("CMP-22@ds FR3, AC3: with reduced motion the gradient does not apply (the static `skeleton` colour of base.css)", () => {
    expect(gradient.atRules.join(" ")).toContain("prefers-reduced-motion: no-preference");
  });
});
