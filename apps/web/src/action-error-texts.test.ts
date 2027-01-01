import { translate, type MessageKey } from "@willowsum/i18n";
import { pairFailure } from "./transactions/pairs.ts";

/** UX guide 10.5: an error says what was not done, whose fault it is when the server does not know, and what next. */
const uk = (key: MessageKey) => translate("uk", key);

describe("guide 10.5: the texts of failed actions", () => {
  it("the common fallback says the cause is on our side and when to try again", () => {
    expect(uk("auth.error.generic")).toBe(
      "Не вдалося виконати запит: причина на нашому боці. Спробуйте ще раз за кілька хвилин",
    );
  });

  it("rules: the order or the deletion, without claiming a cause (a lost connection shows this text too)", () => {
    expect(uk("rules.error.action")).toBe(
      "Не вдалося змінити порядок чи видалити правило. Оновіть сторінку, перевірте список і спробуйте ще раз.",
    );
  });

  it("the history file has its own text", () => {
    expect(uk("suggestions.history.delete.error")).toBe(
      "Не вдалося видалити файл історії. Оновіть сторінку, перевірте список і спробуйте ще раз.",
    );
  });

  it("pairs: an unknown answer of the server is our fault, a lost connection names no cause", () => {
    const outcomeOf = (status: number) => ({
      ok: false as const,
      kind: "problem" as const,
      problem: { type: "about:blank", title: "x", status, code: "INTERNAL" as const },
    });
    expect(uk(pairFailure(outcomeOf(500)).key)).toBe(
      "Помилка. Не вдалося зберегти ваше рішення щодо цих транзакцій: причина на нашому боці. Оновіть сторінку, перевірте їх і спробуйте ще раз.",
    );
    expect(uk(pairFailure({ ok: false, kind: "network" }).key)).toBe(
      "Помилка. Не вдалося зберегти ваше рішення щодо цих транзакцій. Оновіть сторінку, перевірте їх і спробуйте ще раз.",
    );
  });
});
