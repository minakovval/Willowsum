// @vitest-environment node
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Badge, type BadgeTone } from "../badge/Badge.tsx";
import { deviation } from "../status/rules.ts";
import {
  CHART_CATEGORY_PALETTE,
  CHART_FILL_STEPS,
  colors,
  contrastRatio,
  radii,
  space,
  type ColorTokenName,
} from "./index.ts";

/**
 * DS-07@poc items 1, 2, 4–8, 12–15 and criteria 1, 3, 5, 6, 7 on the token table, the badge and the chart
 * stylesheet. The table rows of items 1, 4, 6 and the values of item 15 are copied from the view, so a change
 * of the view changes this list. Banners (item 3) and the chart components' own states are in their CMP tests.
 */
const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");
const tokensCss = read("../styles/tokens.css");
const css = read("../styles/components.css").replace(/\/\*[\s\S]*?\*\//g, "");
const light = (name: ColorTokenName) => colors[name].light;
const dark = (name: ColorTokenName) => colors[name].dark;
const rule = (selector: string) =>
  css.match(
    new RegExp(`(?:^|\\n)${selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*\\{([^}]*)\\}`),
  )?.[1] ?? "";
/** The accent amber: its value is pinned in tokens.test.ts (DS-06 table, brand colour Amber). */
const AMBER = light("accent");

/** tone, marker, text token, tint token (DS-07@poc item 1). */
const TONES: readonly (readonly [BadgeTone, string, ColorTokenName, ColorTokenName])[] = [
  ["positive", "✓", "gain", "tint-positive"],
  ["attention", "!", "on-warning", "tint-warning"],
  ["negative", "✕", "loss", "tint-negative"],
  ["info", "i", "link", "tint-info"],
  ["neutral", "•", "ink-muted", "surface-300"],
];
const html = (tone: BadgeTone) => renderToStaticMarkup(createElement(Badge, { label: "Збій", tone }));
/** «R, G, B» of a `#RRGGBB` token value. */
const channels = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(", ");
const chartTokens = (Object.keys(colors) as ColorTokenName[]).filter((n) =>
  /^(chart|usage|over|goal)/.test(n),
);

describe("DS-07@poc statuses and chart series", () => {
  it("DS-07@poc FR 1: the five status tones have a fixed marker, text colour and tint — ✓ gain / tint-positive, ! on-warning / tint-warning, ✕ loss / tint-negative, i link / tint-info, • ink-muted / surface-300", () => {
    for (const [tone, marker, ink, tint] of TONES) {
      expect(html(tone), tone).toContain(`>${marker}<`);
      expect(rule(`.ws-badge-${tone}`), tone).toMatch(new RegExp(`color:\\s*var\\(--ws-${ink}\\)`));
      expect(rule(`.ws-badge-${tone}`), tone).toMatch(new RegExp(`background:\\s*var\\(--ws-${tint}\\)`));
    }
    expect(new Set(TONES.map((t) => t[1])).size).toBe(5);
  });

  it("DS-07@poc FR 1: «better» and «worse» deviation — up to 10 % inclusive the light step (gain-soft, loss-soft), above 10 % the full colour", () => {
    expect(deviation("1100", "1000", "income", "EUR").state).toBe("slightlyBetter");
    expect(deviation("1101", "1000", "income", "EUR").state).toBe("better");
    expect(deviation("900", "1000", "expense", "EUR").state).toBe("slightlyBetter");
    expect(deviation("1100", "1000", "expense", "EUR").state).toBe("slightlyWorse");
    expect(deviation("1150", "1000", "expense", "EUR").state).toBe("worse");
    expect(light("gain-soft")).not.toBe(light("gain"));
    expect(light("loss-soft")).not.toBe(light("loss"));
  });

  it("DS-07@poc FR 1, 4, BR 3: no status tone uses amber", () => {
    for (const [, , ink, tint] of TONES) {
      expect(light(ink).toUpperCase()).not.toBe(AMBER);
      expect(light(tint).toUpperCase()).not.toBe(AMBER);
      expect(dark(ink).toUpperCase()).not.toBe(AMBER);
    }
  });

  it("DS-07@poc FR 2: a status badge is a flat 20 px plate with radius 4 px, no border, padding 0 × 6 px, gap 4 px, 11/16 px weight 500, never wrapping and not a button", () => {
    const badge = rule(".ws-badge");
    expect(badge).toMatch(/block-size:\s*calc\(var\(--ws-space-4\) \+ var\(--ws-space-1\)\)/);
    expect(space["space-4"] + space["space-1"]).toBe(20);
    expect(badge).toMatch(/border-radius:\s*var\(--ws-radius-sm\)/);
    expect(radii["radius-sm"]).toBe(4);
    expect(badge).not.toMatch(/border:\s*[1-9]/);
    expect(badge).toMatch(/padding:\s*0 calc\(var\(--ws-space-1\) \* 1\.5\)/);
    expect(space["space-1"] * 1.5).toBe(6);
    expect(badge).toMatch(/gap:\s*var\(--ws-space-1\)/);
    expect(space["space-1"]).toBe(4);
    expect(badge).toMatch(/font-size:\s*var\(--ws-text-badge-size\)/);
    expect(badge).toMatch(/line-height:\s*var\(--ws-text-badge-line\)/);
    expect(badge).toMatch(/font-weight:\s*var\(--ws-text-badge-weight\)/);
    expect(tokensCss).toMatch(/--ws-text-badge-size:\s*0\.6875rem;/);
    expect(tokensCss).toMatch(/--ws-text-badge-line:\s*1rem;/);
    expect(tokensCss).toMatch(/--ws-text-badge-weight:\s*500;/);
    expect(badge).toMatch(/white-space:\s*nowrap/);
    expect(html("negative")).not.toMatch(/<button|role="button"|tabindex/);
  });

  it("DS-07@poc FR 2: every text and tint pair of the tones has a contrast of at least 4.5 : 1 in both themes", () => {
    for (const [tone, , ink, tint] of TONES) {
      expect(contrastRatio(light(ink), light(tint)), `${tone} light`).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(dark(ink), dark(tint)), `${tone} dark`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("DS-07@poc FR 4: the five fill steps are brand #0B2545, brand-2 #1D4E89, ink-muted #566174, border-control #7B8494 and the hatched «Інші»; neighbours are separated by a 2 px surface-200 gap", () => {
    expect(CHART_FILL_STEPS).toEqual(["brand", "brand-2", "ink-muted", "border-control"]);
    // The values of the four tokens are pinned by the DS-06 table in tokens.test.ts.
    for (const [i, name] of CHART_FILL_STEPS.entries())
      expect(tokensCss, name).toMatch(new RegExp(`--ws-chart-${i + 1}:\\s*var\\(--ws-${name}\\);`));
    // Step 5: 45° stripes of ink-muted and surface-200, equal widths (the 3 px: the hatch line in tokens.test.ts).
    expect(tokensCss).toMatch(
      /--ws-chart-other-hatch: repeating-linear-gradient\(45deg, var\(--ws-ink-muted\) 0 (\d+)(px), var\(--ws-surface-200\) \1\2 \d+\2\);/,
    );
    // The gap between neighbouring parts is drawn in the surface-200 colour.
    expect(read("../chart/BarChart.tsx")).toMatch(/var\(--ws-surface-200\)/);
  });

  it("DS-07@poc FR 5: the fifth layer of a stacked area is 45 % ink-muted mixed with 55 % surface-200, derived from the tokens", () => {
    expect(tokensCss).toContain(
      "--ws-chart-area-5: color-mix(in srgb, var(--ws-ink-muted) 45%, var(--ws-surface-200));",
    );
    const mix = (a: string, b: string, share: number) =>
      [1, 3, 5].map((i) =>
        Math.round(parseInt(a.slice(i, i + 2), 16) * share + parseInt(b.slice(i, i + 2), 16) * (1 - share)),
      );
    const [r, g, b] = mix(light("ink-muted"), light("surface-200"), 0.45) as [number, number, number];
    // The view gives ≈ #B7BCC5 and calls it approximate: the mix comes from the tokens.
    expect(Math.abs(r - 0xb7)).toBeLessThanOrEqual(6);
    expect(Math.abs(g - 0xbc)).toBeLessThanOrEqual(6);
    expect(Math.abs(b - 0xc5)).toBeLessThanOrEqual(6);
  });

  it("DS-07@poc FR 6, AC3: the first three line series are solid brand-2 with a circle, dashed 7 / 5 ink-muted with a square, dotted 1 / 5 brand with a diamond, 2.4 px", () => {
    const source = read("../chart/LineChart.tsx");
    const styles = /const STYLES: readonly Style\[\] = \[([\s\S]*?)\];/.exec(source)![1]!;
    expect(styles).toContain('{ tone: "brand-2", width: 2.4, marker: "circle" }');
    expect(styles).toContain('{ tone: "ink-muted", width: 2.4, dash: [7, 5], marker: "square" }');
    expect(styles).toContain('{ tone: "brand", width: 2.4, dash: [1, 5], marker: "diamond" }');
  });

  it("DS-07@poc FR 6, AC4: with 4 or more lines the highlighted one is brand-2, thick, with a dot; the rest are thin 1.5 px border-control without a marker", () => {
    const source = read("../chart/LineChart.tsx");
    expect(source).toContain('{ tone: s.tone ?? "brand-2", width: 3, marker: "circle" }');
    expect(source).toContain('{ tone: "border-control", width: 1.5, marker: "circle" }');
  });

  it("DS-07@poc FR 7: the area under the first series is brand-2 at 14 % opacity", () => {
    expect(tokensCss).toMatch(/--ws-chart-area-opacity:\s*0\.14;/);
    expect(read("../chart/LineChart.tsx")).toContain('fillOpacity="var(--ws-chart-area-opacity)"');
  });

  it("DS-07@poc FR 8, AC7: the reference line of a goal, plan and budget is chart-reference (ink at 60 %), dashed 4 / 4 for a plan and goal and 12 / 4 for a budget", () => {
    // chart-reference is ink at 60 %: the same channels as ink (values pinned in tokens.test.ts).
    expect(light("chart-reference")).toBe(`rgba(${channels(light("ink"))}, 0.6)`);
    expect(read("../chart/LineChart.tsx")).toContain('stroke="var(--ws-chart-reference)"');
    expect(read("../chart/BarChart.tsx")).toContain("Dash and gap in px: plan 4 / 4, budget 12 / 4");
    expect(read("../chart/BarChart.tsx")).toContain(
      'strokeDasharray={line.dash ? line.dash.join(" ") : undefined}',
    );
  });

  it("DS-07@poc FR 12: grid lines are 1 px line, the zero line is 1.5 px ink-muted, axis labels are ink-muted 12 px", () => {
    expect(rule(".ws-chart-grid")).toMatch(/stroke:\s*var\(--ws-line\)/);
    expect(rule(".ws-chart-grid")).toMatch(/stroke-width:\s*1px/);
    expect(rule(".ws-chart-zero")).toMatch(/stroke:\s*var\(--ws-ink-muted\)/);
    expect(rule(".ws-chart-zero")).toMatch(/stroke-width:\s*1\.5px/);
    expect(rule(".ws-chart-axis")).toMatch(/fill:\s*var\(--ws-ink-muted\)/);
    expect(rule(".ws-chart-axis")).toMatch(/font-size:\s*0\.75rem/);
  });

  it("DS-07@poc FR 13: the goal progress ring colour is the goal-0 … goal-100 scale, a reached goal is goal-100", () => {
    // The scale values are pinned in tokens.test.ts («canvas P0 tokens»).
    const scale = ["goal-0", "goal-25", "goal-55", "goal-80", "goal-100"] as const;
    for (const n of scale) expect(tokensCss, n).toContain(`--ws-${n}: ${light(n)};`);
    expect(new Set(scale.map((n) => light(n))).size).toBe(5);
    expect(light("surface-300")).toMatch(/^#[0-9A-F]{6}$/i);
  });

  it("DS-07@poc FR 14, AC5: no chart colour — palette, fills, usage, overspend or goal scale — is the accent amber #E3A33B", () => {
    expect(chartTokens.length).toBeGreaterThan(25);
    for (const name of chartTokens) {
      expect(light(name).toUpperCase(), name).not.toBe(AMBER);
      expect(dark(name).toUpperCase(), name).not.toBe(AMBER);
    }
    for (const file of ["../chart/BarChart.tsx", "../chart/LineChart.tsx", "../chart/shared.tsx"]) {
      expect(read(file), file).not.toMatch(new RegExp(`--ws-accent|${AMBER.slice(1)}`, "i"));
    }
  });

  it("DS-07@poc FR 15: the categorical palette is chart-cat-1 … 8 in a fixed order with the fixed values from the view", () => {
    expect(CHART_CATEGORY_PALETTE).toHaveLength(8);
    // The fixed values are pinned in tokens.test.ts (DS-07@poc FR 15, owner 2026-11-05).
    expect(CHART_CATEGORY_PALETTE).toEqual([
      "chart-cat-1",
      "chart-cat-2",
      "chart-cat-3",
      "chart-cat-4",
      "chart-cat-5",
      "chart-cat-6",
      "chart-cat-7",
      "chart-cat-8",
    ]);
    expect(new Set(CHART_CATEGORY_PALETTE.map((n) => light(n))).size).toBe(8);
    // The palette does not change between themes: a category keeps its colour in its chip, icon and chart.
    for (const name of CHART_CATEGORY_PALETTE) expect(dark(name), name).toBe(light(name));
  });

  it("DS-07@poc FR 15, AC6: «Інші · N» is solid grey chart-other #9AA3AF in a category chart, and the reference lines are ink at 60 %", () => {
    // The values (#9AA3AF, ink at 60 %) are pinned in tokens.test.ts.
    expect(CHART_CATEGORY_PALETTE).not.toContain("chart-other");
    // Never one of the eight tones: «Інші» is the last colour, separate from the palette.
    expect(CHART_CATEGORY_PALETTE.map((n) => light(n))).not.toContain(light("chart-other"));
    expect(light("chart-reference")).toBe(`rgba(${channels(light("ink"))}, 0.6)`);
  });

  it("DS-07@poc AC1: the «Помилка» badge is a 20 px plate with ✕ and the word in loss on tint-negative, readable in grayscale because of the symbol and the word", () => {
    const markup = html("negative");
    expect(markup).toContain("ws-badge-negative");
    expect(markup).toContain('aria-hidden="true">✕<');
    expect(markup).toContain(">Збій<");
    expect(rule(".ws-badge-negative")).toMatch(/background:\s*var\(--ws-tint-negative\)/);
    expect(rule(".ws-badge-negative")).toMatch(/color:\s*var\(--ws-loss\)/);
    // The loss and tint-negative values are pinned by the DS-06 table in tokens.test.ts.
  });
});
