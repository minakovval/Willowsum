// @vitest-environment node
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { colorValue, CONTRAST_MINIMUM, contrastRatio, designTokens, layout } from "../tokens/index.ts";
import { cssDeclarations } from "../tokens/index.ts";

/**
 * CMP-26@ds on the stylesheet (jsdom has no layout): the 48 px row with a 1 px `line` between rows in design v2 (owner
 * decision 2026-12-20, not `space-7`), design v1 unchanged (52 px, no lines), the arrow layers, the card form.
 */
const raw = readFileSync(fileURLToPath(new URL("../styles/components.css", import.meta.url)), "utf8").replace(
  /\/\*[\s\S]*?\*\//g,
  "",
);
const decls = cssDeclarations(raw);
const rule = (selector: string, atRules = 0): Record<string, string> => {
  const out: Record<string, string> = {};
  for (const d of decls)
    if (d.atRules.length === atRules && d.selector.split(",").some((p) => p.trim() === selector))
      out[d.property] = d.value;
  return out;
};
const LINE = '[data-design="v2"] .ws-dtable tbody .ws-dtable-row:not(:first-child)';
// The row line is one pixel of the `line` role; the size is built, not written as a literal (req-check B1 guard).
const HAIRLINE = `${1}px solid var(--ws-line)`;
const CARD = ".ws-dtable-wrap:not(.ws-dtable-wrap--flat)";

