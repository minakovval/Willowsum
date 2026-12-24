/**
 * Design versions — release ds, row B2: the tokens of every design version (v1, v2) come from one source.
 * v1 is the token files as they are (`color.ts`, `elevation.ts`, `spacing.ts`, `typography.ts`); every other
 * version is v1 plus its overrides below, so a value lives in exactly one place. The version is chosen with one
 * `data-design` attribute (on the root element, or on an element that also carries `data-theme`, as a gallery
 * frame does); without the attribute the default version applies. `css.ts` writes, for every version, only the
 * tokens that differ between versions.
 *
 * v2 (release ds, row C1) is the `@ds` requirement tables: DS-06 (the disabled field), DS-07 item 16 (asset
 * category colours), DS-08 (Onest, `label` 12/16, `amount-s` 400; the wordmark stays Inter Tight), DS-09
 * (`radius-control`, `radius-card`, `radius-banner`); owner decision 2026-12-22: the scale and the shadows of the
 * board DS11; row C3a: DS-06@ds `danger-hover` and `danger-pressed` (the
 * filled `danger` button of a confirmation dialog, CMP-01@ds FR 2, 3) and DS-08@ds `action` weight 500.
 * Tokens v1 has no counterpart for are `added*`: only v2 defines them, so v1 stays as it was (decision log
 * 2026-12-20-ds-c1-tokens).
 *
 * Row C5a (the @ds slices of CMP-19, 20, 22, 25 by the board DS14, owner 2026-12-20): the dark-panel roles
 * `inverse-gain`, `inverse-loss`, `inverse-link` (in the dark theme: the light values of `gain`, `loss`, `link`),
 * `skeleton-highlight`, `shadow-toast`, and the durations `duration-toast` 5 s and `duration-skeleton-delay`.
 */
import { assetColors } from "./assets.ts";
import { colors, COLOR_TOKEN_NAMES, type ColorToken, type ColorTokenName, type ThemeName } from "./color.ts";
import { shadows, type ShadowToken } from "./elevation.ts";
import { motion, type MotionToken } from "./motion.ts";
import { radii, type RadiusToken } from "./spacing.ts";
import {
  componentTypeScale,
  fontFamilies,
  typeScale,
  type FontFamilyName,
  type TypeStyle,
} from "./typography.ts";

export type DesignName = "v1" | "v2";
export const DESIGNS: readonly DesignName[] = ["v1", "v2"];
/**
 * The default version (release ds, row B2): the one `:root` of tokens.css holds and an element without `data-design`
 * draws in. The app's `index.html` carries it on the root element, so the version's component rules apply from the first
 * paint (tested: ds-design-init.test.ts).
 */
export const DEFAULT_DESIGN: DesignName = "v2";
export const DESIGN_ATTRIBUTE = "data-design";
/**
 * The URL query parameter that opens the app in a given version, for screenshots and the gallery
 * (`./?design=v2#/gallery/tokens`). `apps/web/public/theme-init.js` copies a known value onto the root element
 * before the first paint; the choice is not stored, so the next load without the parameter is the default again.
 */
export const DESIGN_QUERY_PARAM = "design";

export function isDesignName(value: unknown): value is DesignName {
  return typeof value === "string" && (DESIGNS as readonly string[]).includes(value);
}

/** The version an element draws in: its own `data-design`, else the default (a gallery frame, or the root). */
export function designOf(element: Element): DesignName {
  const value = element.getAttribute(DESIGN_ATTRIBUTE);
  return isDesignName(value) ? value : DEFAULT_DESIGN;
}

/** A value for each theme. */
export type ThemeValues = Readonly<Record<ThemeName, string>>;

/** Every type style of DS-08 (scale and component sizes). */
const TYPE_STYLES = { ...typeScale, ...componentTypeScale } as Readonly<Record<string, TypeStyle>>;
export type TypeStyleKey = keyof typeof typeScale | keyof typeof componentTypeScale;
/** What a version may change in a type style; the family follows `fontFamilies`. */
export type TypeStyleOverride = Partial<Pick<TypeStyle, "size" | "lineHeight" | "weight" | "tracking">>;

/**
 * What a design version may change. Theme-independent tokens (radii, fonts, type styles) and per-theme ones
 * (colours, shadows); durations (`motion`). `addedColors`, `addedShadows` and `addedRadii` are tokens of this
 * version only.
 */
