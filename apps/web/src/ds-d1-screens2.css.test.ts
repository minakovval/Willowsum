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
  it("DS-08@ds: the column headings of «До розбору» are `table-head` in sentence case, not capitals", () => {
    const head = rule(read("transactions/transactions.css"), `${V2} .review-group-columns`);
    expect(head).toMatch(/text-transform:\s*none/);
    expect(head).toMatch(/font-size:\s*var\(--ws-text-table-head-size\)/);
    expect(head).toMatch(/font-weight:\s*var\(--ws-text-table-head-weight\)/);
    expect(head).toMatch(/color:\s*var\(--ws-table-head-ink\)/);
  });

  it("gives the account column room for a usual name, the category column unchanged", () => {
    const css = read("transactions/transactionDetail.css");
    const col = (n: number) => rule(css, `${V2} .tx-split:not([data-panel]) .tx-table col:nth-child(${n})`);
    const widths = [2, 3, 4, 5, 6, 7].map((n) => Number(/inline-size:\s*(\d+)% !important/.exec(col(n))![1]));
    expect(widths).toEqual([25, 17, 20, 14, 10, 14]);
    // Narrower, the schema's widths stay: the amounts would be shortened.
    expect(css.replace(/\s+/g, " ")).toContain(
      `@media (min-width: 75rem) { ${V2} .tx-split:not([data-panel]) .tx-table col:nth-child(2) {`,
    );
  });

  it("keeps the page header and the names clear of the open panel", () => {
    const css = read("transactions/transactionDetail.css");
    expect(rule(css, `${V2} .ws-page-template:has(.tx-split[data-panel]) > .ws-page-header`)).toMatch(
      /padding-inline-end:\s*calc\(28rem - var\(--ws-space-6\) \+ var\(--ws-space-4\)\)/,
    );
    expect(rule(css, `${V2} .tx-split[data-panel]`)).toMatch(/grid-template-columns:/);
    expect(rule(css, `${V2} .tx-split[data-panel] .tx-table col:nth-child(3)`)).toMatch(/inline-size:\s*23%/);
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
    // BUD-12@poc FR 14: the category stands under the merchant's name, so three columns, the last of one width.
    expect(rule(css, ".review-group-columns,\n.review-group-row")).toMatch(
      /grid-template-columns:\s*var\(--ws-touch-target\) minmax\(0, 1fr\) 10rem/,
    );
    expect(rule(css, `${V2} .review-group-name > .ws-muted`)).toMatch(/padding-inline-start:/);
    expect(rule(css, `${V2} .review-group-columns`)).toMatch(/text-transform:\s*none/);
  });

  it("leaves the narrow card layout of the review queue alone", () => {
    const flat = read("transactions/transactions.css").replace(/\s+/g, " ");
    // No design v2 rule sets the columns again, at any width.
    expect(flat).not.toContain(`${V2} :is(.review-group-columns, .review-group-row)`);
  });

  it("uses the whole width of «Бюджетний потік» without a side column", () => {
    const css = read("planning/flow/flow.css");
    expect(rule(css, `${V2} .flow-columns:not(:has(> .flow-side))`)).toMatch(
      /grid-template-columns:\s*minmax\(0, 1fr\)/,
    );
  });

  it("lines up the comparison's pickers", () => {
    const css = read("planning/compare/compare.css");
    // CMP-72: in both designs the label stands left of the list and the row is centred
    expect(rule(css, ".cmp-toolbar")).toMatch(/align-items:\s*center/);
    expect(rule(css, ".cmp-base .ws-select")).toMatch(/flex-direction:\s*row/);
    expect(rule(css, ".cmp-base .ws-select-box")).toMatch(/inline-size:/);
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
    const css = shared("components.css");
    expect(rule(css, `${V2} .ws-pagination__size > .ws-pagination__select`)).toMatch(/appearance:\s*none/);
    expect(rule(css, `${V2} .ws-pagination__size::after`)).toMatch(/content:/);
    expect(rule(read("app.css"), `${V2} .rec-form .auth-field:has(> select)::after`)).toMatch(/content:/);
    // In forced colours the native arrow stays.
    const flat = (text: string) => text.replace(/\s+/g, " ");
    expect(flat(css)).toContain(`@media (forced-colors: none) { ${V2} .ws-pagination__size {`);
    expect(flat(read("app.css"))).toContain(
      `@media (forced-colors: none) { ${V2} .rec-form .auth-field:has(> select) {`,
    );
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
