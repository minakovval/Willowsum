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
 * CMP-02@ds Field and AmountField, CMP-03@ds Select (CategorySelect, AccountSelect, SearchSelect, the list button),
 * DS-14@ds FR 5 and DS-09@ds FR 4 for the checkbox and the choice card — the «Дія і введення» look of design v2
 * (release ds, row C3b part 1) on the stylesheets: a rule as an element inside `[data-design="v2"]` computes it
 * (jsdom resolves no `var()`), and the same rules as design v1 computes them, which must not change. The real
 * rendering at 1280 px: the gallery screenshot (PR body) and apps/web/e2e/ds06-a11y-v2.spec.ts.
 */
const read = (name: string) =>
  readFileSync(fileURLToPath(new URL(`../styles/${name}`, import.meta.url)), "utf8");
const tokensCss = read("tokens.css");
const componentsCss = read("components.css");
const all = cssDeclarations(componentsCss);
const v1 = cssDeclarations(asDesignV1(componentsCss, tokensCss));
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

/** `var(--ws-x, fallback)` resolved as design v2 computes it. */
function inV2(value: string): string {
  let out = value;
  for (let guard = 0; guard < 50; guard++) {
    const m = /var\((--ws-[a-z0-9-]+)(?:,\s*([^()]*(?:\([^()]*(?:\([^()]*\))?[^()]*\))?[^()]*))?\)/.exec(out);
    if (!m) return out;
    const own = v2Vars.get(m[1]!);
    out = out.replace(m[0], own !== undefined && own !== "initial" ? own : (m[2] ?? "").trim());
  }
  throw new Error(`cannot resolve ${value}`);
}

/** A length in design v2, in px. */
function px(value: string): number {
  const expr = inV2(value).replace(/px/g, "").replace(/calc/g, "");
  if (!/^[\d\s+\-*/().]+$/.test(expr)) throw new Error(`cannot resolve ${value} → ${expr}`);
  return Function(`return (${expr})`)() as number;
}

const tone = (name: string, theme: ThemeName) => colorValue(v2, name, theme)!;
const ratio = (fg: string, bg: string, theme: ThemeName) => contrastRatio(tone(fg, theme), tone(bg, theme));
const radiusControl = v2.addedRadii["radius-control"]!;
const radiusCard = v2.addedRadii["radius-card"]!;
const V2 = '[data-design="v2"]';
/** A `border` shorthand as width in px, style and colour. */
function border(value: string): [number, string, string] {
  const [width, style, colour] = value.split(" ");
  return [px(width!), style!, colour!];
}

