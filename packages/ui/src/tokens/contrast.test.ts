// @vitest-environment node
import {
  CHART_CATEGORY_PALETTE,
  CHART_FILL_STEPS,
  colors,
  CONTRAST_MINIMUM,
  CONTRAST_PAIRS,
  THEME_ONLY_PAIRS,
  THEMES,
} from "./color.ts";
import { contrastRatio, relativeLuminance } from "./contrast.ts";
import { designTokens } from "./design.ts";
import { DARK_TONE_SHARE, deriveDark, tone } from "./derive.ts";

describe("lighter greys that a control border must not take (DS-14)", () => {
  it("DS-14@poc FR 2: the lighter greys #C9CDD3 and #9AA3AF have 1.60 and 2.55 : 1 on surface-200, below 3 : 1", () => {
    expect(
      ["#C9CDD3", "#9AA3AF"].map((c) => contrastRatio(c, colors["surface-200"].light).toFixed(2)),
    ).toEqual(["1.60", "2.55"]);
    expect(contrastRatio("#9AA3AF", colors["surface-200"].light)).toBeLessThan(CONTRAST_MINIMUM.ui);
  });
});

describe("the contrast function (NFR-08)", () => {
  it("NFR-08@poc FR 3: the contrast function itself is right — black on white is 21 : 1 and a grey that is too light fails", () => {
    expect(contrastRatio("#000000", "#FFFFFF")).toBeCloseTo(21, 5);
    expect(contrastRatio("#8A8F99", "#FFFFFF")).toBeLessThan(CONTRAST_MINIMUM.text);
  });
});

/** DS-06 item 4: every text pair ≥ 4.5:1, control borders, focus rings and data graphics ≥ 3:1, both themes. */
describe("WCAG AA contrast of token pairs (DS-06 item 4, DS-07, DS-14 item 3)", () => {
  const cases = THEMES.flatMap((theme) =>
    CONTRAST_PAIRS.map((p) => ({ theme, ...p, label: `${theme}: ${p.fg} on ${p.bg} (${p.kind})` })),
  );

  it.each(cases)("$label", ({ theme, fg, bg, kind }) => {
    expect(contrastRatio(colors[fg][theme], colors[bg][theme])).toBeGreaterThanOrEqual(
      CONTRAST_MINIMUM[kind],
    );
  });

  it.each(THEME_ONLY_PAIRS)("$theme only: $fg on $bg", ({ theme, fg, bg, kind }) => {
    expect(contrastRatio(colors[fg][theme], colors[bg][theme])).toBeGreaterThanOrEqual(
      CONTRAST_MINIMUM[kind],
    );
  });

  it("covers every text colour named in DS-06 on each surface it is allowed on", () => {
    const textPairs = CONTRAST_PAIRS.filter((p) => p.kind === "text").map((p) => `${p.fg}/${p.bg}`);
    for (const fg of ["ink", "ink-muted", "link", "gain", "loss"]) {
      expect(textPairs).toContain(`${fg}/surface-100`);
      expect(textPairs).toContain(`${fg}/surface-200`);
    }
    expect(textPairs).toContain("ink/surface-300");
  });
});

describe("DS-06 reference ratios", () => {
  const r = (a: string, b: string) => Math.round(contrastRatio(a, b) * 10) / 10;

  it("matches the documented palette ratios (± 0.1)", () => {
    expect(r(colors.brand.light, colors["surface-100"].light)).toBeCloseTo(14.9, 1);
    expect(r(colors.ink.light, colors["surface-100"].light)).toBeCloseTo(15.4, 1);
    expect(r(colors["brand-2"].light, colors["surface-100"].light)).toBeCloseTo(8.1, 1);
    expect(r(colors.accent.dark, colors["surface-100"].dark)).toBeCloseTo(7.0, 1);
    expect(r(colors["ink-muted"].dark, colors["surface-100"].dark)).toBeCloseTo(7.1, 1);
    expect(r(colors["ink-muted"].dark, colors["surface-300"].dark)).toBeCloseTo(4.9, 1);
    // CMP-01@ds AC11: the dark `tonal` button, brand on brand-tint.
    expect(r(colors.brand.dark, colors["brand-tint"].dark)).toBeCloseTo(8.0, 1);
  });

  it("light ink-muted #566174 gives 6.04:1 on surface-100 and 5.53:1 on surface-300 (DS-06)", () => {
    expect(contrastRatio(colors["ink-muted"].light, colors["surface-100"].light)).toBeCloseTo(6.04, 2);
    expect(contrastRatio(colors["ink-muted"].light, colors["surface-300"].light)).toBeCloseTo(5.53, 2);
  });

  it("amber on paper is below 3:1, so accent is never text or a border on light grounds", () => {
    expect(contrastRatio(colors.accent.light, colors["surface-100"].light)).toBeLessThan(3);
  });
});

