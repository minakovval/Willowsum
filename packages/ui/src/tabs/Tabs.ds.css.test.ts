// @vitest-environment node
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  asDesignV1,
  colorValue,
  CONTRAST_MINIMUM,
  contrastRatio,
  cssDeclarations,
  designTokens,
  layout,
  space,
  THEMES,
  type ThemeName,
} from "../tokens/index.ts";

/**
 * CMP-11@ds Tabs and its page variant, DS-14@ds FR 5 (disabled), DS-09@ds FR 4 (PillTabs, Segmented, ToggleChip,
 * ViewSwitch) — the «Дія і введення» look of design v2 (release ds, row C3a part 2, issue #2083) on the stylesheets: a
 * rule as an element inside `[data-design="v2"]` computes it (jsdom resolves no `var()`), and the same rules as design
 * v1 computes them, which must not change. The real rendering at 1280 px: the gallery screenshot in the PR body.
 */
const read = (name: string) =>
  readFileSync(fileURLToPath(new URL(`../styles/${name}`, import.meta.url)), "utf8");
const tokensCss = read("tokens.css");
const componentsCss = read("components.css");
const all = cssDeclarations(componentsCss);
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

/** A length in design v2, in px (`var()` resolved, `calc()` evaluated). */
function px(value: string): number {
  let out = value;
  for (let guard = 0; guard < 50 && out.includes("var("); guard++)
    out = out.replace(/var\((--ws-[a-z0-9-]+)(?:,[^()]*)?\)/, (_m, name: string) => {
      const own = v2Vars.get(name);
      if (own === undefined) throw new Error(`unknown ${name}`);
      return own;
    });
  const expr = out.replace(/px/g, "").replace(/^calc/, "");
  if (!/^[\d\s+\-*/().]+$/.test(expr)) throw new Error(`cannot resolve ${value} → ${expr}`);
  return Function(`return (${expr})`)() as number;
}

const tone = (name: string, theme: ThemeName) => colorValue(v2, name, theme)!;
const ratio = (fg: string, bg: string, theme: ThemeName) => contrastRatio(tone(fg, theme), tone(bg, theme));
const V2 = '[data-design="v2"]';
/** The divider under the card tabs (a line width has no token role: read it from the rule). */
const divider = () => px(rule(".ws-tabs")["border-bottom"]!.split(" ")[0]!);
const action = v2.typeStyles["action"]!;

