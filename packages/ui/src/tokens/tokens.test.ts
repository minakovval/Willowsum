// @vitest-environment node
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  brandColors,
  buildTokensCss,
  colors,
  COLOR_TOKEN_NAMES,
  componentTypeScale,
  easings,
  layers,
  layout,
  motion,
  navFormOf,
  radii,
  shadows,
  space,
  typeScale,
  widthClasses,
  widthClassOf,
  breakpoints,
  designTokens,
  type ColorTokenName,
} from "./index.ts";
import { MARK_COLORS } from "./mark.generated.ts";

describe("design tokens", () => {
  it("snapshot of every token (a change here must be a deliberate DS change)", () => {
    expect({
      colors,
      brandColors,
      typeScale,
      componentTypeScale,
      space,
      radii,
      shadows,
      layers,
      motion,
      easings,
      breakpoints,
      widthClasses,
      layout,
    }).toMatchSnapshot();
  });

  it("generated CSS snapshot", () => {
    // The mark's colours (and how many there are) come from brand/: kept out of the snapshot, asserted below.
    const marks = /( +)--ws-mark-\d+: [^;\n]+;\n(?: +--ws-mark-\d+: [^;\n]+;\n)*/g;
    const rules = /(?:\s*\.ws-mark-\d+ \{[^}]*\})+/g;
    const css = buildTokensCss().replace(marks, "$1--ws-mark-*: from brand/;\n");
    expect(css.replace(rules, "\n.ws-mark-* { one rule per shape }")).toMatchSnapshot();
  });

  it("DS-02@poc FR 4: every theme block of the CSS declares the mark colours of brand/ for its theme", () => {
    const css = buildTokensCss();
    const declared = [...css.matchAll(/color-scheme: (light|dark);[^}]*/g)];
    expect(declared.length).toBeGreaterThanOrEqual(2);
    for (const [block, theme] of declared)
      expect([...block.matchAll(/--ws-mark-\d+: ([^;]+);/g)].map((m) => m[1])).toEqual(
        MARK_COLORS[theme as "light" | "dark"],
      );
    expect(css.match(/--ws-mark-\d+:/g)).toHaveLength(declared.length * MARK_COLORS.light.length);
    expect([...css.matchAll(/\.ws-mark-(\d+) \{\s*fill: var\(--ws-mark-\1\);\s*\}/g)]).toHaveLength(
      MARK_COLORS.light.length,
    );
  });

  it("committed tokens.css is up to date (run `pnpm --filter @willowsum/ui build`)", () => {
    const path = fileURLToPath(new URL("../styles/tokens.css", import.meta.url));
    expect(readFileSync(path, "utf8")).toBe(buildTokensCss());
  });
});

/**
 * The DS-06@poc table «Токен | Світла тема», row for row (item 2): the exact values live here, the other
 * DS-06 tests check roles (release ds, row B1). Copied here rather than read from
 * docs/: the `web` CI job is skipped on docs-only PRs, so a test that reads docs/ could go stale
 * silently (tools/pr-rules ci-paths rule, review #92). A change of the table changes this list.
 */
