/**
 * Turns the TypeScript tokens into CSS custom properties. The output is committed as
 * `src/styles/tokens.css` (`pnpm --filter @willowsum/ui build` regenerates it; a test fails when it
 * is stale). Theme selection (DS-11 item 5): one `data-theme` attribute on the root element —
 * `light`, `dark`, or absent for «Як у системі» (then `prefers-color-scheme` decides). The same
 * attribute on any element scopes a theme to that subtree (used by the gallery).
 *
 * Design versions (release ds, row B2; `design.ts`): the blocks above hold the default version; for every version
 * the tokens that differ between versions are written again under `data-design`, for the root element (with its
 * theme, the system theme and themed subtrees) and for an element that carries both `data-design` and
 * `data-theme` (a gallery frame). A frame's own descendants do not change theme or version again.
 */
import { CHART_FILL_STEPS, COLOR_TOKEN_NAMES, type ThemeName } from "./color.ts";
import {
  colorValue,
  DEFAULT_DESIGN,
  DESIGN_ATTRIBUTE,
  designDifferences,
  designOverrides,
  DESIGNS,
  designTokens,
  type DesignDifferences,
  type DesignName,
  type DesignSource,
  type DesignTokens,
} from "./design.ts";
import { MARK_COLORS } from "./mark.generated.ts";
import { layers, SCRIM_BLUR } from "./elevation.ts";
import { breakpoints, layout, widthClasses, type WidthClass } from "./layout.ts";
import { easings, motion } from "./motion.ts";
import { space } from "./spacing.ts";
import { componentTypeScale, rem, typeScale, type TypeStyle } from "./typography.ts";

export const CSS_PREFIX = "--ws-";
export const cssVar = (name: string): string => `var(${CSS_PREFIX}${name})`;

const decl = (name: string, value: string | number): string => `  ${CSS_PREFIX}${name}: ${value};`;

/**
 * Colour values derived from other tokens (DS-02, DS-07, DS-13), the same in both themes: each one is written in every
 * theme block, so it resolves to that block's colours. Exported for `tools/tokens-json` (release ds, row B3).
 */
export const DERIVED_COLOR_TOKENS: readonly (readonly [string, string])[] = [
  // DS-07 item 4: chart fills 1–4; step 5 is a hatch of ink-muted and surface-200.
  ...CHART_FILL_STEPS.map((token, i) => [`chart-${i + 1}`, cssVar(token)] as const),
  [
    "chart-other-hatch",
    `repeating-linear-gradient(45deg, ${cssVar("ink-muted")} 0 3px, ${cssVar("surface-200")} 3px 6px)`,
  ],
  // DS-07 item 5: fifth stacked-area layer = 45 % ink-muted + 55 % surface-200.
  ["chart-area-5", `color-mix(in srgb, ${cssVar("ink-muted")} 45%, ${cssVar("surface-200")})`],
  // DS-13 item 3: the lighter band that passes over a skeleton (a mix of skeleton and surface-200).
  ["skeleton-shine", `color-mix(in srgb, ${cssVar("skeleton")} 40%, ${cssVar("surface-200")})`],
  // DS-07 item 9: heat map levels.
  ["heat-0", cssVar("surface-300")],
  ...[25, 50, 75].map(
    (p, i) =>
      [`heat-${i + 1}`, `color-mix(in srgb, ${cssVar("brand")} ${p}%, ${cssVar("surface-200")})`] as const,
  ),
  ["heat-4", cssVar("brand")],
  // DS-07 item 10: waterfall decrease hatch.
  [
    "chart-loss-hatch",
    `repeating-linear-gradient(45deg, ${cssVar("loss")} 0 3px, ${cssVar("surface-200")} 3px 6px)`,
  ],
];

/** DS-02: the colour of each shape of the mark in each theme, from the files of `brand/` (not from the brand tokens). */
export const MARK_COLOR_TOKENS: readonly (readonly [string, Readonly<Record<ThemeName, string>>])[] =
  MARK_COLORS.light.map((light, i) => [`mark-${i + 1}`, { light, dark: MARK_COLORS.dark[i]! }] as const);

/** DS-07: opacity of the area under the first series of a line chart (`brand-2`). */
export const CHART_AREA_OPACITY = 0.14;

