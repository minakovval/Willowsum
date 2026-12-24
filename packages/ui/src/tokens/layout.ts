/** Breakpoints and layout — DS-10, DS-09 item 8, CMP-69. All values in px. */

/** DS-10 item 3. `min` is the smallest supported width. */
export const breakpoints = {
  min: 360,
  medium: 600,
  wide: 1024,
  sidebar: 1280,
  large: 1440,
} as const;

export type WidthClass = "narrow" | "medium" | "wide" | "large";

export interface WidthClassSpec {
  from: number;
  /** Inclusive upper bound; `null` for no limit. */
  to: number | null;
  columns: number;
  margin: number;
  gutter: number;
  /** Gap between page bands (DS-10 item 5). */
  bandGap: number;
  /** Card inner padding (DS-09 item 2). */
  cardPadding: number;
}

/** DS-10 item 2. The narrow class starts at 0 so widths under 360 px still get it (edge case). */
export const widthClasses: Readonly<Record<WidthClass, WidthClassSpec>> = {
  narrow: { from: 0, to: 599, columns: 4, margin: 16, gutter: 16, bandGap: 32, cardPadding: 16 },
  medium: { from: 600, to: 1023, columns: 8, margin: 24, gutter: 24, bandGap: 32, cardPadding: 24 },
  wide: { from: 1024, to: 1439, columns: 12, margin: 32, gutter: 24, bandGap: 48, cardPadding: 24 },
  large: { from: 1440, to: null, columns: 12, margin: 32, gutter: 24, bandGap: 48, cardPadding: 24 },
};

export const widthClassOf = (width: number): WidthClass =>
  width >= breakpoints.large
    ? "large"
    : width >= breakpoints.wide
      ? "wide"
      : width >= breakpoints.medium
        ? "medium"
        : "narrow";

export type NavForm = "bottom" | "rail" | "top";

/** DS-10 acceptance 1 / CMP-69: bottom bar < 600, rail 600–1279, top menu ≥ 1280. */
export const navFormOf = (width: number): NavForm =>
  width >= breakpoints.sidebar ? "top" : width >= breakpoints.medium ? "rail" : "bottom";

export const layout = {
  "content-max": 1200,
  "rail-width": 64,
  /** DS-09@ds FR 8: the shell with the top menu (CMP-69@ds), values of the owner's canvas. */
  "shell-header-height": 68,
  "shell-row-height": 48,
  "shell-inset": 40,
  "shell-row-inset": 34,
  "shell-main-top": 26,
  "shell-header-gap": 36,
  "shell-nav-gap": 30,
  "shell-mark": 26,
  "shell-name": 20,
  "shell-avatar": 36,
  "shell-pill-height": 32,
  "shell-menu-width": 300,
  "shell-search-width": 300,
  "shell-panel-width": 400,
  "shell-menu-pad": 6,
  "shell-menu-tile": 30,
  /** CMP-69: bottom bar height without the safe area. */
  "bottom-bar-height": 56,
  /** CMP-69: compact top row. */
  "top-bar-height": 56,
  "rail-item": 56,
  /** DS-10 item 9, DS-14 item 7. */
  "touch-target": 44,
  /**
   * DS-14@ds FR 7, CMP-01@ds FR 2: the visible height of the default `md` button in design v2 (the hit area is still
   * `touch-target`). v1 does not use it.
   */
  "control-md": 40,
  /**
   * CMP-11@ds FR 3 (#2083): the gap between the tabs of a card, `space-5` + `space-1`; design v2 only (v1 keeps
   * `space-2`).
   */
  "tab-gap": 28,
  /** CMP-11@ds FR 4 (#2083): the thickness of the active tab's underline, twice the 1 px divider; design v2 only. */
  "tab-indicator": 2,
  "focus-ring-width": 3,
  "focus-ring-offset": 2,
  /** DS-10 item 7: a table becomes a stack of cards below this container width. */
  "table-stack-below": 520,
  /** CMP-21@PoC «Розміри і стиль»: every dialog is at most 560 px wide (three equal buttons in one row). */
  "dialog-width": 560,
  /** Design v2, board DS14 «Діалог»: a short confirmation (a title, one or two sentences, the buttons). */
  "dialog-width-confirm": 440,
  /** CMP-21@PoC: only «Розділити транзакцію» (split rows with amount, category and month). */
  "dialog-width-split": 640,
  /** CMP-21@PoC: only the recognised receipt next to its original. */
  "dialog-width-wide": 900,
} as const;

export const iconSizes = [16, 20, 24, 32, 40] as const;
export type IconSize = (typeof iconSizes)[number];
/**
 * CMP-33@ds FR 1, DS-12@ds FR 2 (owner, 2026-12-18, Q-101: «як на дошках v2»): the icon stroke by size, in units of the
 * 24 grid (`stroke-width`): 2 at 16 px and below, 1.8 at 18 and 20 px, 1.6 at 24 px and above.
 */
export const iconStroke = (px: number): number => (px <= 16 ? 2 : px <= 20 ? 1.8 : 1.6);
/** CMP-33@ds FR 1: «+» and «✓» inside buttons draw a 1.5 px line on screen. */
export const ICON_STROKE_BUTTON = 1.5;
/** DS-12@PoC item 2: dots («ще», «список», «інфо») are solid dots 2.5 px across on screen. */
export const ICON_DOT = 2.5;

/** Media query strings for matchMedia; CSS cannot read custom properties inside @media. */
export const mediaQueries = {
  medium: `(min-width: ${breakpoints.medium}px)`,
  wide: `(min-width: ${breakpoints.wide}px)`,
  sidebar: `(min-width: ${breakpoints.sidebar}px)`,
  large: `(min-width: ${breakpoints.large}px)`,
  reducedMotion: "(prefers-reduced-motion: reduce)",
  dark: "(prefers-color-scheme: dark)",
} as const;
