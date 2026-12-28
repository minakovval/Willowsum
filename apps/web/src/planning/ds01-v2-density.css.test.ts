// @vitest-environment node
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * DS-01@poc: density and alignment of the cards in design v2 (owner's notes of 2026-12-28). jsdom has no layout, so the
 * rules are read. Every rule is under `[data-design="v2"]`: v1 is unchanged.
 */
const file = (path: string) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), "utf8");
const V2 = '[data-design="v2"]';

/** The declarations of the first rule whose whole selector list is `selector` (spaces collapsed). */
function rule(path: string, selector: string): string {
  const css = file(path).replace(/\/\*[\s\S]*?\*\//g, "");
  for (const [, selectors, body] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g))
    if (selectors!.replace(/\s+/g, " ").trim() === selector) return body!;
  return "";
}

const SPEND = "./spendable/spendable.css";
const FLOW = "./flow/flow.css";
const APP = "../app.css";
const BUDGET = "./budget/budget.css";

describe("DS-01@poc: the cards of design v2", () => {
  it("DS-01@poc: a payment is «name — amount» with the date and the status in one muted line, one dot between them", () => {
    const areas = rule(BUDGET, `${V2} .bud-recurring-list li`).replace(/\s+/g, " ");
    expect(areas).toContain('"name amount" "meta meta"');
    expect(rule(BUDGET, `${V2} .bud-recurring-meta`)).toContain("color: var(--ws-ink-muted)");
    expect(rule(BUDGET, `${V2} .bud-recurring-meta`)).toContain("flex-wrap: wrap");
    // The status mark brings its own dot: the date adds no «·» before it.
    expect(rule(BUDGET, `${V2} .bud-recurring-date::after`)).toBe("");
  });

  it("DS-01@poc: equal rows are not ruled off; only the row before the total keeps its line", () => {
    const spend = `${V2} :is(.bud-spend-mini > div, .bud-spend-source:has(+ .bud-spend-source))`;
    expect(rule(SPEND, spend)).toContain("border-block-end: 0");
    const rows = `${V2} :is(.flow-legend li, .flow-calc-row:not(:has(+ .flow-calc-total)), .flow-side-list li)`;
    expect(rule(FLOW, rows)).toContain("border-block-end: 0");
  });

  it("DS-01@poc: a line stands before the «Разом» row of the budget categories", () => {
    const ui = "../../../../packages/ui/src/styles/components.css";
    const total = rule(ui, `${V2} .ws-total-row > :is(th, td)`);
    expect(total).toMatch(/border-block-start: \S+ solid var\(--ws-line\)/);
  });

  it("DS-01@poc: the glyph of a card header button ends at the content edge", () => {
    const bud = `${V2} :is(.bud-card-head, .bud-card-head > .ws-popover-host) > .ws-icon-button`;
    expect(rule(APP, bud)).toContain("margin-inline-end: calc(");
    expect(rule(APP, `${V2} .acard-card-head > .ws-icon-button`)).toContain("margin-inline-end: calc(");
  });

  it("DS-01@poc: totals end where the amounts of the rows do, and the mark stands before the share", () => {
    expect(rule(SPEND, `${V2} .bud-spend-total`)).toContain("padding-inline-end: calc(");
    expect(rule(FLOW, `${V2} .flow-band-total`)).toContain("padding-inline-end: calc(");
    expect(rule(BUDGET, `${V2} .bud-income-tail .bud-income-mark`)).toContain("order: -1");
  });

  it("DS-01@poc: the state word and the percent of the limit share one line under the bar", () => {
    const ui = "../../../../packages/ui/src/styles/components.css";
    expect(rule(ui, `${V2} .ws-usage`)).toContain("flex-flow: row wrap");
    expect(rule(ui, `${V2} .ws-usage-track`)).toContain("flex: 0 0 100%");
  });
});