const TABLE: readonly (readonly [string, string])[] = [
  ["surface-100", "#FBFBFA"],
  ["surface-200", "#FFFFFF"],
  ["surface-300", "#F1F1EF"],
  ["ink", "#1B2230"],
  ["ink-muted", "#566174"],
  ["line", "#E5E5E2"],
  ["border-control", "#7B8494"],
  ["brand", "#0B2545"],
  ["brand-hover", "#173A66"],
  ["brand-tint", "#E6ECF4"],
  ["brand-pressed", "#061833"],
  ["on-brand", "#F6F1E8"],
  ["brand-2", "#1D4E89"],
  ["accent", "#E3A33B"],
  ["on-accent", "#0B2545"],
  ["link", "#1D4E89"],
  ["focus", "#1D4E89"],
  ["gain", "#27704C"],
  ["loss", "#B23A3A"],
  ["gain-soft", "#387F5A"],
  ["loss-soft", "#C34A48"],
  ["usage-0", "#0E7A3B"],
  ["usage-30", "#34A853"],
  ["usage-55", "#7CC242"],
  ["usage-75", "#C9C21A"],
  ["usage-95", "#FBBC05"],
  ["over-1", "#E3A39B"],
  ["over-2", "#DE7A6F"],
  ["over-3", "#E5584A"],
  ["over-4", "#F2281A"],
  ["over-5", "#D21C10"],
  ["over-6", "#B5180C"],
  ["over-7", "#94130A"],
  ["over-8", "#7A0F08"],
  ["chart-cat-1", "#5872D2"],
  ["chart-cat-2", "#0E9161"],
  ["chart-cat-3", "#9C7305"],
  ["chart-cat-4", "#097FCD"],
  ["chart-cat-5", "#C35047"],
  ["chart-cat-6", "#9B5BB6"],
  ["chart-cat-7", "#0F899B"],
  ["chart-cat-8", "#678800"],
  ["chart-group-income-1", "#BA4E84"],
  ["chart-group-income-2", "#BE590F"],
  ["chart-transfer", "#9DB2C8"],
  ["chart-other", "#9AA3AF"],
  ["chart-reference", "rgba(27, 34, 48, 0.6)"],
  ["goal-0", "#FFD000"],
  ["goal-25", "#E6CF1A"],
  ["goal-55", "#9ACD32"],
  ["goal-80", "#4CAF50"],
  ["goal-100", "#2E7D32"],
  ["goal-paused", "#C5CAD1"],
  ["on-warning", "#7A4505"],
  ["tint-warning", "#FBF3E8"],
  ["warning-line", "#A15C07"],
  ["disabled-bg", "#E7E1D3"],
  ["disabled-ink", "#8A8F99"],
  ["overlay", "rgba(11, 37, 69, 0.45)"],
  ["scrim", "rgba(11, 37, 69, 0.36)"],
  ["surface-inset", "#FAFAF8"],
  ["tint-info", "#EEF2F7"],
  ["tint-positive", "#E9F3EE"],
  ["tint-negative", "#F8ECEC"],
  ["skeleton", "#ECEEF1"],
];

