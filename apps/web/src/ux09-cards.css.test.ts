import { readFileSync } from "node:fs";
import { join } from "node:path";

/** UX-09 (ux-guide 9.3, 2.3; DS-08@ds, DS-09@ds FR 2): jsdom has no layout, so the rules are read. */
const read = (file: string) => readFileSync(join(import.meta.dirname, file), "utf8");
const shared = () => read("../../../packages/ui/src/styles/components.css");

/** The declarations of every rule whose selector list is exactly `selector`, joined; "" when there is none. */
function rule(css: string, selector: string): string {
  const flat = css.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\s+/g, " ");
  return [...flat.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .filter(([, head]) => head!.trim() === selector)
    .map(([, , body]) => body!)
    .join(" ");
}

const V2 = '[data-design="v2"]';

describe("DS-09@ds FR 2: 24 px inside a card", () => {
  it.each([
    ["settings/settings.css", ".settings-section"],
    ["space/space.css", ".space-card"],
  ])(
    "DS-09@ds FR 2: %s %s has the space-5 inset on every side, from a space token the U1 check sees",
    (file, selector) => {
      const paddings = [...rule(read(file), selector).matchAll(/(?:^|[ ;])padding\s*:\s*([^;]+);/g)];
      expect(paddings.map((m) => m[1])).toEqual(["var(--ws-space-5)"]);
    },
  );

  it.each([
    ["app.css", ".rec-section-head", "padding: var(--ws-space-5) var(--ws-space-5) var(--ws-space-2)"],
    ["app.css", ".rec-proposal", "padding: var(--ws-space-3) var(--ws-space-5)"],
    ["app.css", ".rec-summary-body", "padding: 0 var(--ws-space-5) var(--ws-space-5)"],
    ["app.css", ".rec-legend", "padding: var(--ws-space-3) var(--ws-space-5) var(--ws-space-5)"],
    ["app.css", ".rec-cal", "padding: 0 var(--ws-space-5) var(--ws-space-3)"],
    ["planning/plan/plan.css", ".plan-card", "padding: var(--ws-space-5) 0 0"],
    ["planning/plan/plan.css", ".plan-card-head, .plan-notice", "padding-inline: var(--ws-space-5)"],
    ["accounts/accounts.css", ".accounts-group-head", "padding: var(--ws-space-3) var(--ws-space-5)"],
    [
      "accounts/accounts.css",
      ".accounts-group.accounts-skeleton",
      "padding: var(--ws-space-3) var(--ws-space-5)",
    ],
  ])("DS-09@ds FR 2: %s %s has space-5 at the card edge", (file, selector, declaration) => {
    expect(rule(read(file), selector)).toContain(declaration);
  });

  it("DS-09@ds FR 2: the rows of a list card (debts) start and end one space-5 from its edges", () => {
    const css = shared();
    expect(rule(css, `${V2} .ws-list-card .ws-list-row`)).toContain(
      "padding-inline-start: var(--ws-space-5)",
    );
    expect(rule(css, `${V2} .ws-list-card .ws-list-row-template__actions`)).toContain(
      "padding-inline-end: var(--ws-space-5)",
    );
  });
});

describe("UX-09: one page rhythm", () => {
  it("UX-09 (9.3): «Транзакції» add no gap of their own under the tabs", () => {
    expect(rule(read("transactions/transactions.css"), ".tx-list")).toContain("margin-block-start: 0");
  });

  it.each([
    ["rules/suggestions/suggestions.css", ".sug-page > .ws-breadcrumbs"],
    ["rules/history/history.css", ".hist-page > .ws-breadcrumbs"],
  ])("UX-09 (9.3): %s keeps the title as close to the breadcrumbs as other pages", (file, selector) => {
    expect(rule(read(file), selector)).toContain("margin-block-end: calc(-1 * var(--ws-space-4))");
  });

  it("UX-09 (9.3): the legend «Умови» stands 6 px above its field", () => {
    expect(rule(read("rules/rules.css"), ".rules-conditions legend, .rules-accounts legend")).toContain(
      "margin-block-end: calc(var(--ws-space-1) + var(--ws-space-1) / 2)",
    );
  });

  it("CMP-12@PoC «тихий» (#960): 10 px at the sides of a segment and a 4 px radius, as on the canvas", () => {
    const quiet = rule(shared(), '.ws-segmented[data-variant="quiet"] .ws-segmented-option');
    expect(quiet).toContain("padding-inline: calc(var(--ws-space-2) + var(--ws-space-1) / 2)");
    expect(quiet).toContain("border-radius: var(--ws-space-1)");
  });
});

