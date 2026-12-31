import { CATALOGUES, type MessageKey } from "@willowsum/i18n";
import { describe, expect, it } from "vitest";

/** ux-guide 12.4: an empty state says in one sentence what the section is for or how data gets there. */
const SENTENCES: readonly MessageKey[] = [
  "tx.empty.body",
  "tx.empty.draftBody",
  "planning.budget.empty.body",
  "planning.goals.empty.body",
  "planning.plan.empty.body",
  "accounts.empty.body",
  "debts.empty.body",
  "rules.emptyBody",
  "accountMemory.emptyBody",
  "txHistory.emptyBody",
  "shell.empty.body",
];

describe("UX-09@poc empty states", () => {
  it.each(["uk", "en"] as const)("UX-09@poc: one sentence in %s", (locale) => {
    for (const key of SENTENCES) {
      const text = CATALOGUES[locale][key] as string;
      expect(text, key).toBeTruthy();
      expect(text.split(/[.!?](?:\s|$)/).filter(Boolean), key).toHaveLength(1);
      expect(text, key).not.toMatch(/ви можете/i);
    }
  });
});