describe("exact DS values", () => {
  it("DS-06@poc AC1: the light value of every token in the table is exactly the token", () => {
    expect(TABLE).toHaveLength(COLOR_TOKEN_NAMES.length);
    for (const [name, light] of TABLE) {
      expect(COLOR_TOKEN_NAMES, name).toContain(name);
      expect(colors[name as ColorTokenName].light, name).toBe(light);
    }
  });

  it("DS-06@poc FR 6: the named brand colours Navy, Blue, Amber, Steel, Sand and Paper", () => {
    expect(brandColors).toEqual({
      navy: "#0B2545",
      blue: "#1D4E89",
      amber: "#E3A33B",
      steel: "#9DB2C8",
      sand: "#EBDFC6",
      paper: "#F6F1E8",
    });
  });

  it("DS-06 table: both columns, e.g. light ink-muted #566174", () => {
    expect(colors["ink-muted"]).toMatchObject({ light: "#566174", dark: "#9DB2C8" });
    expect(colors["surface-100"]).toMatchObject({ light: "#FBFBFA", dark: "#0B2545" });
    expect(colors.overlay).toMatchObject({ light: "rgba(11, 37, 69, 0.45)", dark: "rgba(0, 0, 0, 0.6)" });
  });

  it("DS-01@poc AC1: the quiet button's `link` text is #1D4E89, dark #9DB2C8", () => {
    expect(colors.link).toMatchObject({ light: "#1D4E89", dark: "#9DB2C8" });
  });

  it("DS-01@poc FR 25 and FR 26: the usage stops, the eight overspend shades and the soft steps in both themes", () => {
    expect(
      (["usage-0", "usage-30", "usage-55", "usage-75", "usage-95"] as const).map((n) => colors[n].light),
    ).toEqual(["#0E7A3B", "#34A853", "#7CC242", "#C9C21A", "#FBBC05"]);
    expect(([1, 2, 3, 4, 5, 6, 7, 8] as const).map((i) => colors[`over-${i}`].light)).toEqual([
      "#E3A39B",
      "#DE7A6F",
      "#E5584A",
      "#F2281A",
      "#D21C10",
      "#B5180C",
      "#94130A",
      "#7A0F08",
    ]);
    expect(colors["gain-soft"]).toMatchObject({ light: "#387F5A", dark: "#3EAC79" });
    expect(colors["loss-soft"]).toMatchObject({ light: "#C34A48", dark: "#DD7F7F" });
  });

  it("DS-09 / CMP-11@accounts states: the touch target is 44 px and the focus ring 3 px wide", () => {
    expect(layout["touch-target"]).toBe(44);
    expect(layout["focus-ring-width"]).toBe(3);
    const css = buildTokensCss();
    expect(css).toContain("--ws-touch-target: 44px;");
    expect(css).toContain("--ws-focus-ring-width: 3px;");
  });

  it("DS-14@poc FR 3: the focus ring is 3 px solid with a 2 px offset (`focus-ring-width`, `focus-ring-offset`)", () => {
    expect(layout["focus-ring-width"]).toBe(3);
    expect(layout["focus-ring-offset"]).toBe(2);
    expect(buildTokensCss()).toContain("--ws-focus-ring-offset: 2px;");
  });

  it("DS-09@ds FR 8: the content and the shell sizes are tokens", () => {
    expect(layout["content-max"]).toBe(1200);
    expect(layout["rail-width"]).toBe(64);
    const css = buildTokensCss();
    for (const [name, value] of [
      ["shell-header-height", 68],
      ["shell-row-height", 48],
      ["shell-inset", 40],
      ["shell-row-inset", 28],
      ["shell-main-top", 26],
      ["shell-mark", 26],
      ["shell-avatar", 36],
      ["shell-pill-height", 32],
      ["shell-menu-width", 300],
      ["shell-menu-tile", 30],
      ["shell-header-gap", 36],
      ["shell-nav-gap", 30],
      ["shell-name", 20],
      ["shell-search-width", 300],
      ["shell-panel-width", 400],
      ["shell-menu-pad", 6],
    ] as const) {
      expect(layout[name], name).toBe(value);
      expect(css).toContain(`--ws-${name}: ${value}px;`);
    }
    expect(css).not.toContain("--ws-sidebar-width");
  });

  it("DS-06 / DS-07 chart scheme is kept exactly (owner, 2026-11-05) (DS-07@poc FR 15)", () => {
    expect(
      (
        [
          "chart-cat-1",
          "chart-cat-2",
          "chart-cat-3",
          "chart-cat-4",
          "chart-cat-5",
          "chart-cat-6",
          "chart-cat-7",
          "chart-cat-8",
        ] as const
      ).map((n) => colors[n].light),
    ).toEqual(["#5872D2", "#0E9161", "#9C7305", "#097FCD", "#C35047", "#9B5BB6", "#0F899B", "#678800"]);
    expect(colors["chart-group-income-1"].light).toBe("#BA4E84");
    expect(colors["chart-group-income-2"].light).toBe("#BE590F");
    expect(colors["chart-transfer"].light).toBe("#9DB2C8");
    expect(colors["chart-other"].light).toBe("#9AA3AF");
    expect(colors["chart-reference"]).toMatchObject({
      light: "rgba(27, 34, 48, 0.6)",
      dark: "rgba(246, 241, 232, 0.6)",
    });
    expect(
      (["usage-0", "usage-30", "usage-55", "usage-75", "usage-95"] as const).map((n) => colors[n].light),
    ).toEqual(["#0E7A3B", "#34A853", "#7CC242", "#C9C21A", "#FBBC05"]);
    expect(
      (["over-1", "over-2", "over-3", "over-4", "over-5", "over-6", "over-7", "over-8"] as const).map(
        (n) => colors[n].light,
      ),
    ).toEqual(["#E3A39B", "#DE7A6F", "#E5584A", "#F2281A", "#D21C10", "#B5180C", "#94130A", "#7A0F08"]);
  });

  it("canvas P0 tokens (owner decision 2026-11-05): tints, goals, scrim, shadows", () => {
    expect(colors["surface-inset"]).toMatchObject({ light: "#FAFAF8", dark: "#0F2B50" });
    expect(colors["tint-info"]).toMatchObject({ light: "#EEF2F7", dark: "#1B3F6E" });
    expect(colors["tint-warning"]).toMatchObject({ light: "#FBF3E8", dark: "#3A3122" });
    expect(colors["on-warning"]).toMatchObject({ light: "#7A4505", dark: "#F2C27A" });
    expect(colors["tint-positive"]).toMatchObject({ light: "#E9F3EE", dark: "#173F36" });
    expect(colors["tint-negative"]).toMatchObject({ light: "#F8ECEC", dark: "#4A2532" });
    expect(colors.skeleton).toMatchObject({ light: "#ECEEF1", dark: "#1B3F6E" });
    expect(
      (["goal-0", "goal-25", "goal-55", "goal-80", "goal-100", "goal-paused"] as const).map(
        (n) => colors[n].light,
      ),
    ).toEqual(["#FFD000", "#E6CF1A", "#9ACD32", "#4CAF50", "#2E7D32", "#C5CAD1"]);
    expect(colors.scrim).toMatchObject({ light: "rgba(11, 37, 69, 0.36)", dark: "rgba(0, 0, 0, 0.55)" });
    expect(shadows["shadow-raised"].light).toBe(
      "0 1px 2px rgba(11, 37, 69, 0.10), 0 4px 12px rgba(11, 37, 69, 0.06)",
    );
    expect(shadows["shadow-popover"].light).toBe("0 8px 24px rgba(11, 37, 69, 0.16)");
    expect(shadows["shadow-dialog"].light).toBe(
      "0 2px 4px rgba(11, 37, 69, 0.06), 0 24px 48px rgba(11, 37, 69, 0.20)",
    );
    const css = buildTokensCss();
    expect(css).toContain("--ws-chart-1: var(--ws-brand);");
    expect(css).toContain("--ws-chart-4: var(--ws-border-control);");
    expect(css).toContain(
      "--ws-chart-other-hatch: repeating-linear-gradient(45deg, var(--ws-ink-muted) 0 3px, var(--ws-surface-200) 3px 6px);",
    );
    expect(css).toContain("--ws-scrim-blur: 2px;");
    expect(css).toContain("--ws-radius-xl: 16px;");
  });

  it("emits every colour token for both themes in the CSS", () => {
    const css = buildTokensCss();
    for (const [name, t] of Object.entries(colors)) {
      expect(css).toContain(`--ws-${name}: ${t.light};`);
      expect(css).toContain(`--ws-${name}: ${t.dark};`);
    }
    expect(css).toContain('[data-theme="dark"] {');
    expect(css).toContain('@media (prefers-color-scheme: dark) {\n  :root:not([data-theme="light"]) {');
  });

  it("DS-08 heading-1 is Inter Tight 600, 28/34 px, −0.02 em, in rem", () => {
    expect(typeScale["heading-1"]).toMatchObject({
      family: "display",
      size: 28,
      lineHeight: 34,
      weight: 600,
      tracking: -0.02,
    });
    const css = buildTokensCss();
    expect(css).toContain("--ws-text-heading-1-size: 1.75rem;");
    expect(css).toContain("--ws-text-heading-1-line: 2.125rem;");
    expect(css).toMatch(/\.ws-text-amount-m \{[^}]*tabular-nums/);
    expect(css).toMatch(/\.ws-text-label \{[^}]*uppercase/);
  });

  it("CMP-07 amount sizes by role: Inter Tight totals 32/40, 24/30, 18/24; Inter rows 14/20 (CMP-07@poc AC9)", () => {
    const pick = (name: keyof typeof typeScale) => {
      const { family, size, lineHeight, weight } = typeScale[name];
      return { family, size, lineHeight, weight };
    };
    expect(pick("amount-xl")).toEqual({ family: "display", size: 32, lineHeight: 40, weight: 600 });
    expect(pick("amount-l")).toEqual({ family: "display", size: 24, lineHeight: 30, weight: 600 });
    expect(pick("amount-m")).toEqual({ family: "display", size: 18, lineHeight: 24, weight: 600 });
    expect(pick("amount-s")).toEqual({ family: "sans", size: 14, lineHeight: 20, weight: 600 });
    for (const name of ["amount-xl", "amount-l", "amount-m", "amount-s"] as const) {
      expect(buildTokensCss()).toMatch(new RegExp(`\\.ws-text-${name} \\{[^}]*tabular-nums`));
    }
  });

  it("CMP-22 skeleton line is 12 px with a 6 px radius on the skeleton token, 1.6 s pass", () => {
    const base = readFileSync(fileURLToPath(new URL("../styles/base.css", import.meta.url)), "utf8");
    const rule = /\.ws-skeleton \{([^}]*)\}/.exec(base)?.[1] ?? "";
    expect(rule).toContain("height: var(--ws-space-3);");
    expect(rule).toContain("border-radius: calc(var(--ws-radius-md) - var(--ws-space-1) / 2);");
    expect(rule).toContain("background-color: var(--ws-skeleton);");
    expect(space["space-3"]).toBe(12);
    expect(motion["duration-skeleton"]).toBe(1600);
  });

  it("DS-09 spacing, radii and layers", () => {
    expect(Object.values(space)).toEqual([4, 8, 12, 16, 24, 32, 48, 64]);
    expect(radii).toEqual({
      "radius-none": 0,
      "radius-sm": 4,
      "radius-md": 8,
      "radius-lg": 14,
      "radius-xl": 16,
      "radius-pill": 999,
    });
    expect(layers["layer-nav"]).toBe(40);
    expect(layers["layer-top"]).toBe(1000);
    expect(layout["content-max"]).toBe(1200);
  });

  it("DS-13 reduced motion: ≤ 0.01 ms and a 2.4 s spinner", () => {
    expect(motion["duration-reduced"]).toBeLessThanOrEqual(0.01);
    expect(motion["duration-spinner-reduced"]).toBe(2400);
    expect(motion["duration-interaction"]).toBeGreaterThanOrEqual(motion["duration-hover-min"]);
    expect(motion["duration-interaction"]).toBeLessThanOrEqual(motion["duration-hover-max"]);
    expect(buildTokensCss()).toContain("@media (prefers-reduced-motion: reduce)");
  });

  it("CMP-20 toast: closes after 8 s (v1; 5 s in v2, CMP-20@ds FR 5), or 10 s with the «Відмінити» action", () => {
    expect(motion["duration-toast"]).toBe(8000);
    expect(motion["duration-toast-undo"]).toBe(10000);
    const css = buildTokensCss();
    expect(css).toContain("--ws-duration-toast: 8000ms;");
    expect(css).toContain("--ws-duration-toast-undo: 10000ms;");
  });

  it("DS-10 width classes and navigation forms", () => {
    expect(widthClassOf(359)).toBe("narrow");
    expect(widthClassOf(599)).toBe("narrow");
    expect(widthClassOf(600)).toBe("medium");
    expect(widthClassOf(740)).toBe("medium");
    expect(widthClassOf(1024)).toBe("wide");
    expect(widthClassOf(1440)).toBe("large");
    expect(navFormOf(599)).toBe("bottom");
    expect(navFormOf(600)).toBe("rail");
    expect(navFormOf(1279)).toBe("rail");
    expect(navFormOf(1280)).toBe("top");
    expect(widthClasses.narrow.cardPadding).toBe(16);
    expect(widthClasses.medium.cardPadding).toBe(24);
    expect(widthClasses.narrow.gutter).toBe(16);
    expect(widthClasses.medium.gutter).toBe(24);
  });
});