describe("DS-08@ds: the title of a card is heading-3 in sentence case", () => {
  const titles: [string, () => string, string][] = [
    ["the shared card", shared, `${V2} .ws-card-title`],
    ["debts", () => read("app.css"), ".debts-card-title"],
    ["«До розбору»", () => read("transactions/transactions.css"), ".review-eyebrow"],
    ["import", () => read("import/import.css"), ".imp-panel-title"],
    ["settings", () => read("settings/settings.css"), ".settings-section-title"],
  ];

  it.each(titles)("DS-08@ds: %s", (_name, css, selector) => {
    const title = rule(css(), selector);
    expect(title).toContain("font-size: var(--ws-text-heading-3-size)");
    expect(title).toContain("font-weight: var(--ws-text-heading-3-weight)");
    if (selector.startsWith(V2)) expect(title).toContain("text-transform: none");
    else expect(title).not.toMatch(/text-transform: uppercase/);
  });

  it.each([
    ["planning/flow/flow.css", ".flow-title"],
    ["planning/trend/trend.css", ".trend-title"],
    ["planning/plan/plan.css", ".plan-card-head h2"],
  ])("DS-08@ds: %s %s sets no capitals of its own", (file, selector) => {
    expect(rule(read(file), selector)).not.toMatch(/text-transform|letter-spacing/);
  });

  it("DS-08@ds: no card title is drawn with a label class", () => {
    const uses = [
      "accounts/Summary.tsx",
      "accounts/AccountGroup.tsx",
      "accounts/AccountCardPage.tsx",
      "planning/goals/GoalLinks.tsx",
      "planning/flow/FlowScreen.tsx",
      "planning/trend/TrendScreen.tsx",
      "planning/plan/BudgetPlanPage.tsx",
    ].flatMap((file) =>
      [...read(file).matchAll(/<h[23]\b[^>]*className=(?:"([^"]*)"|\{`([^`]*)`\})/g)]
        .map((m) => `${file}: ${m[1] ?? m[2]}`)
        .filter((use) => /ws-label|ws-text-label/.test(use)),
    );
    expect(uses).toEqual([]);
    for (const file of ["recurring/Calendar.tsx", "recurring/Summary.tsx", "recurring/RecurringPage.tsx"])
      expect(read(file), file).not.toMatch(/<h2\b[^>]*rec-label/);
  });
});

describe("UX-09: the screen review of #2832", () => {
  it.each([
    ["accounts/accounts.css", ".accounts-grid .accounts-breakdown-title"],
    ["planning/goals/goals.css", ".goal-links h3"],
  ])("DS-08@ds: %s %s, a block inside a card, is one step smaller than the card title", (file, selector) => {
    const title = rule(read(file), selector);
    expect(title).toContain("font-size: var(--ws-text-body-size)");
    expect(title).toContain("line-height: var(--ws-text-body-line)");
    expect(title).not.toMatch(/text-transform/);
  });

  it.each([
    [
      ".settings-section .value-row:first-child, .space-card .value-row:first-child",
      "padding-block-start: 0",
    ],
    [".settings-section .value-row:last-child, .space-card .value-row:last-child", "padding-block-end: 0"],
    [
      ".settings-section .value-row-action, .space-card .value-row-action",
      "margin-block-end: calc(var(--ws-space-3) * -1)",
    ],
  ])("DS-09@ds FR 2: %s adds nothing to the space-5 inset of the card", (selector, declaration) => {
    expect(rule(read("settings/settings.css"), selector)).toContain(declaration);
  });

  it("DS-09@ds FR 2: the empty status line of «Простір» adds no gap under the last row", () => {
    expect(rule(read("space/space.css"), ".space-saved:empty")).toContain("position: absolute");
  });

  it("UX-09 (9.3): the toolbar of «Рахунки» adds no gap of its own above the tables", () => {
    expect(rule(read("accounts/accounts.css"), ".accounts-grid > .accounts-toolbar")).toContain(
      "margin-block-end: 0",
    );
  });

  it.each([
    ["planning/budget/budget.css", ".bud-recurring-summary", "margin: calc(-1 * var(--ws-space-3)) 0 0"],
    [
      "planning/trend/trend.css",
      ".trend-card > .trend-title + .trend-note",
      "margin-block-start: calc(-1 * var(--ws-space-3))",
    ],
  ])(
    "UX-09 (9.3): %s %s keeps the one distance from a title to its subtitle",
    (file, selector, declaration) => {
      expect(rule(read(file), selector)).toContain(declaration);
    },
  );

  it("DS-08@ds: a group name in «План» is shown as the person typed it, in the same weight", () => {
    const group = rule(read("planning/plan/plan.css"), ".plan-group th");
    expect(group).not.toMatch(/text-transform|letter-spacing|font-weight/);
  });
});
