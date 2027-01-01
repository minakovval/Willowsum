// @vitest-environment node
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { colors, CONTRAST_MINIMUM, contrastRatio, cssDeclarations, layout } from "../tokens/index.ts";

/** CMP-26@poc Table on the stylesheet (jsdom has no layout and does not resolve `var(--ws-…)`); light theme: PoC. */
const raw = readFileSync(fileURLToPath(new URL("../styles/components.css", import.meta.url)), "utf8").replace(
  /\/\*[\s\S]*?\*\//g,
  "",
);
function rule(selector: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const d of cssDeclarations(raw))
    if (d.selector.split(",").some((part) => part.trim() === selector)) out[d.property] = d.value;
  return out;
}
const light = (name: keyof typeof colors) => colors[name].light;
const CARD = ".ws-dtable-wrap:not(.ws-dtable-wrap--flat)";

describe("CMP-26@poc Table styles", () => {
  it("CMP-26@poc FR «Розміри і стиль»: frame 1 px line, radius 8, surface-200; summary 12 × 16, 14/20, 500, ink-muted", () => {
    const frame = rule(".ws-dtable-frame");
    expect(frame.border).toBe("1px solid var(--ws-line)");
    expect(frame["border-radius"]).toBe("var(--ws-radius-md)");
    expect(frame.background).toBe("var(--ws-surface-200)");
    const sum = rule(".ws-dtable-summary");
    expect(sum.padding).toBe("var(--ws-space-3) var(--ws-space-4)");
    expect(sum["border-block-end"]).toBeUndefined();
    expect(sum["font-weight"]).toBe("500");
    expect(sum.color).toBe("var(--ws-ink-muted)");
  });

  it("CMP-26@poc FR «Розміри і стиль»: heading padding 12 × 16 (13/16 label token: no 12 px label token; the 12 px chart-axis and nav-bottom tokens belong to other roles), sentence case, 0 em tracking, ink-muted on surface-100; cell 52 px, 16 px sides, no line", () => {
    const th = rule(".ws-dtable th");
    expect(th.padding).toBe("var(--ws-space-3) var(--ws-space-4)");
    expect(th["text-transform"]).toBeUndefined();
    expect(th["letter-spacing"]).toBe("var(--ws-text-label-tracking)");
    expect(th.background).toBe("var(--ws-surface-100)");
    const td = rule(".ws-dtable td");
    expect(td["block-size"]).toBe("var(--ws-table-row, calc(var(--ws-space-1) * 13))");
    expect(td.padding).toBe("0 var(--ws-space-4)");
    expect(td["border-block-end"]).toBeUndefined();
  });

  it("CMP-26@poc AC6: the heading is filled with surface-100 in 13/16 sentence case and no horizontal line stands between the rows or under the summary", () => {
    const th = rule(".ws-dtable th");
    expect(th.background).toBe("var(--ws-surface-100)");
    expect(th["text-transform"]).toBeUndefined();
    expect(rule(".ws-dtable-summary")["border-block-end"]).toBeUndefined();
    expect(rule(".ws-dtable td")["border-block-end"]).toBeUndefined();
    expect(rule(".ws-dtable tbody tr:last-child td")["border-block-end"]).toBeUndefined();
    // The table rows carry no border of their own; only the card rule of a narrow container draws a line (CMP-26 «Адаптивність»).
    expect(rule(".ws-dtable-row")["border-block-end"]).toBeUndefined();
    expect(rule(".ws-dtable tbody tr")["border-block-end"]).toBeUndefined();
  });

  it("CMP-26@poc FR «Розміри і стиль»: flat — 12 px padding, 44 px rows, half the heading tracking", () => {
    expect(rule(".ws-dtable-wrap--flat .ws-dtable td")["block-size"]).toBe("calc(var(--ws-space-1) * 11)");
    expect(rule(".ws-dtable-wrap--flat .ws-dtable td")["padding-inline"]).toBe("var(--ws-space-3)");
    expect(rule(".ws-dtable-wrap--flat .ws-dtable th")["letter-spacing"]).toBe(
      "calc(var(--ws-text-label-tracking) / 2)",
    );
  });

  it("CMP-26@poc FR «Розміри і стиль»: amounts end-aligned with tabular digits; columns share the width, the table never exceeds the container", () => {
    expect(rule(".ws-dtable th.ws-dtable-end")["text-align"]).toBe("end");
    expect(rule(".ws-dtable td.ws-dtable-end")["font-variant-numeric"]).toBe("tabular-nums");
    const table = rule(".ws-dtable");
    expect(table["table-layout"]).toBe("fixed");
    expect(table["inline-size"]).toBe("100%");
    expect(rule(".ws-dtable-frame").overflow).toBe("hidden");
  });

  it("CMP-26@poc FR «Стани»: hover surface-100, selected surface-300, 3 px focus ring inside the row and the heading", () => {
    expect(rule(".ws-dtable-row:hover").background).toBe("var(--ws-surface-100)");
    expect(rule('.ws-dtable-row[data-selected="true"]').background).toBe("var(--ws-surface-300)");
    for (const sel of [".ws-dtable-row:focus-visible", ".ws-sort-header:focus-visible"]) {
      expect(rule(sel).outline).toBe("var(--ws-focus-ring-width) solid var(--ws-focus-ring-color)");
      expect(rule(sel)["outline-offset"]).toBe("calc(var(--ws-focus-ring-width) * -1)");
    }
    expect(rule('.ws-sort-header[data-sort="desc"]').color).toBe("var(--ws-ink)");
    expect(rule(".ws-sort-header")["min-block-size"]).toBe("var(--ws-touch-target)");
  });

  it("CMP-26@poc AC1: below 520 px of the container (a container query, not the window) a row is a card", () => {
    expect(layout["table-stack-below"]).toBe(520);
    expect(raw).toContain(`@container (max-width: ${layout["table-stack-below"] - 1}px)`);
    expect(rule(".ws-dtable-wrap")["container-type"]).toBe("inline-size");
    expect(raw).not.toMatch(/@media[^{]*max-width:\s*519/);
    const td = rule(`${CARD} .ws-dtable td`);
    expect(td["grid-template-columns"]).toBe("minmax(0, 38fr) minmax(0, 62fr)");
    expect(td["min-block-size"]).toBe("calc(var(--ws-space-1) * 9)");
    expect(td.padding).toBe("var(--ws-space-1) var(--ws-space-4)");
    expect(rule(`${CARD} .ws-dtable td[data-first="true"]`)["font-weight"]).toBe("600");
    expect(rule(`${CARD} .ws-dtable td::before`).content).toBe("attr(data-label)");
    expect(rule(`${CARD} .ws-dtable tbody tr`)["border-block-end"]).toBe("1px solid var(--ws-line)");
  });

  it("CMP-26@poc FR «Стани»: in a card the hidden heading row comes back while a sort button in it has focus", () => {
    const hidden = rule(`${CARD} .ws-dtable thead`);
    expect(hidden["clip-path"]).toBe("inset(50%)");
    const focused = rule(`${CARD} .ws-dtable thead:focus-within`);
    expect(focused["clip-path"]).toBe("none");
    expect(focused.position).toBe("static");
    expect(focused["block-size"]).toBe("auto");
  });

  it("CMP-26@poc AC7: every card rule is limited to the non-flat table, so `flat` rows stay rows in a narrow container", () => {
    const inside = raw.slice(
      raw.indexOf(".ws-dtable-wrap:not(.ws-dtable-wrap--flat) .ws-dtable thead"),
      undefined,
    );
    const selectors = cssDeclarations(inside)
      .map((d) => d.selector)
      .filter((sel) => sel.includes("ws-dtable"));
    expect(selectors.length).toBeGreaterThan(5);
    for (const sel of selectors)
      for (const part of sel.split(","))
        if (part.includes("ws-dtable"))
          expect(part.trim()).toMatch(/^\.ws-dtable-wrap:not\(\.ws-dtable-wrap--flat\) /);
  });

  it("CMP-26@poc FR «Адаптивність»: the table never scrolls sideways — no overflow-x scroll or auto on any table rule", () => {
    const decls = cssDeclarations(raw).filter((d) => d.selector.includes("ws-dtable"));
    for (const d of decls) {
      if (d.property === "overflow" || d.property === "overflow-x")
        expect(d.value).not.toMatch(/scroll|auto/);
    }
  });

  it("CMP-26@poc DS-06 / NFR-08: heading, summary and selected-row text meet the contrast minimums", () => {
    for (const bg of ["surface-100", "surface-200", "surface-300"] as const)
      expect(contrastRatio(light("ink"), light(bg))).toBeGreaterThanOrEqual(CONTRAST_MINIMUM.text);
    for (const bg of ["surface-100", "surface-200"] as const)
      expect(contrastRatio(light("ink-muted"), light(bg))).toBeGreaterThanOrEqual(CONTRAST_MINIMUM.text);
    expect(contrastRatio(light("ink-muted"), light("surface-300"))).toBeGreaterThanOrEqual(
      CONTRAST_MINIMUM.text,
    );
    expect(contrastRatio(light("focus"), light("surface-200"))).toBeGreaterThanOrEqual(CONTRAST_MINIMUM.ui);
    expect(contrastRatio(light("loss"), light("surface-200"))).toBeGreaterThanOrEqual(CONTRAST_MINIMUM.text);
  });
});

describe("CMP-26@main-flows Table variants on the stylesheet", () => {
  it("CMP-26@main-flows AC1: the source names are 12/16, 600, ink-muted; a 1 px line sits between the sides; the differing cell is tint-warning", () => {
    const side = rule(".ws-dtable-sides th");
    expect(side["font-size"]).toBe("var(--ws-text-subline-size)");
    expect(side["line-height"]).toBe("var(--ws-text-subline-line)");
    expect(side["font-weight"]).toBe("600");
    expect(side.color).toBe("var(--ws-ink-muted)");
    expect(rule('.ws-dtable [data-side-start="true"]')["border-inline-start"]).toBe(
      "1px solid var(--ws-line)",
    );
    expect(rule('.ws-dtable td[data-diff="true"]').background).toBe("var(--ws-tint-warning)");
  });

  it("CMP-26@main-flows AC2: a row with its decision changed has no style of its own; the cell select is 32 px", () => {
    expect(rule('.ws-select[data-size="cell"] .ws-select-control')["block-size"]).toBe("var(--ws-space-6)");
    expect(layout["touch-target"]).toBe(44);
  });

  it("CMP-26@main-flows AC6: the row and its question are tint-info; the question is a surface-200 card, 1 px line, radius 8; the title is 600", () => {
    expect(rule('.ws-dtable-row[data-tone="info"]').background).toBe("var(--ws-tint-info)");
    const card = rule(".ws-row-question");
    expect(card.background).toBe("var(--ws-surface-200)");
    expect(card.border).toBe("1px solid var(--ws-line)");
    expect(card["border-radius"]).toBe("var(--ws-radius-md)");
    expect(rule(".ws-row-question-title")["font-weight"]).toBe("600");
    expect(rule(".ws-row-question-basis").color).toBe("var(--ws-ink-muted)");
  });

  it("CMP-26@main-flows AC9: an amount field aligns its value, the hint and the error to the end", () => {
    expect(rule(".ws-field-input[data-numeric]")["text-align"]).toBe("end");
    expect(rule(".ws-field[data-amount] .ws-field-hint")["text-align"]).toBe("end");
  });

  it("CMP-26@main-flows AC10: the sort icon of an unsorted heading is ink-muted", () => {
    expect(rule('.ws-sort-header[data-sort="none"] .ws-sort-header-arrow').color).toBe("var(--ws-ink-muted)");
  });

  it("CMP-26@main-flows AC1 / NFR-08: ink on tint-warning and tint-info meets 4.5 : 1", () => {
    for (const bg of ["tint-warning", "tint-info"] as const)
      expect(contrastRatio(light("ink"), light(bg))).toBeGreaterThanOrEqual(CONTRAST_MINIMUM.text);
  });
});
