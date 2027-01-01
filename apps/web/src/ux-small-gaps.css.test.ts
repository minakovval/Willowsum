// @vitest-environment node
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { cssDeclarations } from "@willowsum/ui/tokens";

/** Small differences between the screens and the UX guide (#2736), on the stylesheets. */
const css = (file: string) =>
  cssDeclarations(readFileSync(fileURLToPath(new URL(file, import.meta.url)), "utf8"));

function value(file: string, selector: string, property: string): string | undefined {
  return css(file)
    .filter((d) => d.selector === selector && d.property === property && d.atRules.length === 0)
    .at(-1)?.value;
}

describe("UX guide: small gaps", () => {
  it("GRID-00@poc: the step between cards of «Тренд» and «Грошовий потік» is the grid gutter (#2736)", () => {
    for (const [file, selector] of [
      ["./planning/trend/trend.css", ".trend"],
      ["./planning/flow/flow.css", ".flow-body"],
      ["./planning/flow/flow.css", ".flow-main"],
    ] as const)
      expect(value(file, selector, "gap"), selector).toBe("var(--ws-gutter)");
  });

  it("the table of «Тренд» has no frame inside its card, and its scrolling is left as it is (#2736)", () => {
    const file = "./planning/trend/trend.css";
    expect(value(file, ".trend-card .ws-dtable-frame", "border")).toBe("0");
    expect(value(file, ".trend-card .ws-dtable-frame", "overflow")).toBeUndefined();
  });

  it("GRID-00@poc: the step between cards of «Налаштування» is the 24 px gutter as a space token, as in its layout (#2736)", () => {
    expect(value("./settings/settings.css", ".settings-form", "gap")).toBe("var(--ws-space-5)");
  });

  it("GRID-00@poc: the step between cards of every tab of «Борги» is the 24 px gutter as a space token, which the U1 check can swap (#2736)", () => {
    for (const [file, selector] of [
      [
        "./app.css",
        ".debts-loading, .debts-error, .debts-summary, .debts-remaining, .debts-table, .debts-warning",
      ],
      [
        "./debts/debts.css",
        ".debts-pick, .debts-scenario, .debts-result, .debts-chart, .debts-prompt, .debts-calc-error, .debts-outcome",
      ],
      ["./debts/debts.css", ".debts-payoff"],
    ] as const)
      expect(value(file, selector, "margin-block-end"), selector).toBe("var(--ws-space-5)");
    expect(value("./debts/debts.css", ".debts-plan-grid", "gap")).toBe("var(--ws-space-5)");
  });

  it("the title of the chart «Залишок боргу» stands a grid step above what is under it (#2736)", () => {
    expect(value("./debts/debts.css", ".debts-chart > .debts-chart-head", "margin-block-end")).toBe(
      "var(--ws-space-4)",
    );
  });

  it("the names in the calendar legend of «Регулярні платежі» are not in capitals (#2736)", () => {
    expect(value("./app.css", ".rec-legend-group > .rec-label", "text-transform")).toBe("none");
  });

  it("«Видалити» stands apart from the other icons of a goal's card (#2736)", () => {
    const file = "./planning/goals/goals.css";
    expect(value(file, ".goal-card-head > :last-child", "margin-inline-start")).toBe("var(--ws-space-4)");
  });
});