export interface DesignOverrides {
  readonly colors?: Partial<Record<ColorTokenName, ThemeValues>>;
  readonly addedColors?: Readonly<Record<string, ThemeValues>>;
  readonly shadows?: Partial<Record<ShadowToken, ThemeValues>>;
  readonly addedShadows?: Readonly<Record<string, ThemeValues>>;
  readonly motion?: Partial<Record<MotionToken, number>>;
  readonly radii?: Partial<Record<RadiusToken, number>>;
  readonly addedRadii?: Readonly<Record<string, number>>;
  readonly fontFamilies?: Partial<Record<FontFamilyName, string>>;
  readonly typeStyles?: Partial<Record<TypeStyleKey, TypeStyleOverride>>;
}

export type DesignSource = Readonly<Record<DesignName, DesignOverrides>>;

/** DS-08@ds item 2: Onest for all interface text, then the system font. */
export const ONEST_STACK = '"Onest", system-ui, sans-serif';

/** The single source of design versions: v1 is the base files, so its overrides stay empty. */
export const designOverrides: DesignSource = {
  v1: {},
  v2: {
    colors: {
      /** NFR-08@ds FR3 (lead decision, v2-decisions row 13): the dark value is 3.01 : 1 on the dark card; light is as in v1. */
      "chart-cat-1": { light: "#5872D2", dark: "#5973D2" },
      /** NFR-08@ds FR3 (#2165): the same for tones 5 and 6 (3.00 and 3.02 : 1); hue kept, light as in v1. */
      "chart-cat-5": { light: "#C35047", dark: "#C7544A" },
      "chart-cat-6": { light: "#9B5BB6", dark: "#9F5FBA" },
      "disabled-bg": { light: "#EEEFF2", dark: "#1B3F6E" },
      "disabled-ink": { light: "#566174", dark: "#9DB2C8" },
    },
    addedColors: {
      ...assetColors,
      "danger-hover": { light: "#9A2F2F", dark: "#F1A09E" },
      "danger-pressed": { light: "#7F2626", dark: "#F2ADAA" },
      "inverse-gain": { light: "#5FD39A", dark: colors.gain.light },
      "inverse-loss": { light: "#FF8E8E", dark: colors.loss.light },
      "inverse-link": { light: "#AFC4E8", dark: colors.link.light },
      "skeleton-highlight": { light: "#F6F7F9", dark: "#24497A" },
      /** CMP-26@ds FR 2: the column headings of a table (board DS11); dark: the `ink-muted` and `surface-100` values. */
      "table-head-ink": { light: "#374151", dark: colors["ink-muted"].dark },
      "table-head-bg": { light: "#FBFBFC", dark: colors["surface-100"].dark },
    },
    /** DS-09@ds FR 5 (board DS11): a card's light shadow and the deeper one of menus and tooltips; dark as in v1. */
    shadows: {
      "shadow-raised": {
        light: "0 1px 2px rgba(16, 24, 40, 0.05), 0 6px 20px rgba(16, 24, 40, 0.05)",
        dark: shadows["shadow-raised"].dark,
      },
      "shadow-popover": {
        light: "0 4px 8px rgba(20, 24, 30, 0.06), 0 16px 40px rgba(20, 24, 30, 0.10)",
        dark: shadows["shadow-popover"].dark,
      },
    },
    addedShadows: {
      "shadow-toast": {
        light: "0 4px 8px rgba(20, 24, 30, 0.06), 0 16px 40px rgba(20, 24, 30, 0.10)",
        dark: "0 16px 40px rgba(0, 0, 0, 0.55)",
      },
    },
    motion: { "duration-toast": 5000, "duration-skeleton-delay": 300 },
    addedRadii: { "radius-control": 12, "radius-card": 20, "radius-banner": 24 },
    fontFamilies: { display: ONEST_STACK, sans: ONEST_STACK },
    /** DS-08@ds item 3: the scale of the board DS11 (owner decision 2026-12-22). */
    typeStyles: {
      "heading-1": { size: 26, lineHeight: 32, tracking: -0.01 },
      "heading-2": { size: 20, lineHeight: 26, tracking: 0 },
      "heading-3": { tracking: 0 },
      body: { size: 15, lineHeight: 22 },
      label: { size: 11, lineHeight: 14, tracking: 0.14 },
      action: { weight: 500 },
      "amount-xl": { size: 50, lineHeight: 52, weight: 300 },
      "amount-l": { size: 32, lineHeight: 40, weight: 300, tracking: 0 },
      "amount-m": { size: 20, lineHeight: 26, weight: 500, tracking: 0 },
      "amount-s": { weight: 400 },
      caption: { lineHeight: 18, weight: 400, tracking: 0 },
      "table-head": { lineHeight: 18, weight: 600, tracking: 0 },
      "page-tab": { size: 14.5 },
      "kpi-value": { weight: 500, tracking: 0 },
      subline: { size: 13, lineHeight: 18 },
    },
  },
};

