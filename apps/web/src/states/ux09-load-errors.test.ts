import { describe, expect, it } from "vitest";
import { CATALOGUES, type MessageKey } from "@willowsum/i18n";
import { loadError } from "./loadError.ts";

const uk = CATALOGUES.uk;
const en = CATALOGUES.en;

/** What the shared error card says when a page or a block did not load (CMP-24, ux-guide 12.4). */
const LOAD_ERRORS: readonly MessageKey[] = [
  "accountMemory.error",
  "accountMerge.error.list",
  "accounts.card.error",
  "accounts.error.body",
  "categories.load.error",
  "clearData.load.error",
  "debts.error.body",
  "debts.result.error",
  "debts.strategy.error",
  "history.error.load",
  "pairs.error.title",
  "planning.budget.error.body",
  "planning.budget.recurring.error.title",
  "planning.budget.wizard.dist.error",
  "planning.compare.error.text",
  "planning.goals.error.body",
  "planning.goals.spend.error.load",
  "planning.plan.error.title",
  "planning.spend.error.title",
  "recurring.error.title",
  "review.error.body",
  "rules.load.error",
  "settings.error.load",
  "space.load.error.body",
  "state.error.page",
  "tx.error.body",
  "txDetail.error.body",
];

describe("UX-09: the errors of a load are alike", () => {
  it("UX-09: the text says what did not load — no second «Помилка», no advice the button already gives", () => {
    for (const key of LOAD_ERRORS) {
      expect(uk[key], key).not.toMatch(/Помилка|спробуйте|повторіть|Реєстрація/i);
      expect(en[key], key).not.toMatch(/\berror\b|try again|sign-up/i);
    }
  });

  it("UX-09: without a connection the card says so and has no code; else what did not load, with the code", () => {
    const t = (key: MessageKey) => uk[key];
    expect(loadError(t, { ok: false, kind: "network" }, "planning.budget.error.body")).toEqual({
      text: uk["state.error.offline"],
      code: undefined,
    });
    const refused = { ok: false, kind: "problem", problem: {}, supportId: "synthetic-1" };
    expect(loadError(t, refused as never, "planning.budget.error.body")).toEqual({
      text: uk["planning.budget.error.body"],
      code: "synthetic-1",
    });
  });
});