describe("CMP-02@ds Field and AmountField (design v2)", () => {
  it("CMP-02@ds AC7, FR 2: the field is visibly 40 px with a 12 px side padding, radius-control, a 1 px border-control border on surface-200 and 14/20 ink text; the hit area stays 44 px", () => {
    const box = rule(".ws-field-box");
    expect(px(box["block-size"]!)).toBe(layout["control-md"]);
    expect(layout["touch-target"]).toBe(44);
    expect(px(box["padding-inline"]!)).toBe(space["space-3"]);
    expect(px(box["border-radius"]!)).toBe(radiusControl);
    expect(border(box["border"]!)).toEqual([1, "solid", "var(--ws-border-control)"]);
    expect(box["background"]).toBe("var(--ws-surface-200)");
    expect(rule(".ws-field-input")).toMatchObject({
      color: "var(--ws-ink)",
      "font-size": "var(--ws-text-body-sm-size)",
      "line-height": "var(--ws-text-body-sm-line)",
    });
    // The 44 px input overflows the 40 px box by 2 px on each side (the strips keep the caret target).
    expect(px(rule(".ws-field-input")["block-size"]!)).toBe(layout["touch-target"]);
  });

  it("CMP-02@ds AC7, FR 2: the search field is 36 px with the same border and radius-control; a field in a table cell is 32 px", () => {
    expect(px(rule('.ws-field-box[data-size="search"]')["block-size"]!)).toBe(
      layout["touch-target"] - space["space-2"],
    );
    expect(px(rule(".ws-field-box")["border-radius"]!)).toBe(radiusControl);
    expect(px(rule('.ws-field-box[data-size="cell"]')["block-size"]!)).toBe(space["space-6"]);
  });

  it("CMP-02@ds AC7, FR 2: the label is the caption style in weight 500, ordinary case, ink; 8 px to the field and from it to the hint; the hint is 13/18 ink-muted", () => {
    const label = rule(".ws-field-label");
    expect(label["font-weight"]).toBe("500");
    expect(label["text-transform"]).toBe("none");
    expect(label["color"]).toBe("var(--ws-ink)");
    expect(label["font-size"]).toBe("var(--ws-text-caption-size)");
    expect(px(label["margin-block-end"]!)).toBe(space["space-2"]);
    expect(px(rule(".ws-field-hint")["margin-block-start"]!)).toBe(space["space-2"]);
    expect(rule(".ws-field-hint")["color"]).toBe("var(--ws-ink-muted)");
    expect(v2.typeStyles["caption"]).toMatchObject({ lineHeight: 18, weight: 400 });
  });

  it("CMP-02@ds AC6, FR 2: the placeholder only changes the colour to ink-muted, never the font, size or weight", () => {
    expect(rule(".ws-field-input::placeholder")).toEqual({ color: "var(--ws-ink-muted)", opacity: "1" });
  });

  it("CMP-02@ds FR 4: hover darkens the border to ink; focus is the 3 px focus ring with a 2 px offset and an ink border; error is a loss border", () => {
    expect(rule(".ws-field-box:hover")["border-color"]).toBe("var(--ws-ink)");
    const focus = rule(".ws-field-box:has(.ws-field-input:focus-visible)");
    expect(focus["border-color"]).toBe("var(--ws-ink)");
    expect(px(focus["outline"]!.split(" ")[0]!)).toBe(layout["focus-ring-width"]);
    expect(px(focus["outline-offset"]!)).toBe(layout["focus-ring-offset"]);
    expect(rule('.ws-field[data-state="error"] .ws-field-box')["border-color"]).toBe("var(--ws-loss)");
    expect(rule(".ws-field-error")).toMatchObject({ color: "var(--ws-loss)", "font-weight": "500" });
  });

  it("CMP-02@ds AC5, FR 4: a disabled field is disabled-bg under disabled-ink with no border and a not-allowed cursor; a read-only one keeps its border on surface-100", () => {
    expect(rule('.ws-field[data-state="disabled"] .ws-field-box')).toMatchObject({
      "border-width": "0",
      background: "var(--ws-disabled-bg)",
      color: "var(--ws-disabled-ink)",
      cursor: "not-allowed",
    });
    expect(rule('.ws-field[data-state="disabled"] .ws-field-input')["color"]).toBe("var(--ws-disabled-ink)");
    expect(rule('.ws-field[data-state="readonly"] .ws-field-box')["background"]).toBe(
      "var(--ws-surface-100)",
    );
    expect(rule('.ws-field[data-state="readonly"] .ws-field-box')["border-width"]).toBeUndefined();
  });

  it("CMP-02@ds AC17, FR 10: in both themes the same roles hold — the value is at least 4.5 : 1 on surface-200, the border-control border at least 3 : 1 on the page and the field, the loss error text 4.5 : 1, a disabled value 4.5 : 1 on disabled-bg", () => {
    for (const theme of THEMES) {
      expect(ratio("ink", "surface-200", theme)).toBeGreaterThanOrEqual(CONTRAST_MINIMUM.text);
      expect(ratio("ink-muted", "surface-200", theme)).toBeGreaterThanOrEqual(CONTRAST_MINIMUM.text);
      for (const ground of ["surface-100", "surface-200"])
        expect(ratio("border-control", ground, theme)).toBeGreaterThanOrEqual(CONTRAST_MINIMUM.ui);
      expect(ratio("loss", "surface-100", theme)).toBeGreaterThanOrEqual(CONTRAST_MINIMUM.text);
      expect(ratio("disabled-ink", "disabled-bg", theme)).toBeGreaterThanOrEqual(CONTRAST_MINIMUM.text);
    }
  });

  it("CMP-02@ds AC15: the currency symbol of an amount field is ink-muted, after the number; a fixed currency has no chevron zone", () => {
    expect(rule(".ws-field-prefix, .ws-field-suffix, .ws-field-counter")["color"]).toBe(
      "var(--ws-ink-muted)",
    );
  });
});