describe("CMP-11@ds card tabs (design v2)", () => {
  it("CMP-11@ds AC2, FR 3: the tab is as wide as its label and count (no side padding), the gap is space-5 + space-1 = the tab-gap token, 15/20 px in weight 500 selected or not", () => {
    expect(layout["tab-gap"]).toBe(space["space-5"] + space["space-1"]);
    expect(px(rule(`${V2} .ws-tabs`)["gap"]!)).toBe(layout["tab-gap"]);
    const tab = rule(`${V2} .ws-tab`);
    expect(px(tab["padding"]!)).toBe(0);
    expect(tab["font-size"]).toBe("var(--ws-text-action-size)");
    expect(tab["line-height"]).toBe("var(--ws-text-action-line)");
    expect(tab["font-weight"]).toBe("var(--ws-text-action-weight)");
    expect(rule(`${V2} .ws-tab[aria-selected="true"]`)["font-weight"]).toBe("var(--ws-text-action-weight)");
    expect(px(v2Vars.get("--ws-text-action-weight")!)).toBe(action.weight);
    expect(tab["border-bottom"]).toBe("0");
  });

  it("CMP-11@ds AC2, FR 4: the selected tab's underline is ink, the tab-indicator token (twice the divider) thick, round-ended and exactly the tab's width", () => {
    expect(layout["tab-indicator"]).toBe(2 * divider());
    const bar = rule(`${V2} .ws-tabs::after`);
    expect(px(bar["block-size"]!)).toBe(layout["tab-indicator"]);
    expect(bar["background"]).toBe("var(--ws-ink)");
    expect(bar["border-radius"]).toBe("var(--ws-radius-pill)");
    // Exactly the selected tab's width and position (Tabs.motion.test.tsx writes them).
    expect(bar["inline-size"]).toBe("var(--ws-tab-w, 0)");
    expect(bar["transform"]).toBe("translateX(var(--ws-tab-x, 0))");
    expect(bar["position"]).toBe("absolute");
    // On the divider: the underline's bottom edge is the row's inner bottom edge, right above the line.
    expect(bar["inset-block-end"]).toBe("0");
    expect(rule(`${V2} .ws-tabs`)["position"]).toBe("relative");
    expect(rule(".ws-tab")["color"]).toBe("var(--ws-ink-muted)");
    expect(rule('.ws-tab[aria-selected="true"]')["color"]).toBe("var(--ws-ink)");
    expect(rule(".ws-tab:hover")["color"]).toBe("var(--ws-ink)");
  });

  it("CMP-11@ds FR 4: focus is the 3 px focus ring outside the tab with a 1 px offset and radius-sm, and it fits in the gap between the tabs", () => {
    const ring = rule(".ws-tab:focus-visible");
    expect(px(ring["outline"]!.split(" ")[0]!)).toBe(layout["focus-ring-width"]);
    expect(ring["border-radius"]).toBe("var(--ws-radius-sm)");
    const offset = px(rule(`${V2} .ws-tab:focus-visible`)["outline-offset"]!);
    expect(offset).toBe(divider());
    expect(2 * (layout["focus-ring-width"] + offset)).toBeLessThan(layout["tab-gap"]);
    // The row clips sideways (overflow-x), so it keeps room for the ring above and below the tabs.
    const row = rule(`${V2} .ws-tabs`);
    expect(px(row["padding"]!)).toBeGreaterThanOrEqual(layout["focus-ring-width"] + offset);
    // Also at the sides: the first and the last tab's ring is not cut by the sideways clip, and the labels stay on the
    // content edge.
    expect(px(row["margin-inline"]!)).toBe(-px(row["padding"]!));
  });

  it("CMP-11@ds AC4, DS-14@ds FR 5: a disabled card tab has disabled-bg 4 px wider than the label on each side with radius-sm, disabled-ink, a not-allowed cursor; at least 4.5 : 1 in both themes", () => {
    const bg = rule(`${V2} .ws-tab[aria-disabled="true"]::before`);
    expect(bg["background"]).toBe("var(--ws-disabled-bg)");
    expect(bg["border-radius"]).toBe("var(--ws-radius-sm)");
    expect(px(bg["inset-inline"]!)).toBe(-space["space-1"]);
    // Label and count are positioned after the ground, so they paint over it without a z-index.
    expect(bg["z-index"]).toBeUndefined();
    expect(rule(`${V2} .ws-tab__label, ${V2} .ws-tab__count`)["position"]).toBe("relative");
    expect(rule('.ws-tab[aria-disabled="true"], .ws-tab[aria-disabled="true"]:hover')).toMatchObject({
      color: "var(--ws-disabled-ink)",
      cursor: "not-allowed",
    });
    for (const theme of THEMES)
      expect(ratio("disabled-ink", "disabled-bg", theme)).toBeGreaterThanOrEqual(CONTRAST_MINIMUM.text);
  });

  it("CMP-11@ds AC3: the count is a 13/20 px pill with 8 px at the sides, surface-300 under ink", () => {
    expect(rule(".ws-tab__count")).toMatchObject({
      "border-radius": "var(--ws-radius-pill)",
      background: "var(--ws-surface-300)",
      color: "var(--ws-ink)",
    });
    expect(px(rule(".ws-tab__count")["padding"]!.split(" ")[1]!)).toBe(space["space-2"]);
  });

  it("CMP-11@ds AC9, FR 7: both themes use the same roles; the text is at least 4.5 : 1 and the ink underline at least 3 : 1 to the page", () => {
    for (const theme of THEMES) {
      for (const fg of ["ink", "ink-muted"])
        expect(ratio(fg, "surface-100", theme)).toBeGreaterThanOrEqual(CONTRAST_MINIMUM.text);
      expect(ratio("ink", "surface-100", theme)).toBeGreaterThanOrEqual(CONTRAST_MINIMUM.ui);
      expect(ratio("ink", "surface-300", theme)).toBeGreaterThanOrEqual(CONTRAST_MINIMUM.text);
    }
  });
});

describe("CMP-11@ds underline tabs: what the browser needs (design v2)", () => {
  it("CMP-11@ds FR6, AC7: the page-tab row clips sideways, so it keeps room for the focus ring and its offset on every side", () => {
    const offset = px(rule(".ws-page-tab:focus-visible")["outline-offset"]!);
    const row = rule(`${V2} .ws-page-tabs`);
    expect(row["padding"]!.trim().split(/\s+(?=var|0)/)).toHaveLength(1);
    expect(px(row["padding"]!)).toBeGreaterThanOrEqual(layout["focus-ring-width"] + offset);
  });

  it("CMP-11@ds FR6, AC7: in forced colours the underline of card tabs and page tabs is a border, which stays, so the selected tab stays marked", () => {
    for (const row of [".ws-tabs", ".ws-page-tabs"]) {
      const forced = Object.fromEntries(
        all
          .filter(
            (d) =>
              d.atRules.join().includes("forced-colors: active") &&
              d.selector.split(", ").includes(`${V2} ${row}::after`),
          )
          .map((d) => [d.property, d.value]),
      );
      expect(forced, row).toEqual({
        "box-sizing": "border-box",
        "border-block-start": "var(--ws-tab-indicator) solid",
      });
    }
  });
});

