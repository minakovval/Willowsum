// @vitest-environment node
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { cssDeclarations } from "../tokens/index.ts";

/**
 * DS-09@ds — shadows of cards in design v2 (release ds): a card on the page is lifted and has a `line` border, a card
 * inside a card, a table panel or a dialog, and a sunken card, have no shadow. jsdom has no cascade for these
 * selectors, so the two v2 rules of components.css are read selector by selector. The popover and toast shadows:
 * banner/StatesWindows.ds.css.test.ts.
 */
const components = cssDeclarations(
  readFileSync(fileURLToPath(new URL("./components.css", import.meta.url)), "utf8"),
);
const V2 = '[data-design="v2"]';
const list = (selector: string) => selector.replace(/\s+/g, " ").split(/,\s*(?![^()]*\))/);
/** The values design v2 rules give `property` for exactly this selector of a selector list. */
const values = (selector: string, property: string) =>
  components
    .filter((d) => d.atRules.length === 0 && d.property === property && list(d.selector).includes(selector))
    .map((d) => d.value);

describe("DS-09@ds: card shadows", () => {
  it("DS-09@ds AC2: a card, a table panel and a KPI tile on the page have shadow-raised", () => {
    for (const card of [".ws-card", ".ws-dtable-panel", ".ws-kpi"])
      expect(values(`${V2} ${card}`, "box-shadow"), card).toEqual(["var(--ws-shadow-raised)"]);
  });

  it("DS-09@ds AC2: a card inside a card, a table panel or a dialog, and a sunken card, have no shadow", () => {
    const nested = `${V2} :is(.ws-card, .ws-dtable-panel, dialog) :is(.ws-card, .ws-kpi, .ws-dtable-panel)`;
    for (const selector of [nested, `${V2} .ws-card[data-tone="sunken"]`])
      expect(values(selector, "box-shadow"), selector).toEqual(["none"]);
  });

  it("DS-09@ds AC2: a raised card keeps the border of colour line", () => {
    for (const selector of [`${V2} .ws-card-raised`, `${V2} .ws-card[data-tone="raised"]`])
      expect(values(selector, "border-color"), selector).toEqual(["var(--ws-line)"]);
    // A plain card takes its `line` border from the base rule, which design v2 keeps.
    const base = components.filter((d) => d.selector === ".ws-card" && d.property === "border");
    expect(base.map((d) => d.value)).toEqual([expect.stringMatching(/ solid var\(--ws-line\)$/)]);
  });
});
