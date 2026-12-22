import { readFileSync } from "node:fs";
import { join } from "node:path";

/** Release ds, row D1: design v2 layout defects of the third batch. jsdom has no layout, so the rules are read. */
const read = (file: string) => readFileSync(join(import.meta.dirname, file), "utf8");
const shared = (file: string) => read(`../../../packages/ui/src/styles/${file}`);

/** The declarations of the first rule whose selector is exactly `selector`, at any depth of nesting. */
function rule(css: string, selector: string): string {
  const flat = css.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\s+/g, " ");
  const wanted = selector.replace(/\s+/g, " ");
  for (const [, head, body] of flat.matchAll(/([^{}]+)\{([^{}]*)\}/g))
    if (head!.trim() === wanted) return body!;
  throw new Error(`No rule for ${selector}`);
}

const V2 = '[data-design="v2"]';

describe("design v2 layout, third batch", () => {
  it("gives the account column room for a usual name, the category column unchanged", () => {
    const css = read("transactions/transactionDetail.css");
    const col = (n: number) => rule(css, `${V2} .tx-split:not([data-panel]) .tx-table col:nth-child(${n})`);
    expect(col(3)).toMatch(/inline-size:\s*17% !important/);
    expect(col(4)).toMatch(/inline-size:\s*20% !important/);
  });

  it("keeps the page header and the names clear of the open panel", () => {
    const css = read("transactions/transactionDetail.css");
    expect(rule(css, `${V2} .ws-page-template:has(.tx-split[data-panel]) > .ws-page-header`)).toMatch(
      /padding-inline-end:/,
    );
    expect(rule(css, `${V2} .tx-split[data-panel]`)).toMatch(/grid-template-columns:/);
    expect(rule(css, `${V2} .tx-split[data-panel] .tx-table col:nth-child(3)`)).toMatch(/inline-size:/);
  });

  it("draws no divider after the last fact", () => {
    const css = read("transactions/transactionDetail.css");
    expect(
      rule(
        css,
        `${V2} .txd > .txd-facts:last-child > div:last-child, ${V2} .txd > .txd-statement:last-child > .txd-facts > div:last-child`,
      ),
    ).toMatch(/border-block-end:\s*0/);
  });

  it("stands the review queue's headings and counts over and under their values", () => {
    const css = read("transactions/transactions.css");
    expect(rule(css, `${V2} :is(.review-group-columns, .review-group-row)`)).toMatch(
      /grid-template-columns:\s*var\(--ws-touch-target\) minmax\(0, 1fr\) 11rem 10rem 12rem/,
    );
    expect(rule(css, `${V2} .review-group-name > .ws-muted`)).toMatch(/padding-inline-start:/);
    expect(rule(css, `${V2} .review-group-columns`)).toMatch(/text-transform:\s*uppercase/);
  });

  it("uses the whole width of «Бюджетний потік» without a side column", () => {
    const css = read("planning/flow/flow.css");
    expect(rule(css, `${V2} .flow-columns:not(:has(> .flow-side))`)).toMatch(
      /grid-template-columns:\s*minmax\(0, 1fr\)/,
    );
  });

  it("lines up the comparison's pickers", () => {
    const css = read("planning/compare/compare.css");
    expect(rule(css, `${V2} .cmp-toolbar`)).toMatch(/align-items:\s*flex-end/);
    expect(rule(css, `${V2} .cmp-base`)).toMatch(/inline-size:/);
  });

  it("draws the native controls of a regular payment as those of v2", () => {
    const css = read("app.css");
    expect(rule(css, `${V2} .rec-form input:is([type="radio"], [type="checkbox"])`)).toMatch(
      /accent-color:\s*var\(--ws-brand\)/,
    );
    expect(rule(css, `${V2} .rec-form select.auth-input`)).toMatch(/appearance:\s*none/);
  });

  it("rounds the import wizard's bar as a card", () => {
    const css = shared("components.css");
    expect(rule(css, `${V2} .imp .ws-wizard-bar`)).toMatch(/border-radius:\s*var\(--ws-radius-card/);
  });

  it("centres the cells of the import history", () => {
    const css = read("importHistory/importHistory.css");
    expect(rule(css, `${V2} .imh-table .ws-dtable td`)).toMatch(/vertical-align:\s*middle/);
  });

  it("sets the rules note off the table", () => {
    const css = read("rules/rules.css");
    expect(rule(css, `${V2} .rules-note`)).toMatch(/margin-block-start:\s*var\(--ws-space-3\)/);
  });

  it("draws the page size list's arrow as that of v2", () => {
    expect(rule(shared("components.css"), `${V2} .ws-pagination__select`)).toBeDefined();
    expect(shared("components.css")).toMatch(/\.ws-pagination__size::after/);
  });

  it("starts a form dialog's note beside its icon", () => {
    const css = shared("components.css");
    expect(
      rule(css, `${V2} .ws-dialog-foot:has(> .ws-dialog-actions[data-bar="form"]) > .ws-dialog-note`),
    ).toMatch(/justify-content:\s*flex-start/);
  });

  it("sets a wrapped sortable heading as its column", () => {
    expect(rule(shared("components.css"), `${V2} .ws-dtable th > button`)).toMatch(/text-align:\s*inherit/);
  });
});