describe("CMP-03@ds Select, SearchSelect and the list button (design v2)", () => {
  it("CMP-03@ds AC5, FR 2: the list is visibly 40 px with radius-control, a 1 px border-control border, 12 px on the left and 40 px on the right, 14/20 ink on surface-200; the label is the field label", () => {
    const control = rule(".ws-select-control");
    expect(px(control["block-size"]!)).toBe(layout["control-md"]);
    expect(px(control["border-radius"]!)).toBe(radiusControl);
    expect(border(control["border"]!)).toEqual([1, "solid", "var(--ws-border-control)"]);
    const [left, right] = control["padding-inline"]!.split(/ (?=calc)/);
    expect(px(left!)).toBe(space["space-3"]);
    expect(px(right!)).toBe(space["space-6"] + space["space-2"]);
    expect(control["background"]).toBe("var(--ws-surface-200)");
    expect(control["color"]).toBe("var(--ws-ink)");
    expect(rule(".ws-select-label")).toMatchObject({
      "font-size": "var(--ws-text-caption-size)",
      "font-weight": "var(--ws-text-label-weight)",
      "text-transform": "none",
      color: "var(--ws-ink)",
    });
    expect(v2.typeStyles["label"]!.weight).toBe(500);
    expect(layout["touch-target"] - space["space-1"]).toBe(layout["control-md"]);
  });

  it("CMP-03@ds FR 2, FR 6: the open panel is radius-md on surface-200 with a 1 px line and shadow-popover; the search field in it is 36 px with the field's border and radius-control", () => {
    const panel = rule(".ws-dropdown-panel");
    expect(panel["border-radius"]).toBe("var(--ws-radius-md)");
    expect(panel["box-shadow"]).toBe("var(--ws-shadow-popover)");
    expect(border(panel["border"]!)).toEqual([1, "solid", "var(--ws-line)"]);
    const search = rule(".ws-select-search");
    expect(px(search["block-size"]!)).toBe(layout["touch-target"] - space["space-2"]);
    expect(px(search["border-radius"]!)).toBe(radiusControl);
    expect(border(search["border"]!)).toEqual([1, "solid", "var(--ws-border-control)"]);
  });

  it("CMP-03@ds FR 7, AC10: the list button is 36 px with radius-control and a 1 px border-control border on surface-200", () => {
    const button = rule(".ws-list-button");
    expect(px(button["block-size"]!)).toBe(layout["touch-target"] - space["space-2"]);
    expect(px(button["border-radius"]!)).toBe(radiusControl);
    expect(border(button["border"]!)).toEqual([1, "solid", "var(--ws-border-control)"]);
    expect(button["background"]).toBe("var(--ws-surface-200)");
    expect(rule(".ws-list-button:hover, .ws-list-button:focus-visible")["border-color"]).toBe(
      "var(--ws-ink)",
    );
  });

  it("CMP-03@ds FR 3, AC13: a disabled list is disabled-bg under disabled-ink with no border and a not-allowed cursor, and design v2 draws its value at full opacity, not the browser's 0.7 (2.96 : 1 on disabled-bg)", () => {
    expect(rule(".ws-select-control:disabled, .ws-select-control:disabled:hover")).toMatchObject({
      "border-width": "0",
      background: "var(--ws-disabled-bg)",
      color: "var(--ws-disabled-ink)",
      cursor: "not-allowed",
    });
    expect(rule(`${V2} .ws-select-control:disabled`)).toEqual({ opacity: "1" });
    expect(rule(".ws-list-button:disabled")).toMatchObject({
      "border-width": "0",
      background: "var(--ws-disabled-bg)",
      color: "var(--ws-disabled-ink)",
      cursor: "not-allowed",
    });
    for (const theme of THEMES)
      expect(ratio("disabled-ink", "disabled-bg", theme)).toBeGreaterThanOrEqual(CONTRAST_MINIMUM.text);
  });

  it("CMP-03@ds FR 3, AC12: hover and focus darken the border to ink, an invalid list has a loss border; in both themes the value is 4.5 : 1 and the border 3 : 1", () => {
    expect(rule(".ws-select-control:hover")["border-color"]).toBe("var(--ws-ink)");
    expect(rule(".ws-select-control:focus-visible")["border-color"]).toBe("var(--ws-ink)");
    expect(rule('.ws-select-control[aria-invalid="true"]')["border-color"]).toBe("var(--ws-loss)");
    for (const theme of THEMES) {
      expect(ratio("ink", "surface-200", theme)).toBeGreaterThanOrEqual(CONTRAST_MINIMUM.text);
      expect(ratio("border-control", "surface-200", theme)).toBeGreaterThanOrEqual(CONTRAST_MINIMUM.ui);
    }
  });

  it("CMP-02@ds FR 4, CMP-03@ds FR 3: the lock before the reason of a disabled field is shown in design v2 only and sits on the first line of the reason", () => {
    expect(rule(".ws-reason-lock")).toEqual({ display: "none" });
    expect(rule(`${V2} .ws-reason-lock`)["display"]).toBe("inline-flex");
    const reason = rule(
      `${V2} .ws-select .ws-disabled-reason,\n${V2} .ws-field[data-state="disabled"] .ws-field-hint`.replace(
        "\n",
        " ",
      ),
    );
    expect(reason).toMatchObject({ display: "flex", "align-items": "flex-start" });
    expect(px(reason["gap"]!)).toBe(space["space-1"]);
  });
});