/** DS-06@ds item 2: the token table, light and dark columns (copied here: a test must not read docs/). */
const DS06_DS_TABLE: readonly (readonly [string, string, string])[] = [
  ["surface-100", "#FBFBFA", "#0B2545"],
  ["surface-200", "#FFFFFF", "#12305A"],
  ["surface-300", "#F1F1EF", "#1B3F6E"],
  ["ink", "#1B2230", "#F6F1E8"],
  ["ink-muted", "#566174", "#9DB2C8"],
  ["line", "#E5E5E2", "#24456F"],
  ["border-control", "#7B8494", "#6F8CB0"],
  ["brand", "#0B2545", "#EBDFC6"],
  ["brand-hover", "#173A66", "#F3EAD6"],
  ["brand-pressed", "#061833", "#D8CBAE"],
  ["brand-tint", "#E6ECF4", "#1B3F6E"],
  ["on-brand", "#F6F1E8", "#0B2545"],
  ["brand-2", "#1D4E89", "#9DB2C8"],
  ["accent", "#E3A33B", "#E3A33B"],
  ["on-accent", "#0B2545", "#0B2545"],
  ["link", "#1D4E89", "#9DB2C8"],
  ["focus", "#1D4E89", "#E3A33B"],
  ["gain", "#27704C", "#58C38F"],
  ["loss", "#B23A3A", "#F09090"],
  ["gain-soft", "#387F5A", "#3EAC79"],
  ["loss-soft", "#C34A48", "#DD7F7F"],
  ["usage-0", "#0E7A3B", "#0E7A3B"],
  ["usage-30", "#34A853", "#34A853"],
  ["usage-55", "#7CC242", "#7CC242"],
  ["usage-75", "#C9C21A", "#C9C21A"],
  ["usage-95", "#FBBC05", "#FBBC05"],
  ["over-1", "#E3A39B", "#E3A39B"],
  ["over-2", "#DE7A6F", "#DE7A6F"],
  ["over-3", "#E5584A", "#E5584A"],
  ["over-4", "#F2281A", "#F2281A"],
  ["over-5", "#D21C10", "#D21C10"],
  ["over-6", "#B5180C", "#B5180C"],
  ["over-7", "#94130A", "#94130A"],
  ["over-8", "#7A0F08", "#7A0F08"],
  ["chart-cat-1", "#5872D2", "#5973D2"],
  ["chart-cat-2", "#0E9161", "#0E9161"],
  ["chart-cat-3", "#9C7305", "#9C7305"],
  ["chart-cat-4", "#097FCD", "#097FCD"],
  // Dark 5 and 6 follow NFR-08@ds FR 3 (3 : 1), not the DS-06@ds table: lead decision, v2-decisions row 13 (#2165).
  ["chart-cat-5", "#C35047", "#C7544A"],
  ["chart-cat-6", "#9B5BB6", "#9F5FBA"],
  ["chart-cat-7", "#0F899B", "#0F899B"],
  ["chart-cat-8", "#678800", "#678800"],
  ["chart-group-income-1", "#BA4E84", "#BA4E84"],
  ["chart-group-income-2", "#BE590F", "#BE590F"],
  ["chart-transfer", "#9DB2C8", "#9DB2C8"],
  ["chart-other", "#9AA3AF", "#9AA3AF"],
  ["chart-reference", "rgba(27, 34, 48, 0.6)", "rgba(246, 241, 232, 0.6)"],
  ["goal-0", "#FFD000", "#FFD000"],
  ["goal-25", "#E6CF1A", "#E6CF1A"],
  ["goal-55", "#9ACD32", "#9ACD32"],
  ["goal-80", "#4CAF50", "#4CAF50"],
  ["goal-100", "#2E7D32", "#2E7D32"],
  ["goal-paused", "#C5CAD1", "#C5CAD1"],
  ["on-warning", "#7A4505", "#F2C27A"],
  ["tint-warning", "#FBF3E8", "#3A3122"],
  ["warning-line", "#A15C07", "#E0A04A"],
  ["disabled-bg", "#EEEFF2", "#1B3F6E"],
  ["disabled-ink", "#566174", "#9DB2C8"],
  ["overlay", "rgba(11, 37, 69, 0.45)", "rgba(0, 0, 0, 0.6)"],
  ["scrim", "rgba(11, 37, 69, 0.36)", "rgba(0, 0, 0, 0.55)"],
  ["surface-inset", "#FAFAF8", "#0F2B50"],
  ["tint-info", "#EEF2F7", "#1B3F6E"],
  ["tint-positive", "#E9F3EE", "#173F36"],
  ["tint-negative", "#F8ECEC", "#4A2532"],
  ["skeleton", "#ECEEF1", "#1B3F6E"],
];

