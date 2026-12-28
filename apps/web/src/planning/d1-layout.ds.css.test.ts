// @vitest-environment node
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * Release ds, row D1: layout defects of the planning screens in design v2 (found on the v2 shots). jsdom has no layout,
 * so the rules are read; the shots show the result. Every rule is under `[data-design="v2"]`: v1 is unchanged.
 */
const file = (path: string) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), "utf8");
const budget = file("./budget/budget.css");
const app = file("../app.css");
const ui = file("../../../../packages/ui/src/styles/components.css");
const V2 = '[data-design="v2"]';

/** The declarations of the first rule whose whole selector list is `selector` (spaces collapsed). */
function rule(css: string, selector: string): string {
  for (const [, selectors, body] of css.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{}]+)\{([^{}]*)\}/g))
    if (selectors!.replace(/\s+/g, " ").trim() === selector) return body!;
  return "";
}

describe("row D1: planning screens in design v2", () => {
  it("a card inside a card region of «Бюджет» adds no padding of its own", () => {
    expect(rule(budget, `${V2} .plan-region.ws-card > .bud-card`)).toContain("padding: 0");
  });

  it("the header and the total of «Ліміт» end where the values do (the slot of ✓ ✕ is beside them)", () => {
    const selector =
      `${V2} .bud-table:has(.bud-limit-cell) :is( thead tr:has(> th:nth-child(5)) > th:nth-child(3), ` +
      'thead tr:not(:has(> th:nth-child(4))) > th:nth-child(2), tfoot td[data-col="limit"] )';
    expect(rule(budget, selector)).toContain(
      "padding-inline-end: calc(var(--ws-space-2) + var(--ws-space-6) * 2 + var(--ws-space-1) * 2)",
    );
  });

  it("the progress bar of a category stands off the name and its badge", () => {
    expect(rule(budget, `${V2} .bud-table .ws-usage`)).toContain("margin-block-start: var(--ws-space-2)");
  });

  it("the check and the dot of the card «Дохід» take one box, so the two rows line up", () => {
    const mark = rule(budget, `${V2} .bud-income-list .bud-income-mark`);
    expect(mark).toContain("inline-size: var(--ws-space-4)");
    expect(mark).toContain("block-size: calc(var(--ws-space-4) + var(--ws-space-1))");
  });

  it("the «…» of a group stands on the line of the group's name", () => {
    expect(rule(budget, `${V2} .bud-group-add .ws-icon-button`)).toContain(
      "inset-block-start: var(--ws-space-1)",
    );
  });

  it("the focus ring of the first and last debt follows the corners of the card", () => {
    for (const [child, corner] of [
      ["first", "border-start-start-radius"],
      ["last", "border-end-start-radius"],
    ]) {
      const li = `${V2} .ws-list-card .ws-datalist__cards > li:${child}-child`;
      expect(rule(ui, `${li} .ws-list-row, ${li} .ws-row-open::after`)).toContain(corner);
    }
  });

  it("the «…» of a group and of a category are one size, and a category's stands on its first line", () => {
    expect(rule(budget, `${V2} .bud-group-add .ws-icon`)).toContain("inline-size: var(--ws-space-4)");
    expect(rule(budget, `${V2} .bud-menu .ws-icon-button`)).toContain(
      "margin-block-start: calc(var(--ws-space-2) * -1)",
    );
  });

  it("the mark «очікується» of an income row is a dot, not an ellipsis that reads as cut-off text", () => {
    const mark = `${V2} .bud-income-list [data-state="expected"] .bud-income-mark`;
    expect(rule(budget, mark)).toContain("font-size: 0");
    expect(rule(budget, `${mark}::before`)).toContain('content: "\\2022"');
  });

  it("the cards of «Борги» stand in one card of the page width", () => {
    const list = rule(ui, `${V2} .ws-list-card .ws-datalist__cards`);
    expect(list).toContain("grid-template-columns: minmax(0, 1fr)");
    expect(list).toContain("solid var(--ws-line)");
    expect(list).toContain("border-radius: var(--ws-radius-card");
    expect(list).toContain("background: var(--ws-surface-200)");
    // DS-01 (density): equal rows of the card are not ruled off.
    expect(rule(ui, `${V2} .ws-list-card .ws-datalist__cards > li + li .ws-list-row`)).toContain(
      "border-block-start: 0",
    );
    expect(rule(ui, `${V2} .ws-list-card .ws-datalist__cards > li + li`)).toBe("");
    expect(rule(ui, `${V2} .ws-list-card .ws-pagination`)).toContain("margin-block-start: var(--ws-space-3)");
    expect(file("../debts/DebtsList.tsx")).toContain('className="debts-list ws-list-card"');
  });

  it("the sentence under the strategies stands off the table card", () => {
    expect(rule(app, `${V2} .debts-saving`)).toContain("margin-block-end: var(--ws-space-4)");
  });

  it("the title of a debts table card and its column headers start at one x, under the card padding", () => {
    expect(rule(app, `${V2} .debts-table`)).toContain("padding-block-start: var(--ws-space-5)");
    expect(rule(app, `${V2} .debts-table > :is(h2, p)`)).toContain("padding-inline: var(--ws-space-5)");
    expect(rule(app, `${V2} .debts-table .ws-table :is(th, td):first-child`)).toContain(
      "padding-inline-start: var(--ws-space-5)",
    );
  });

  it("a subtitle under the page title stands off the pill tabs", () => {
    const shared = `${V2} .ws-page-header:has(.ws-page-header__subtitle):has(+ .ws-page-tabs)`;
    expect(rule(ui, shared)).toContain("margin-block-end: var(--ws-space-2)");
    const settings = `${V2} .bud-head:has(.bud-settings-title > span):has(+ .ws-page-tabs)`;
    expect(rule(budget, settings)).toContain("margin-block-end: var(--ws-space-2)");
  });
});
