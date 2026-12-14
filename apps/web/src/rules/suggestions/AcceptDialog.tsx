import type { MessageKey } from "@willowsum/i18n";

/** The text of each refusal of the acceptance (server «Прийняття», rows 237; `LIMIT_REACHED` — BUD-14 FR 3). */
export const REFUSED: Readonly<Record<string, MessageKey>> = {
  HISTORY_SUGGESTION_CATEGORY_DELETED: "suggestions.accept.categoryDeleted",
  HISTORY_SUGGESTIONS_CHANGED: "suggestions.accept.changed",
  RULE_RUN_RUNNING: "rules.run.running",
  LIMIT_REACHED: "rules.error.limit",
};
