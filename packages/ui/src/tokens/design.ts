/**
 * Design versions — release ds, row B2: the tokens of every design version (v1, v2) come from one source.
 * v1 is the token files as they are (`color.ts`, `elevation.ts`, `spacing.ts`, `typography.ts`); every other
 * version is v1 plus its overrides below, so a value lives in exactly one place. The version is chosen with one
 * `data-design` attribute (on the root element, or on an element that also carries `data-theme`, as a gallery
 * frame does); without the attribute the default version applies. `css.ts` writes, for every version, only the
 * tokens that differ between versions.
 *
 * v2 (release ds, row C1) is the `@ds` requirement tables: DS-06 (the disabled field), DS-07 item 16 (asset
 * category colours), DS-09 (`radius-control`, `radius-card`, `radius-banner`); DS-08 (Onest) is C1 part 2.
 * Tokens v1 has no counterpart for are `added*`: only v2 defines them, so v1 stays as it was (decision log
 * 2026-12-20-ds-c1-tokens).
 */
import { assetColors } from "./assets.ts";
import { colors, COLOR_TOKEN_NAMES, type ColorToken, type ColorTokenName, type ThemeName } from "./color.ts";
import { shadows, type ShadowToken } from "./elevation.ts";
import { radii, type RadiusToken } from "./spacing.ts";
import { fontFamilies, type FontFamilyName } from "./typography.ts";

export type DesignName = "v1" | "v2";
export const DESIGNS: readonly DesignName[] = ["v1", "v2"];
/** The version without a `data-design` attribute. v2 becomes the default at the end of the release (row B2). */
export const DEFAULT_DESIGN: DesignName = "v1";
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

/**
 * What a design version may change. Theme-independent tokens (radii, fonts) and per-theme ones
 * (colours, shadows). `addedColors` and `addedRadii` are tokens of this version only.
 */
export interface DesignOverrides {
  readonly colors?: Partial<Record<ColorTokenName, ThemeValues>>;
  readonly addedColors?: Readonly<Record<string, ThemeValues>>;
  readonly shadows?: Partial<Record<ShadowToken, ThemeValues>>;
  readonly radii?: Partial<Record<RadiusToken, number>>;
  readonly addedRadii?: Readonly<Record<string, number>>;
  readonly fontFamilies?: Partial<Record<FontFamilyName, string>>;
}

export type DesignSource = Readonly<Record<DesignName, DesignOverrides>>;

/** The single source of design versions: v1 is the base files, so its overrides stay empty. */
export const designOverrides: DesignSource = {
  v1: {},
  v2: {
    colors: {
      "disabled-bg": { light: "#EEEFF2", dark: "#1B3F6E" },
      "disabled-ink": { light: "#566174", dark: "#9DB2C8" },
    },
    addedColors: assetColors,
    addedRadii: { "radius-control": 12, "radius-card": 20, "radius-banner": 24 },
  },
};

/** Every token of one design version. */
export interface DesignTokens {
  readonly colors: Readonly<Record<ColorTokenName, ColorToken>>;
  readonly addedColors: Readonly<Record<string, ThemeValues>>;
  readonly shadows: Readonly<Record<ShadowToken, ThemeValues>>;
  readonly radii: Readonly<Record<RadiusToken, number>>;
  readonly addedRadii: Readonly<Record<string, number>>;
  readonly fontFamilies: Readonly<Record<FontFamilyName, string>>;
}

const BASE = { colors, shadows, radii, fontFamilies };

/** The tokens of a design version: the base values with that version's overrides on top. */
export function designTokens(design: DesignName, source: DesignSource = designOverrides): DesignTokens {
  const o = source[design];
  const overridden = Object.fromEntries(
    COLOR_TOKEN_NAMES.map((name) => {
      const v = o.colors?.[name];
      return [name, v ? { ...colors[name], light: v.light, dark: v.dark } : colors[name]];
    }),
  ) as Record<ColorTokenName, ColorToken>;
  return {
    colors: overridden,
    addedColors: o.addedColors ?? {},
    shadows: { ...BASE.shadows, ...o.shadows },
    radii: { ...BASE.radii, ...o.radii },
    addedRadii: o.addedRadii ?? {},
    fontFamilies: { ...BASE.fontFamilies, ...o.fontFamilies },
  };
}

/** Names of the tokens (by group) whose value differs between at least two design versions. */
export interface DesignDifferences {
  readonly colors: readonly ColorTokenName[];
  readonly addedColors: readonly string[];
  readonly shadows: readonly ShadowToken[];
  readonly radii: readonly RadiusToken[];
  readonly addedRadii: readonly string[];
  readonly fontFamilies: readonly FontFamilyName[];
}

export function designDifferences(source: DesignSource = designOverrides): DesignDifferences {
  const sets = DESIGNS.map((d) => designTokens(d, source));
  const differs = <K extends string>(names: readonly K[], value: (t: DesignTokens, k: K) => string) =>
    names.filter((k) => new Set(sets.map((t) => value(t, k))).size > 1);
  const pair = (v: ThemeValues | undefined) => (v ? `${v.light}|${v.dark}` : "");
  const added = (group: (t: DesignTokens) => Readonly<Record<string, unknown>>) => [
    ...new Set(sets.flatMap((t) => Object.keys(group(t)))),
  ];
  return {
    colors: differs(COLOR_TOKEN_NAMES, (t, k) => pair(t.colors[k])),
    addedColors: differs(
      added((t) => t.addedColors),
      (t, k) => pair(t.addedColors[k]),
    ),
    shadows: differs(Object.keys(shadows) as ShadowToken[], (t, k) => pair(t.shadows[k])),
    radii: differs(Object.keys(radii) as RadiusToken[], (t, k) => String(t.radii[k])),
    addedRadii: differs(
      added((t) => t.addedRadii),
      (t, k) => String(t.addedRadii[k] ?? ""),
    ),
    fontFamilies: differs(Object.keys(fontFamilies) as FontFamilyName[], (t, k) => t.fontFamilies[k]),
  };
}

/** The value of a colour token (base or added) in a version and theme; undefined when the version has no such token. */
export function colorValue(tokens: DesignTokens, name: string, theme: ThemeName): string | undefined {
  return ((tokens.colors as Record<string, ThemeValues | undefined>)[name] ?? tokens.addedColors[name])?.[
    theme
  ];
}
