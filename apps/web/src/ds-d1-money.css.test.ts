import { readFileSync } from "node:fs";
import { join } from "node:path";

/** Release ds, row D1: design v2 layout of the money and system screens. jsdom has no layout, so the rules are read. */
const read = (file: string) => readFileSync(join(import.meta.dirname, file), "utf8");

/** The declarations of the first rule whose selector is exactly `selector`. */
function rule(css: string, selector: string): string {
  const start = css.indexOf(`\n${selector} {`);
  if (start < 0) throw new Error(`No rule for ${selector}`);
  return css.slice(start, css.indexOf("}", start));
}

const V2 = '[data-design="v2"]';

describe("design v2 layout, money and system screens", () => {
  it("keeps the header action of «Імпорт» on the title row", () => {
    const css = read("importTemplates/importTemplates.css");
    expect(rule(css, `${V2} .imt-head`)).toMatch(/display:\s*grid/);
    expect(rule(css, `${V2} .imt-head`)).toMatch(/align-items:\s*center/);
  });

  it("separates the rules header and toolbar from what follows them", () => {
    const css = read("rules/rules.css");
    expect(rule(css, `${V2} :is(.rules-head, .rules-toolbar, .rules-notices:not(:empty))`)).toMatch(
      /margin-block-end:\s*var\(--ws-space-3\)/,
    );
  });

  it("spaces «Сторінку не знайдено» as the page state of v2", () => {
    // Both pages are one component now, so the gap and the zero margins come from it.
    expect(read("pages/NotFoundPage.tsx")).toContain("<NoAccessState");
    const css = read("../../../packages/ui/src/styles/components.css");
    expect(rule(css, '.ws-state[data-state="no-access"][data-scope="page"]')).toMatch(
      /gap:\s*var\(--ws-space-4\)/,
    );
    expect(rule(css, ".ws-state-title")).toMatch(/margin:\s*0/);
    expect(rule(css, ".ws-state-text")).toMatch(/margin:\s*0/);
  });

  it("puts a fact's label on the line of its value", () => {
    const css = read("transactions/transactionDetail.css");
    expect(rule(css, `${V2} .txd-facts > div`)).toMatch(/align-items:\s*baseline/);
    expect(rule(css, `${V2} .txd-facts .txd-row-action`)).toMatch(/align-self:\s*start/);
    expect(rule(css, `${V2} .txd-facts .ws-tx-category::before`)).toMatch(/align-self:\s*baseline/);
  });
});
