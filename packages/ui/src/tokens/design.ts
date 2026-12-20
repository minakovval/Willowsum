/**
 * Design versions — release ds, row B2: the tokens of every design version (v1, v2) come from one source.
 * v1 is the token files as they are (`color.ts`, `elevation.ts`, `spacing.ts`, `typography.ts`); every other
 * version is v1 plus its overrides below, so a value lives in exactly one place. The version is chosen with one
 * `data-design` attribute (on the root element, or on an element that also carries `data-theme`, as a gallery
 * frame does); without the attribute the default version applies. `css.ts` writes, for every version, only the
 * tokens that differ between versions.
 *
 * v2 has no overrides yet: its values come from the requirement tables that row A2 of the release brings
 * (decision log 2026-12-19-ds-b2-design-versions-part-1). Until then v2 draws exactly as v1.
 */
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

/** What a design version may change. Theme-independent tokens (radii, fonts) and per-theme ones (colours, shadows). */
export interface DesignOverrides {
  readonly colors?: Partial<Record<ColorTokenName, ThemeValues>>;
  readonly shadows?: Partial<Record<ShadowToken, ThemeValues>>;
  readonly radii?: Partial<Record<RadiusToken, number>>;
  readonly fontFamilies?: Partial<Record<FontFamilyName, string>>;
}

export type DesignSource = Readonly<Record<DesignName, DesignOverrides>>;

/** The single source of design versions: v1 is the base files, so its overrides stay empty. */
export const designOverrides: DesignSource = {
  v1: {},
  v2: {},
};

/** Every token of one design version. */
export interface DesignTokens {
  readonly colors: Readonly<Record<ColorTokenName, ColorToken>>;
  readonly shadows: Readonly<Record<ShadowToken, ThemeValues>>;
  readonly radii: Readonly<Record<RadiusToken, number>>;
  readonly fontFamilies: Readonly<Record<FontFamilyName, string>>;
}

const BASE: DesignTokens = { colors, shadows, radii, fontFamilies };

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
    shadows: { ...BASE.shadows, ...o.shadows },
    radii: { ...BASE.radii, ...o.radii },
    fontFamilies: { ...BASE.fontFamilies, ...o.fontFamilies },
  };
}

/** Names of the tokens (by group) whose value differs between at least two design versions. */
export interface DesignDifferences {
  readonly colors: readonly ColorTokenName[];
  readonly shadows: readonly ShadowToken[];
  readonly radii: readonly RadiusToken[];
  readonly fontFamilies: readonly FontFamilyName[];
}

export function designDifferences(source: DesignSource = designOverrides): DesignDifferences {
  const sets = DESIGNS.map((d) => designTokens(d, source));
  const differs = <K extends string>(names: readonly K[], value: (t: DesignTokens, k: K) => string) =>
    names.filter((k) => new Set(sets.map((t) => value(t, k))).size > 1);
  const pair = (v: ThemeValues) => `${v.light}|${v.dark}`;
  return {
    colors: differs(COLOR_TOKEN_NAMES, (t, k) => pair(t.colors[k])),
    shadows: differs(Object.keys(shadows) as ShadowToken[], (t, k) => pair(t.shadows[k])),
    radii: differs(Object.keys(radii) as RadiusToken[], (t, k) => String(t.radii[k])),
    fontFamilies: differs(Object.keys(fontFamilies) as FontFamilyName[], (t, k) => t.fontFamilies[k]),
  };
}
