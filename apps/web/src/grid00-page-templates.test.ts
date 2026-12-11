import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { cssDeclarations } from "@willowsum/ui/tokens";

/**
 * GRID-00@PoC FR 12: every page is built from one of the templates on the 12 columns of Expanded. jsdom has no layout,
 * so the shipped stylesheets are read: the span of each region at 1024 px and wider is what the template says.
 */
const css = (file: string) =>
  cssDeclarations(readFileSync(fileURLToPath(new URL(file, import.meta.url)), "utf8"));
const EXPANDED = "min-width: 1024px";

/** The `grid-column` of the rule with exactly this selector, inside the Expanded media query. */
function span(file: string, selector: string): string | undefined {
  return css(file).find(
    (d) =>
      d.property === "grid-column" &&
      d.selector.split(",").some((s) => s.trim() === selector) &&
      d.atRules.some((r) => r.includes(EXPANDED)),
  )?.value;
}

describe("GRID-00@PoC FR 12: page templates", () => {
  it("GRID-00@PoC FR 12: Dashboard — 8 + 4 columns (the money block and the sources block of «Рахунки»)", () => {
    expect(span("./accounts/accounts.css", ".accounts-grid > .accounts-money")).toBe("span 8");
    expect(span("./accounts/accounts.css", ".accounts-grid > .accounts-sources")).toBe("span 4");
  });

  it("GRID-00@PoC FR 12: entity detail — 8 + 4 columns (the balance and the transactions beside the information and the side)", () => {
    expect(span("./accounts/account-card.css", ".acard-grid > .acard-balance")).toBe("span 8");
    expect(span("./accounts/account-card.css", ".acard-grid > .acard-tx")).toBe("span 8");
    expect(span("./accounts/account-card.css", ".acard-grid > .acard-info")).toBe("span 4");
    expect(span("./accounts/account-card.css", ".acard-grid > .acard-side")).toBe("span 4");
  });

  it("GRID-00@PoC FR 12: master-detail — the list 4 + the detail 8 («Цілі»); the queue «До розбору» is not master-detail", () => {
    expect(span("./planning/planning.css", ".plan-grid > .plan-span-4")).toBe("span 4");
    expect(span("./planning/planning.css", ".plan-grid > .plan-span-8")).toBe("span 8");
    // The queue is a table of groups, full width, a group opens under its row (BUD-12@PoC FR 14): no 4 + 8 split.
    expect(span("./transactions/transactions.css", ".review-group-list")).toBeUndefined();
    expect(span("./transactions/transactions.css", ".review-group-panel")).toBeUndefined();
  });

  it("GRID-00@PoC FR 12: table or list — all 12 columns; a full-width region of a page grid spans the whole row", () => {
    expect(span("./planning/planning.css", ".plan-grid > .plan-span-12")).toBe("1 / -1");
    expect(
      css("./accounts/accounts.css").find(
        (d) => d.selector === ".accounts-grid > *" && d.property === "grid-column",
      )?.value,
    ).toBe("1 / -1");
  });

  it("GRID-00@PoC FR 12: form or settings — navigation 3 columns + form 9 columns, the form up to 820 px wide", () => {
    expect(span("./settings/settings.css", ".settings-nav")).toBe("span 3");
    expect(span("./settings/settings.css", ".settings-form")).toBe("span 9");
    const form = css("./settings/settings.css").find(
      (d) => d.selector.split(",").some((s) => s.trim() === ".settings-form") && d.property === "max-width",
    );
    expect(form?.value).toBe("820px");
  });

  it("GRID-00@PoC FR 12: narrow card — 6 columns in the middle, 3 empty on each side", () => {
    expect(span("./app.css", ".auth-column")).toBe("4 / span 6");
  });
});