/**
 * DS-07@ds item 6, 7 and the DS-16@ds token table (release ds, row C6): the chart tokens of design v2. They are written
 * for every design version and only `[data-design="v2"]` rules read them, so v1 draws as it did.
 */
export const CHART_TOKENS_V2: ReadonlyArray<readonly [string, string | number]> = [
  ["chart-line", "2.5px"],
  ["chart-area-top", 0.18],
  ["chart-area-bottom", 0.02],
  ["chart-point", "5px"],
  ["chart-marker-last", "5.5px"],
];

/** Colour-dependent properties for one theme, including values derived from tokens (DS-07). */
function themeDeclarations(theme: ThemeName, tokens: DesignTokens): string[] {
  const lines = [`  color-scheme: ${theme};`];
  for (const name of COLOR_TOKEN_NAMES) lines.push(decl(name, tokens.colors[name][theme]));
  for (const [name, value] of Object.entries(tokens.shadows)) lines.push(decl(name, value[theme]));
  for (const [name, value] of DERIVED_COLOR_TOKENS) lines.push(decl(name, value));
  for (const [name, value] of MARK_COLOR_TOKENS) lines.push(decl(name, value[theme]));
  return lines;
}

const typeDeclarations = (name: string, s: TypeStyle): string[] => [
  decl(`text-${name}-family`, cssVar(`font-${s.family}`)),
  decl(`text-${name}-size`, rem(s.size)),
  decl(`text-${name}-line`, rem(s.lineHeight)),
  decl(`text-${name}-weight`, s.weight),
  decl(`text-${name}-tracking`, `${s.tracking}em`),
];

const typeClass = (name: string, s: TypeStyle): string =>
  [
    `.ws-text-${name} {`,
    `  font-family: ${cssVar(`text-${name}-family`)};`,
    `  font-size: ${cssVar(`text-${name}-size`)};`,
    `  line-height: ${cssVar(`text-${name}-line`)};`,
    `  font-weight: ${cssVar(`text-${name}-weight`)};`,
    `  letter-spacing: ${cssVar(`text-${name}-tracking`)};`,
    ...(s.uppercase ? ["  text-transform: uppercase;"] : []),
    ...(s.tabularNumbers ? ["  font-variant-numeric: tabular-nums;"] : []),
    "}",
  ].join("\n");

const widthDeclarations = (cls: WidthClass): string[] => {
  const w = widthClasses[cls];
  return [
    decl("columns", w.columns),
    decl("page-margin", `${w.margin}px`),
    decl("gutter", `${w.gutter}px`),
    decl("band-gap", `${w.bandGap}px`),
    decl("card-padding", `${w.cardPadding}px`),
  ];
};

const block = (selector: string, lines: string[]): string => `${selector} {\n${lines.join("\n")}\n}`;
const indent = (css: string): string =>
  css
    .split("\n")
    .map((l) => (l ? `  ${l}` : l))
    .join("\n");

/** Every type style by name, with the v1 metrics. */
const typeStyles = (): [string, TypeStyle][] => [
  ...Object.entries(typeScale),
  ...Object.entries(componentTypeScale),
];

const designAttr = (design: DesignName): string => `[${DESIGN_ATTRIBUTE}="${design}"]`;

/**
 * The theme-independent tokens of a version that differ between versions; a type family that uses a changed font
 * follows it. An added token the version lacks is `initial`, so a frame of that version inside a root of another
 * does not inherit it and a `var(--ws-…, fallback)` takes the fallback.
 */
function designBaseDeclarations(tokens: DesignTokens, diff: DesignDifferences): string[] {
  return [
    ...diff.fontFamilies.map((f) => decl(`font-${f}`, tokens.fontFamilies[f])),
    ...typeStyles()
      .filter(([, s]) => diff.fontFamilies.includes(s.family))
      .map(([n, s]) => decl(`text-${n}-family`, cssVar(`font-${s.family}`))),
    ...diff.typeStyles.flatMap((n) => {
      const s = tokens.typeStyles[n]!;
      return [
        decl(`text-${n}-size`, rem(s.size)),
        decl(`text-${n}-line`, rem(s.lineHeight)),
        decl(`text-${n}-weight`, s.weight),
        decl(`text-${n}-tracking`, `${s.tracking}em`),
      ];
    }),
    ...diff.motion.map((m) => decl(m, `${tokens.motion[m]}ms`)),
    ...diff.radii.map((r) => decl(r, `${tokens.radii[r]}px`)),
    ...diff.addedRadii.map((r) => {
      const v = tokens.addedRadii[r];
      return decl(r, v === undefined ? "initial" : `${v}px`);
    }),
  ];
}