describe("design v2 values (release ds, row C1 part 1)", () => {
  const v2 = designTokens("v2");

  it("DS-06@ds AC1: in v2 every token of the table has exactly its light and its dark value", () => {
    expect(DS06_DS_TABLE).toHaveLength(COLOR_TOKEN_NAMES.length);
    for (const [name, light, dark] of DS06_DS_TABLE) {
      expect(COLOR_TOKEN_NAMES, name).toContain(name);
      expect(v2.colors[name as ColorTokenName], name).toMatchObject({ light, dark });
    }
  });

  it("DS-06@ds AC1: the v2 disabled field is #EEEFF2 / #1B3F6E with text #566174 / #9DB2C8 on the root with data-design", () => {
    const css = buildTokensCss();
    expect(css).toContain(
      ':root[data-design="v2"]:not([data-theme="dark"]),\n:root[data-design="v2"] [data-theme="light"] {\n  --ws-disabled-bg: #EEEFF2;\n  --ws-disabled-ink: #566174;',
    );
    expect(css).toContain(
      ':root[data-design="v2"][data-theme="dark"],\n:root[data-design="v2"] [data-theme="dark"] {\n  --ws-disabled-ink: #9DB2C8;',
    );
  });

  it("DS-09@ds FR 3: the v2 radius scale is 0, 4, 8, control 12, 14, 16, card 20, banner 24 and 999 px", () => {
    expect({ ...v2.radii, ...v2.addedRadii }).toEqual({
      "radius-none": 0,
      "radius-sm": 4,
      "radius-md": 8,
      "radius-control": 12,
      "radius-lg": 14,
      "radius-xl": 16,
      "radius-card": 20,
      "radius-banner": 24,
      "radius-pill": 999,
    });
    expect(buildTokensCss()).toMatch(
      /\[data-design="v2"\] \{[^}]*\n {2}--ws-radius-control: 12px;\n {2}--ws-radius-card: 20px;\n {2}--ws-radius-banner: 24px;\n\}/,
    );
  });

  it("DS-09@ds FR 5: the v2 card and popover shadows are the table values in the light theme; dark and the dialog are v1's", () => {
    expect(v2.shadows["shadow-raised"].light).toBe(
      "0 1px 2px rgba(16, 24, 40, 0.05), 0 6px 20px rgba(16, 24, 40, 0.05)",
    );
    expect(v2.shadows["shadow-popover"].light).toBe(
      "0 4px 8px rgba(20, 24, 30, 0.06), 0 16px 40px rgba(20, 24, 30, 0.10)",
    );
    expect(v2.shadows["shadow-raised"].dark).toBe(shadows["shadow-raised"].dark);
    expect(v2.shadows["shadow-popover"].dark).toBe(shadows["shadow-popover"].dark);
    expect(v2.shadows["shadow-dialog"]).toEqual(shadows["shadow-dialog"]);
  });

  it("DS-06@ds, CMP-01@ds FR 3: danger-hover 9A2F2F / F1A09E and danger-pressed 7F2626 / F2ADAA; design v1 has neither", () => {
    expect(v2.addedColors["danger-hover"]).toEqual({ light: "#9A2F2F", dark: "#F1A09E" });
    expect(v2.addedColors["danger-pressed"]).toEqual({ light: "#7F2626", dark: "#F2ADAA" });
    expect(designTokens("v1").addedColors["danger-hover"]).toBeUndefined();
    expect(designTokens("v1").addedColors["danger-pressed"]).toBeUndefined();
  });

  it("DS-07@ds FR 16: six asset categories, each a colour and a tone, light and dark as in the table", () => {
    expect(
      Object.fromEntries(Object.entries(v2.addedColors).filter(([n]) => n.startsWith("asset-"))),
    ).toEqual({
      "asset-property": { light: "#3F6FD8", dark: "#5385F0" },
      "asset-property-tint": { light: "#EEF1F6", dark: "#1C3E72" },
      "asset-investments": { light: "#13A37F", dark: "#13A37F" },
      "asset-investments-tint": { light: "#E8F5F0", dark: "#124260" },
      "asset-cash": { light: "#7A8699", dark: "#7D899C" },
      "asset-cash-tint": { light: "#F0F2F4", dark: "#233E65" },
      "asset-vehicles": { light: "#C76E18", dark: "#C76E18" },
      "asset-vehicles-tint": { light: "#FBF0E4", dark: "#2F3A4F" },
      "asset-collectibles": { light: "#9446AE", dark: "#B465CF" },
      "asset-collectibles-tint": { light: "#F5EAF8", dark: "#2C386D" },
      "asset-crypto": { light: "#A88507", dark: "#A88507" },
      "asset-crypto-tint": { light: "#FBF5DC", dark: "#2A3E4D" },
    });
    expect(designTokens("v1").addedColors).toEqual({});
  });
});