describe("chart scheme (DS-07)", () => {
  it("chart fill steps 1–4 stay brand, brand-2, ink-muted, border-control (DS-07@poc FR 4)", () => {
    expect(CHART_FILL_STEPS).toEqual(["brand", "brand-2", "ink-muted", "border-control"]);
  });

  it("the categorical palette keeps its fixed order (DS-07@poc FR 15)", () => {
    expect(CHART_CATEGORY_PALETTE.map((n) => colors[n].light)).toEqual([
      "#5872D2",
      "#0E9161",
      "#9C7305",
      "#097FCD",
      "#C35047",
      "#9B5BB6",
      "#0F899B",
      "#678800",
    ]);
  });
});

describe("contrast maths", () => {
  it("black on white is 21:1 and luminance is bounded", () => {
    expect(contrastRatio("#000000", "#FFFFFF")).toBeCloseTo(21, 5);
    expect(relativeLuminance("#FFFFFF")).toBeCloseTo(1, 5);
    expect(() => relativeLuminance("red")).toThrow();
  });
});

describe("design v2 contrast (release ds, row C1 part 1)", () => {
  const v2 = designTokens("v2");
  const asset = (name: string) => v2.addedColors[name]!;
  const assets = Object.keys(v2.addedColors).filter((n) => n.startsWith("asset-") && !n.endsWith("-tint"));

  it("DS-06@ds AC13: disabled-ink on disabled-bg is at least 4.5 : 1 in both themes — 5.44 and 4.86 : 1", () => {
    const r = (t: "light" | "dark") =>
      contrastRatio(v2.colors["disabled-ink"][t], v2.colors["disabled-bg"][t]);
    expect(r("light")).toBeCloseTo(5.44, 2);
    expect(r("dark")).toBeCloseTo(4.86, 2);
    for (const t of THEMES) expect(r(t)).toBeGreaterThanOrEqual(CONTRAST_MINIMUM.text);
  });

  it("DS-06@ds AC13: every contrast pair of the table holds in v2 in both themes", () => {
    for (const theme of THEMES)
      for (const p of CONTRAST_PAIRS)
        expect(
          contrastRatio(v2.colors[p.fg][theme], v2.colors[p.bg][theme]),
          `${theme}: ${p.fg} on ${p.bg}`,
        ).toBeGreaterThanOrEqual(CONTRAST_MINIMUM[p.kind]);
  });

  it("DS-07@ds FR 16: every asset colour has at least 3 : 1 with surface-200 of the same theme, and in the dark theme with its own tone", () => {
    expect(assets).toHaveLength(6);
    for (const name of assets) {
      for (const theme of THEMES)
        expect(
          contrastRatio(asset(name)[theme], v2.colors["surface-200"][theme]),
          `${theme}: ${name}`,
        ).toBeGreaterThanOrEqual(CONTRAST_MINIMUM.ui);
      expect(contrastRatio(asset(name).dark, asset(`${name}-tint`).dark), name).toBeGreaterThanOrEqual(
        CONTRAST_MINIMUM.ui,
      );
    }
  });

  it("DS-07@ds FR 16 (Q-099): a dark asset colour is the first lightness step that holds 3 : 1; its tone is 16 % of it over the dark surface-200", () => {
    const surface = v2.colors["surface-200"].dark;
    for (const name of assets) {
      const derived = deriveDark(asset(name).light, surface, CONTRAST_MINIMUM.ui);
      expect(derived).toEqual({ colour: asset(name).dark, tone: asset(`${name}-tint`).dark });
      expect(tone(derived.colour, surface, DARK_TONE_SHARE)).toBe(derived.tone);
    }
    // A colour that already holds the contrast keeps its value.
    expect(deriveDark(colors.brand.dark, surface, 1).colour).toBe(colors.brand.dark);
  });
});