/**
 * The per-theme tokens of a version whose value in that theme differs between versions (an added token a version
 * lacks is `initial`). Values derived from colour tokens (chart fills, heat map) need no repeat: every element these
 * rules match also matches a theme block above, which derives them on that element from its own colours.
 * `differsIn` are the themes whose differences pick the tokens; the values are always those of `theme`.
 */
function designThemeDeclarations(
  theme: ThemeName,
  tokens: DesignTokens,
  diff: DesignDifferences,
  all: readonly DesignTokens[],
  differsIn: readonly ThemeName[] = [theme],
): string[] {
  type Value = (t: DesignTokens, n: string, th: ThemeName) => string;
  const inTheme = (names: readonly string[], v: Value) =>
    names
      .filter((n) => differsIn.some((th) => new Set(all.map((t) => v(t, n, th))).size > 1))
      .map((n) => decl(n, v(tokens, n, theme)));
  return [
    ...inTheme([...diff.colors, ...diff.addedColors], (t, n, th) => colorValue(t, n, th) ?? "initial"),
    ...inTheme(diff.shadows, (t, n, th) => t.shadows[n as keyof DesignTokens["shadows"]][th]),
    ...inTheme(diff.addedShadows, (t, n, th) => t.addedShadows[n]?.[th] ?? "initial"),
  ];
}

/** CSS of the design versions (B2): empty of rules while no token differs between versions. */
function designBlocks(source: DesignSource): { base: string[]; themes: string[]; print: string[] } {
  const diff = designDifferences(source);
  const changed = Object.values(diff).some((names: readonly string[]) => names.length > 0);
  if (!changed)
    return {
      base: [],
      themes: [`/* B2: design versions ${DESIGNS.join(", ")} — no token differs between them yet. */`],
      print: [],
    };
  const sets = DESIGNS.map((d) => ({ d, a: designAttr(d), t: designTokens(d, source) }));
  const themed =
    diff.colors.length + diff.addedColors.length + diff.shadows.length + diff.addedShadows.length > 0;
  const base = sets
    .map(({ a, t }) => ({ a, lines: designBaseDeclarations(t, diff) }))
    .filter(({ lines }) => lines.length > 0)
    .map(({ a, lines }) => block(a, lines));
  if (!themed) return { base, themes: [], print: [] };
  const all = sets.map(({ t }) => t);
  const frameLight = (t: DesignTokens) => designThemeDeclarations("light", t, diff, all);
  const frameDark = (t: DesignTokens) => designThemeDeclarations("dark", t, diff, all);
  // `initial` only stops a frame inheriting another version's added token; the root has nothing to inherit.
  const own = (lines: string[]) => lines.filter((l) => !l.endsWith(": initial;"));
  const light = (t: DesignTokens) => own(frameLight(t));
  const dark = (t: DesignTokens) => own(frameDark(t));
  // The light root rule also matches the system theme, so under a dark system every token it may set is set back
  // to the dark value, the ones that differ between versions in the light theme only included (DS-14@ds FR 5).
  const systemDark = (t: DesignTokens) =>
    own(designThemeDeclarations("dark", t, diff, all, ["light", "dark"]));
  // A version whose values in a theme equal every other version's writes no rule for that theme.
  const rule = (selector: string, lines: string[]): string => (lines.length ? block(selector, lines) : "");
  const themes = [
    "/* B2: design versions on the root element, its chosen theme and themed subtrees. */",
    ...sets.flatMap(({ a, t }) => [
      rule(`:root${a}:not([data-theme="dark"]),\n:root${a} [data-theme="light"]`, light(t)),
      rule(`:root${a}[data-theme="dark"],\n:root${a} [data-theme="dark"]`, dark(t)),
    ]),
    "/* B2: design version on the root element with the system theme. */",
    `@media (prefers-color-scheme: dark) {\n${sets
      .map(({ a, t }) => indent(rule(`:root${a}:not([data-theme="light"])`, systemDark(t))))
      .filter(Boolean)
      .join("\n")}\n}`,
    "/* B2: an element with its own design version and theme (gallery frame). */",
    ...sets.flatMap(({ a, t }) => [
      rule(`${a}[data-theme="light"]:not(:root)`, frameLight(t)),
      rule(`${a}[data-theme="dark"]:not(:root)`, frameDark(t)),
    ]),
  ].filter(Boolean);
  // Root rules of every version first, frame rules after: a frame's own version wins over the root's in print too.
  const print = [
    ...sets.map(({ a, t }) =>
      indent(rule(`:root${a}:not([data-theme="light"]),\n:root${a} [data-theme]`, light(t))),
    ),
    ...sets.map(({ a, t }) => indent(rule(`${a}[data-theme]:not(:root)`, frameLight(t)))),
  ].filter(Boolean);
  return { base, themes, print };
}