describe("CMP-11@ds page tabs and the other tab-like controls (design v2)", () => {
  it("CMP-11@ds AC7, FR 6: the page tabs are underline tabs over a 1 px line, tab-gap apart, page-tab 14.5 px, the selected one ink in 600 with the ink bar, the others ink-muted in 400 without a ground", () => {
    const row = rule(`${V2} .ws-page-tabs`);
    expect(row["border-block-end"]).toBe(`${1}px solid var(--ws-line)`);
    expect(px(row["gap"]!)).toBe(layout["tab-gap"]);
    expect(rule(`${V2} .ws-page-tab`)).toMatchObject({
      "border-radius": "0",
      "min-height": "var(--ws-touch-target)",
      "font-size": "var(--ws-text-page-tab-size)",
      "font-weight": "var(--ws-text-page-tab-weight)",
    });
    expect(v2.typeStyles["page-tab"]).toMatchObject({ size: 14.5, weight: 400 });
    expect(rule(".ws-page-tab")["color"]).toBe("var(--ws-ink-muted)");
    expect(rule(`${V2} .ws-page-tab[aria-selected="true"]`)).toEqual({
      background: "transparent",
      color: "var(--ws-ink)",
      "font-weight": "600",
    });
    expect(rule(`${V2} .ws-page-tabs::after`)).toMatchObject({
      background: "var(--ws-ink)",
      "block-size": "var(--ws-tab-indicator)",
      "inline-size": "var(--ws-tab-w, 0)",
    });
    for (const theme of THEMES)
      for (const fg of ["ink", "ink-muted"])
        expect(ratio(fg, "surface-100", theme)).toBeGreaterThanOrEqual(CONTRAST_MINIMUM.text);
  });

  it("CMP-11@ds AC8, DS-14@ds FR 5: a disabled page tab has disabled-bg behind its label, and it and a disabled pill tab have disabled-ink and a not-allowed cursor", () => {
    expect(
      rule(`${V2} .ws-page-tab[aria-disabled="true"], ${V2} .ws-page-tab[aria-disabled="true"]:hover`),
    ).toEqual({ color: "var(--ws-disabled-ink)", cursor: "not-allowed" });
    expect(rule(`${V2} .ws-page-tab[aria-disabled="true"]::before`)["background"]).toBe(
      "var(--ws-disabled-bg)",
    );
    expect(rule(`${V2} .ws-page-tab__label`)["position"]).toBe("relative");
    expect(rule(`${V2} .ws-pill-tab:disabled`)["background"]).toBe("var(--ws-disabled-bg)");
    expect(rule(".ws-pill-tab:disabled")).toMatchObject({
      color: "var(--ws-disabled-ink)",
      cursor: "not-allowed",
    });
    for (const theme of THEMES)
      expect(ratio("disabled-ink", "disabled-bg", theme)).toBeGreaterThanOrEqual(CONTRAST_MINIMUM.text);
  });

  it("DS-14@ds FR 5: a disabled view button (ViewSwitch) has disabled-bg under the icon", () => {
    expect(
      rule(`${V2} .ws-view-button[aria-disabled="true"], ${V2} .ws-view-button[aria-disabled="true"]:hover`)[
        "background"
      ],
    ).toBe("var(--ws-disabled-bg)");
  });

  it("DS-09@ds FR 4: v2 needs no other change — Segmented is radius-md with a segment 2 px smaller (6 px), ToggleChip and PillTabs are radius-pill, ViewSwitch is radius-sm", () => {
    expect(rule(".ws-segmented-options")["border-radius"]).toBe("var(--ws-radius-md)");
    expect(px(rule(".ws-segmented-option")["border-radius"]!)).toBe(
      v2.radii["radius-md"] - space["space-1"] / 2,
    );
    expect(rule(".ws-toggle-chip")["border-radius"]).toBe("var(--ws-radius-pill)");
    expect(rule(".ws-pill-tab")["border-radius"]).toBe("var(--ws-radius-pill)");
    expect(rule(".ws-view-button")["border-radius"]).toBe("var(--ws-radius-sm)");
    expect(rule(".ws-toggle-chip")["border"]).toMatch(/ var\(--ws-border-control\)$/);
  });

  it('«v1 без змін»: design v1 keeps the card tab\'s 8 px gap, 3 px brand underline, weight 600 and no pseudo-elements; every new rule sits under [data-design="v2"]', () => {
    const v1 = cssDeclarations(asDesignV1(componentsCss, tokensCss));
    expect(rule(".ws-tabs", v1)["gap"]).toBe("var(--ws-space-2)");
    expect(rule(".ws-tab", v1)).toMatchObject({ padding: "0 var(--ws-space-3)", "font-weight": "500" });
    expect(rule('.ws-tab[aria-selected="true"]', v1)).toMatchObject({
      "border-bottom-color": "var(--ws-brand)",
      "font-weight": "600",
    });
    const pseudo = [
      ...new Set(
        all.filter((d) => /\.ws-(?:page-)?tabs?(\[[^\]]*\])?::/.test(d.selector)).map((d) => d.selector),
      ),
    ];
    expect(pseudo.length).toBeGreaterThan(0);
    for (const selector of pseudo) expect(selector.startsWith(V2), selector).toBe(true);
    expect(rule(".ws-pill-tab:disabled", v1)["background"]).toBeUndefined();
    expect(rule('.ws-page-tab[aria-disabled="true"]', v1)).toEqual({});
  });
});
