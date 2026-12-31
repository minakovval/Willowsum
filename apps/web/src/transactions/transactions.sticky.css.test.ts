// @vitest-environment node
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * ux-guide 1.4 (#2736, group 12): the CSS that keeps the column headings in view. What it does in a browser is checked
 * by e2e/g12-tables.spec.ts; here — the parts a narrow window or a later edit could silently lose.
 */
const read = (file: string) => readFileSync(fileURLToPath(new URL(file, import.meta.url)), "utf8");

describe("ux-guide 1.4: sticky column headings", () => {
  it("ux-guide 1.4: «Транзакції» — sticky only as a table; the frame clips without becoming a scroll container", () => {
    const css = read("./transactions.css");
    expect(css).toMatch(/\.tx-table \.ws-dtable-frame\s*\{\s*overflow: clip;/);
    expect(css).toMatch(
      /@container \(min-width: [\d.]+(px|rem)\)\s*\{\s*\.tx-table \.ws-dtable-frame:not\(\[data-cards="true"\]\) thead th\s*\{[^}]*position: sticky;/,
    );
  });

  it("ux-guide 1.4: the plan sticks only while its table fits the card; narrower, it scrolls sideways", () => {
    const css = read("../planning/plan/plan.css");
    const wide = css.slice(css.indexOf("@container (min-width: 60rem)"));
    expect(wide).toMatch(/\.plan-scroll\s*\{\s*overflow-x: visible;/);
    expect(wide).toMatch(/\.plan-table thead th\s*\{[^}]*position: sticky;/);
    // The corner stands over the names column, on the headings' layer.
    expect(wide).toMatch(/thead th\.plan-name\s*\{\s*z-index: var\(--ws-layer-sticky\);/);
  });

  it("ux-guide 1.4: the headings of the budget wizard's tables stick too, on an opaque ground", () => {
    const css = read("../planning/budget/budget.css");
    expect(css).toMatch(
      /\.bud-wiz-table thead th\s*\{[^}]*position: sticky;[^}]*background: var\(--ws-surface-100\);/,
    );
  });
});