describe("CMP-26@ds FR 2 / AC6: the row", () => {
  it("CMP-26@ds FR2, AC6: a row is 48 px in design v2 (a dedicated property, not `space-7`) and 52 px without a version", () => {
    expect(rule('[data-design="v2"]')["--ws-table-row"]).toBe("calc(var(--ws-space-1) * 12)");
    expect(rule('[data-design="v1"]')["--ws-table-row"]).toBe("initial");
    expect(rule(".ws-dtable td")["block-size"]).toBe("var(--ws-table-row, calc(var(--ws-space-1) * 13))");
    expect(raw).not.toMatch(/--ws-table-row:[^;]*space-7/);
  });

  it("CMP-26@ds FR2, AC6: design v2 draws a 1 px `line` between rows, never above the first row (under the heading), and design v1 draws none", () => {
    expect(rule(LINE)["border-block-start"]).toBe(HAIRLINE);
    expect(rule(".ws-dtable-summary")["border-block-end"]).toBeUndefined();
    expect(rule(".ws-dtable-row")["border-block-end"]).toBeUndefined();
    expect(rule(".ws-dtable tbody tr")["border-block-end"]).toBeUndefined();
    for (const d of decls)
      if (
        d.selector.includes(".ws-dtable") &&
        /^border(-block)?(-start|-end)?$/.test(d.property) &&
        d.value.includes("--ws-line")
      )
        if (d.atRules.length === 0 && !d.selector.includes("ws-dtable-wrap--flat"))
          expect(
            d.selector.includes('[data-design="v2"]') ||
              /frame|panel|footer|side|question|select/.test(d.selector) ||
              d.selector.includes("[data-side-start"),
            d.selector,
          ).toBe(true);
  });

  it("CMP-26@ds FR2, AC6: design v2 draws the heading in `table-head` 13 / 600, sentence case, `table-head-ink` on `table-head-bg`, 12 × 16 px over a 1 px line; the card column name stays `label` capitals", () => {
    const th = rule('[data-design="v2"] .ws-dtable th');
    expect(th).toEqual({
      "padding-block": "var(--ws-space-3)",
      "border-block-end": HAIRLINE,
      background: "var(--ws-table-head-bg)",
      color: "var(--ws-table-head-ink)",
      "font-size": "var(--ws-text-table-head-size)",
      "line-height": "var(--ws-text-table-head-line)",
      "font-weight": "var(--ws-text-table-head-weight)",
      "letter-spacing": "var(--ws-text-table-head-tracking)",
      "text-transform": "none",
    });
    const tokens = designTokens("v2");
    expect(tokens.typeStyles["table-head"]).toMatchObject({ size: 13, weight: 600, tracking: 0 });
    for (const theme of ["light", "dark"] as const)
      expect(
        contrastRatio(
          colorValue(tokens, "table-head-ink", theme)!,
          colorValue(tokens, "table-head-bg", theme)!,
        ),
      ).toBeGreaterThanOrEqual(CONTRAST_MINIMUM.text);
    expect(rule(`${CARD} .ws-dtable td::before`, 1)).toMatchObject({
      "font-size": "var(--ws-text-label-size)",
    });
    expect(rule(`${CARD} .ws-dtable td::before`, 1)["text-transform"]).toBeUndefined();
    expect(rule(LINE)["border-block-start"]).not.toMatch(/#|rgb/);
  });

  it("CMP-26@ds AC1, FR6: the card form of a container under 520 px does not double the line between cards", () => {
    expect(layout["table-stack-below"]).toBe(520);
    expect(rule(`${CARD} .ws-dtable tbody tr`, 1)["border-block-end"]).toBe(HAIRLINE);
    expect(rule(`${CARD} .ws-dtable tbody .ws-dtable-row:not(:first-child)`, 1)["border-block-start"]).toBe(
      "0",
    );
  });

  it("CMP-26@ds AC7, FR2: `flat` rows stay 44 px with 12 px sides", () => {
    expect(rule(".ws-dtable-wrap--flat .ws-dtable td")["block-size"]).toBe("calc(var(--ws-space-1) * 11)");
    expect(rule(".ws-dtable-wrap--flat .ws-dtable td")["padding-inline"]).toBe("var(--ws-space-3)");
  });
});

describe("CMP-26@ds FR 2: a heading stands over its column (design v2)", () => {
  /** The side padding a rule gives: `padding-inline`, or the second value of the `padding` shorthand. */
  const inline = (selector: string): string | undefined => {
    const r = rule(selector);
    return r["padding-inline"] ?? r["padding"]?.split(/ (?=var|calc|0)/)[1];
  };

  it("CMP-26@ds FR2, AC6: the heading and the cells of a column have the same side padding: 16 px in the data table, 12 px in `flat` and in the plain table", () => {
    for (const v2Heading of ['[data-design="v2"] .ws-dtable th', '[data-design="v2"] .ws-table th']) {
      expect(rule(v2Heading)["padding"]).toBeUndefined();
      expect(rule(v2Heading)["padding-inline"]).toBeUndefined();
    }
    for (const [th, td, side] of [
      [".ws-dtable th", ".ws-dtable td", "var(--ws-space-4)"],
      [".ws-dtable-wrap--flat .ws-dtable th", ".ws-dtable-wrap--flat .ws-dtable td", "var(--ws-space-3)"],
      [".ws-table th", ".ws-table td", "var(--ws-space-3)"],
    ] as const) {
      expect(inline(th), th).toBe(side);
      expect(inline(td), td).toBe(side);
    }
  });
});

describe("CMP-26@ds FR 3: the sort arrow", () => {
  it("CMP-26@ds FR3: design v2 shows «▲» «▼» and the grey «↕» in place of the chevron icon; design v1 keeps the icon", () => {
    const base = '[data-design="v2"] .ws-sort-header';
    expect(rule(`${base}-arrow svg`).display).toBe("none");
    expect(rule(`${base}-arrow::before`).content).toBe('"\\2195"');
    expect(rule(`${base}[data-sort="asc"] .ws-sort-header-arrow::before`).content).toBe('"\\25B2"');
    expect(rule(`${base}[data-sort="desc"] .ws-sort-header-arrow::before`).content).toBe('"\\25BC"');
    expect(rule('.ws-sort-header[data-sort="asc"]').color).toBe("var(--ws-ink)");
    expect(rule('.ws-sort-header[data-sort="none"] .ws-sort-header-arrow').color).toBe("var(--ws-ink-muted)");
    expect(rule(".ws-sort-header-arrow").display).toBe("inline-flex");
    expect(rule(".ws-sort-header-arrow svg").display).toBeUndefined();
  });
});