export function buildTokensCss(source: DesignSource = designOverrides): string {
  const tokens = designTokens(DEFAULT_DESIGN, source);
  const designs = designBlocks(source);
  const base: string[] = [
    ...Object.entries(tokens.fontFamilies).map(([n, v]) => decl(`font-${n}`, v)),
    ...typeStyles().flatMap(([n]) => typeDeclarations(n, tokens.typeStyles[n]!)),
    ...Object.entries(space).map(([n, v]) => decl(n, `${v}px`)),
    ...Object.entries(tokens.radii).map(([n, v]) => decl(n, `${v}px`)),
    ...Object.entries(layers).map(([n, v]) => decl(n, v)),
    ...Object.entries(tokens.motion).map(([n, v]) => decl(n, `${v}ms`)),
    ...Object.entries(easings).map(([n, v]) => decl(n, v)),
    ...Object.entries(layout).map(([n, v]) => decl(n, `${v}px`)),
    decl("chart-area-opacity", CHART_AREA_OPACITY),
    ...CHART_TOKENS_V2.map(([n, v]) => decl(n, v)),
    decl("scrim-blur", `${SCRIM_BLUR}px`),
    ...widthDeclarations("narrow"),
  ];

  const light = themeDeclarations("light", tokens);
  const dark = themeDeclarations("dark", tokens);

  return [
    "/* Generated from packages/ui/src/tokens/*.ts by `pnpm --filter @willowsum/ui build`. Do not edit. */",
    "",
    block(":root", base),
    "",
    ...designs.base.flatMap((b) => [b, ""]),
    "/* DS-11: light theme by default and when chosen. */",
    block(':root,\n[data-theme="light"]', light),
    "",
    "/* DS-11: dark theme when chosen. */",
    block('[data-theme="dark"]', dark),
    "",
    "/* DS-11: «Як у системі» — no data-theme on the root element. */",
    `@media (prefers-color-scheme: dark) {\n${indent(block(':root:not([data-theme="light"])', dark))}\n}`,
    "",
    ...designs.themes.flatMap((b) => [b, ""]),
    "/* DS-10: width classes. */",
    `@media (min-width: ${breakpoints.medium}px) {\n${indent(block(":root", widthDeclarations("medium")))}\n}`,
    `@media (min-width: ${breakpoints.wide}px) {\n${indent(block(":root", widthDeclarations("wide")))}\n}`,
    "",
    "/* DS-13: reduced motion — transitions become instant, the spinner slows down. */",
    `@media (prefers-reduced-motion: reduce) {\n${indent(
      block(":root", [
        decl("duration-interaction", `${motion["duration-reduced"]}ms`),
        decl("duration-spinner", `${motion["duration-spinner-reduced"]}ms`),
        decl("duration-tab-slide", `${motion["duration-reduced"]}ms`),
      ]),
    )}\n}`,
    "",
    "/* DS-11 edge case: printing always uses the light theme. */",
    `@media print {\n${[
      indent(block(':root:not([data-theme="light"]),\n:root,\n[data-theme]', light)),
      ...designs.print,
    ].join("\n")}\n}`,
    "",
    "/* DS-08: type scale. */",
    ...Object.entries(typeScale).map(([n, s]) => typeClass(n, s)),
    ...Object.entries(componentTypeScale).map(([n, s]) => typeClass(n, s)),
    "",
    "/* DS-02: the shapes of the mark. */",
    ...MARK_COLOR_TOKENS.map(([name]) => `.ws-${name} {\n  fill: ${cssVar(name)};\n}`),
    "",
  ].join("\n");
}
