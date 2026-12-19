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
  type ColorTokenName,
} from "./index.ts";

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
    expect(buildTokensCss()).toMatchSnapshot();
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

  it("DS-09@poc FR 8: the navigation rail is 64 px and the sidebar 212 px wide", () => {
    expect(layout["rail-width"]).toBe(64);
    expect(layout["sidebar-width"]).toBe(212);
    const css = buildTokensCss();
    expect(css).toContain("--ws-rail-width: 64px;");
    expect(css).toContain("--ws-sidebar-width: 212px;");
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

  it("CMP-20 toast: closes after 8 s, or 10 s with the «Відмінити» action", () => {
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
    expect(navFormOf(1280)).toBe("sidebar");
    expect(widthClasses.narrow.cardPadding).toBe(16);
    expect(widthClasses.medium.cardPadding).toBe(24);
    expect(widthClasses.narrow.gutter).toBe(16);
    expect(widthClasses.medium.gutter).toBe(24);
  });
});
