// @vitest-environment node
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

/**
 * П-2 «Типографіка» (redesign notes 43 and 54, DS-08@PoC business rules): one weight for the rows, bold only for
 * headings, group names and totals, the header row on a background and no lines inside a table. The rendered
 * checks of the amounts (whole units in the budget, kopecks in accounts) are in the screens' own tests.
 */
const css = (path: string) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), "utf8");
const rule = (source: string, selector: string) => {
  const found = new RegExp(
    `(?:^|\\})\\s*${selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*\\{([^}]*)\\}`,
    "m",
  ).exec(source);
  return found?.[1] ?? "";
};
const budget = css("./planning/budget/budget.css");
const accounts = css("./accounts/accounts.css");

describe("DS-08@PoC П-2: the card «Категорії»", () => {
  it("DS-08@PoC business rule 2: the name of a row is regular (400); the group name is the 14 px bold role", () => {
    expect(rule(budget, ".bud-name")).toMatch(/font-weight: 400/);
    expect(rule(budget, ".bud-group th")).toMatch(/font-weight: 600/);
    expect(rule(budget, ".bud-group th")).toMatch(/font-size: var\(--ws-text-body-sm-size\)/);
  });

  it("DS-08@PoC business rule 3: the header row is on a background in the label style (12/16, 500, upper case) and the rows have no lines", () => {
    const head = rule(budget, ".bud-table thead th");
    expect(head).toMatch(/background: var\(--ws-surface-300\)/);
    expect(head).toMatch(/font-weight: var\(--ws-text-label-weight\)/);
    expect(head).toMatch(/text-transform: uppercase/);
    expect(rule(budget, ".bud-table th,\n.bud-table td")).not.toMatch(/border-block-end/);
  });

  it("DS-08@PoC business rule 2: the totals row stays bold", () => {
    expect(rule(budget, ".bud-total th,\n.bud-total td")).toMatch(/font-weight: 600/);
  });
});

describe("DS-08@PoC П-2: the table «Рахунки»", () => {
  it("DS-08@PoC business rule 2: the balance and the name are regular; only the group sum is bold", () => {
    expect(rule(accounts, ".accounts-amount")).toMatch(/font-weight: 400/);
    expect(rule(accounts, ".accounts-name-text")).toMatch(/font-weight: 400/);
    expect(rule(accounts, ".accounts-strong")).toMatch(/font-weight: 600/);
  });

  it("DS-08@PoC business rule 3: the header row is on a background and neither the group head nor the rows have lines", () => {
    expect(rule(accounts, ".accounts-table thead th")).toMatch(/background: var\(--ws-surface-300\)/);
    expect(rule(accounts, ".accounts-group-head")).not.toMatch(/border/);
    expect(rule(accounts, ".accounts-table th,\n.accounts-table td")).toMatch(/border-block-end: 0/);
  });
});