describe("DS-14@ds FR 5 and DS-09@ds FR 4: Checkbox and ChoiceCard (design v2)", () => {
  it("DS-14@ds AC11: the checkbox square is 20 px in design v2 (the hint and the error follow its width), radius-sm, a 1.5 px border-control border", () => {
    expect(px(v2Vars.get("--ws-checkbox-size")!)).toBe(space["space-4"] + space["space-1"]);
    const control = rule(".ws-checkbox-control");
    expect(px(control["inline-size"]!)).toBe(20);
    expect(px(control["block-size"]!)).toBe(20);
    const box = rule(".ws-checkbox-box");
    expect(box["border-radius"]).toBe("var(--ws-radius-sm)");
    expect(box["border"]).toMatch(/ solid var\(--ws-border-control\)$/);
    expect(v2.radii["radius-sm"]).toBe(space["space-1"]);
    expect(px(rule(".ws-checkbox-hint")["padding-inline-start"]!)).toBe(20 + space["space-3"]);
    expect(px(rule(".ws-checkbox-error")["padding-inline-start"]!)).toBe(20 + space["space-3"]);
    expect(px(rule(".ws-checkbox-row")["min-block-size"]!)).toBe(layout["touch-target"]);
  });

  it("DS-14@ds AC11, FR 5: a disabled checkbox is a disabled-bg square without a border under disabled-ink, a not-allowed cursor; at least 4.5 : 1 in both themes", () => {
    expect(rule('.ws-checkbox[data-disabled="true"] .ws-checkbox-row')).toMatchObject({
      color: "var(--ws-disabled-ink)",
      cursor: "not-allowed",
    });
    expect(
      rule(
        '.ws-checkbox[data-disabled="true"] .ws-checkbox-box, .ws-checkbox[data-disabled="true"] .ws-checkbox-row:hover .ws-checkbox-box',
      ),
    ).toMatchObject({
      "border-width": "0",
      background: "var(--ws-disabled-bg)",
      color: "var(--ws-disabled-ink)",
    });
    for (const theme of THEMES)
      expect(ratio("disabled-ink", "disabled-bg", theme)).toBeGreaterThanOrEqual(CONTRAST_MINIMUM.text);
  });

  it("DS-09@ds FR 4: a choice card is a card, radius-card (20 px); its frame is border-control and a disabled one is disabled-bg", () => {
    const card = rule(".ws-choice-card");
    expect(px(card["border-radius"]!)).toBe(radiusCard);
    expect(border(card["border"]!)).toEqual([1, "solid", "var(--ws-border-control)"]);
    expect(rule('.ws-choice-card:disabled, .ws-choice-card[aria-disabled="true"]')["background"]).toBe(
      "var(--ws-disabled-bg)",
    );
    expect(rule(".ws-choice-card-number")["border-radius"]).toBe("0");
  });

  it("«v1 без змін»: design v1 keeps radius 8 for the field, the list, its search and the list button, 14 for the choice card, the 16 px checkbox, and draws no lock", () => {
    for (const selector of [".ws-field-box", ".ws-select-control", ".ws-select-search", ".ws-list-button"])
      expect(rule(selector, v1)["border-radius"]).toBe("var(--ws-radius-md)");
    expect(rule(".ws-choice-card", v1)["border-radius"]).toBe("var(--ws-radius-lg)");
    expect(rule(".ws-checkbox-control", v1)["inline-size"]).toBe("var(--ws-space-4)");
    expect(rule(".ws-checkbox-hint", v1)["padding-inline-start"]).toBe(
      "calc(var(--ws-space-4) + var(--ws-space-3))",
    );
    expect(rule(".ws-reason-lock", v1)["display"]).toBe("none");
    expect(rule(".ws-select-control:disabled", v1)["opacity"]).toBeUndefined();
    // Every rule new in this row that is not a size variable sits under [data-design="v2"].
    for (const d of all)
      if (/\.ws-(select-control:disabled|reason-lock)$/.test(d.selector) && d.property === "opacity")
        expect(d.selector.startsWith(V2), d.selector).toBe(true);
  });
});