/** Every token of one design version. */
export interface DesignTokens {
  readonly colors: Readonly<Record<ColorTokenName, ColorToken>>;
  readonly addedColors: Readonly<Record<string, ThemeValues>>;
  readonly shadows: Readonly<Record<ShadowToken, ThemeValues>>;
  readonly addedShadows: Readonly<Record<string, ThemeValues>>;
  readonly motion: Readonly<Record<MotionToken, number>>;
  readonly radii: Readonly<Record<RadiusToken, number>>;
  readonly addedRadii: Readonly<Record<string, number>>;
  readonly fontFamilies: Readonly<Record<FontFamilyName, string>>;
  readonly typeStyles: Readonly<Record<string, TypeStyle>>;
}

const BASE = { colors, shadows, motion, radii, fontFamilies };

/** The tokens of a design version: the base values with that version's overrides on top. */
export function designTokens(design: DesignName, source: DesignSource = designOverrides): DesignTokens {
  const o = source[design];
  const overridden = Object.fromEntries(
    COLOR_TOKEN_NAMES.map((name) => {
      const v = o.colors?.[name];
      return [name, v ? { ...colors[name], light: v.light, dark: v.dark } : colors[name]];
    }),
  ) as Record<ColorTokenName, ColorToken>;
  const typeOverrides: Readonly<Record<string, TypeStyleOverride | undefined>> = o.typeStyles ?? {};
  return {
    colors: overridden,
    addedColors: o.addedColors ?? {},
    shadows: { ...BASE.shadows, ...o.shadows },
    addedShadows: o.addedShadows ?? {},
    motion: { ...BASE.motion, ...o.motion },
    radii: { ...BASE.radii, ...o.radii },
    addedRadii: o.addedRadii ?? {},
    fontFamilies: { ...BASE.fontFamilies, ...o.fontFamilies },
    typeStyles: Object.fromEntries(
      Object.entries(TYPE_STYLES).map(([n, s]) => [n, { ...s, ...typeOverrides[n] }]),
    ),
  };
}

/** Names of the tokens (by group) whose value differs between at least two design versions. */
export interface DesignDifferences {
  readonly colors: readonly ColorTokenName[];
  readonly addedColors: readonly string[];
  readonly shadows: readonly ShadowToken[];
  readonly addedShadows: readonly string[];
  readonly motion: readonly MotionToken[];
  readonly radii: readonly RadiusToken[];
  readonly addedRadii: readonly string[];
  readonly fontFamilies: readonly FontFamilyName[];
  /** Type styles whose size, line height, weight or tracking differs (a family change: `fontFamilies`). */
  readonly typeStyles: readonly string[];
}

export function designDifferences(source: DesignSource = designOverrides): DesignDifferences {
  const sets = DESIGNS.map((d) => designTokens(d, source));
  const differs = <K extends string>(names: readonly K[], value: (t: DesignTokens, k: K) => string) =>
    names.filter((k) => new Set(sets.map((t) => value(t, k))).size > 1);
  const pair = (v: ThemeValues | undefined) => (v ? `${v.light}|${v.dark}` : "");
  const added = (group: (t: DesignTokens) => Readonly<Record<string, unknown>>) => [
    ...new Set(sets.flatMap((t) => Object.keys(group(t)))),
  ];
  const metrics = ({ size, lineHeight, weight, tracking }: TypeStyle) =>
    `${size}|${lineHeight}|${weight}|${tracking}`;
  return {
    colors: differs(COLOR_TOKEN_NAMES, (t, k) => pair(t.colors[k])),
    addedColors: differs(
      added((t) => t.addedColors),
      (t, k) => pair(t.addedColors[k]),
    ),
    shadows: differs(Object.keys(shadows) as ShadowToken[], (t, k) => pair(t.shadows[k])),
    addedShadows: differs(
      added((t) => t.addedShadows),
      (t, k) => pair(t.addedShadows[k]),
    ),
    motion: differs(Object.keys(motion) as MotionToken[], (t, k) => String(t.motion[k])),
    radii: differs(Object.keys(radii) as RadiusToken[], (t, k) => String(t.radii[k])),
    addedRadii: differs(
      added((t) => t.addedRadii),
      (t, k) => String(t.addedRadii[k] ?? ""),
    ),
    fontFamilies: differs(Object.keys(fontFamilies) as FontFamilyName[], (t, k) => t.fontFamilies[k]),
    typeStyles: differs(Object.keys(TYPE_STYLES), (t, k) => metrics(t.typeStyles[k]!)),
  };
}

/** The value of a colour token (base or added) in a version and theme; undefined when the version has no such token. */
export function colorValue(tokens: DesignTokens, name: string, theme: ThemeName): string | undefined {
  return ((tokens.colors as Record<string, ThemeValues | undefined>)[name] ?? tokens.addedColors[name])?.[
    theme
  ];
}
