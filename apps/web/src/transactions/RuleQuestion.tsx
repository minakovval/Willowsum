import { useState } from "react";
import { useI18n } from "@willowsum/i18n";
import { Button, IconButton } from "@willowsum/ui";
import { outcome, useAuthApi } from "../auth/api.ts";
import type { Categories } from "./review.ts";

/**
 * BUD-21@main-flows FR 13, FR 14, AC18 (G18; canvas «Невпевнене питання» of RulesStep2): under the row of «До розбору»
 * that the person has just decided — whether to put the proposed category for the merchant always, with the basis «в N з M
 * минулих покупок», «Створити правило» and a close. The server decides whether the transaction has such a question (an
 * unsure rule of its merchant that was not accepted): without one it answers 404 and nothing is shown. Only «До розбору»
 * shows it — never the list «Транзакції». Nothing is counted here: N and M are the server's numbers.
 */
export interface Question {
  readonly transactionId: string;
  readonly merchant: string;
  readonly categoryId: string;
  readonly agreeing: number;
  readonly matched: number;
}

/** The question is never worth holding «Підтвердити»: a read slower than this (ms) is given up as «no question». */
export const RULE_QUESTION_WAIT_MS = 1500;

/**
 * The question of a transaction, or `null` when it has none (or it could not be read in time: the question is never
 * required). `categoryId` — the category the person put in the row (AC18: the question asks about it); null — the
 * merchant's most frequent one.
 */
export async function loadRuleQuestion(
  api: ReturnType<typeof useAuthApi>,
  transactionId: string,
  categoryId: string | null,
): Promise<Question | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), RULE_QUESTION_WAIT_MS);
  });
  const read = outcome(
    api.GET("/v1/transaction-review/transactions/{transactionId}/rule-question", {
      params: { path: { transactionId }, query: categoryId === null ? {} : { categoryId } },
    }),
  ).then((o) => (o.ok ? o.data : null));
  try {
    return await Promise.race([read, late]);
  } finally {
    clearTimeout(timer);
  }
}

export function RuleQuestion({
  transactionId,
  question,
  categories,
  onClose,
}: {
  transactionId: string;
  question: Question;
  categories: Categories;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const api = useAuthApi();
  const [state, setState] = useState<"asking" | "busy" | "created" | "exists" | "error">("asking");

  const category = categories.byId.get(question.categoryId)?.name ?? "";
  const names = { merchant: question.merchant, category };
  const create = async () => {
    setState("busy");
    const o = await outcome(
      api.POST("/v1/transaction-review/transactions/{transactionId}/rule-question/create-rule", {
        params: { path: { transactionId } },
        body: { categoryId: question.categoryId },
      }),
    );
    setState(o.ok ? (o.data.created ? "created" : "exists") : "error");
  };
  const answered = state === "created" || state === "exists";
  return (
    <section className="ws-card review-question" aria-label={t("ruleQuestion.label")}>
      <div className="review-question-body">
        {answered ? (
          <p role="status">
            {t(state === "created" ? "ruleQuestion.created" : "ruleQuestion.exists", names)}
          </p>
        ) : (
          <>
            <p className="review-question-title">{t("ruleQuestion.title", names)}</p>
            <p className="ws-muted">
              {t("ruleQuestion.basis", { agreeing: question.agreeing, matched: question.matched })}
            </p>
          </>
        )}
        {state === "error" ? (
          <p className="review-error" role="alert">
            {t("ruleQuestion.error")}
          </p>
        ) : null}
      </div>
      <div className="review-question-actions">
        {answered ? null : (
          <Button
            label={t("ruleQuestion.create")}
            variant="primary"
            loading={state === "busy"}
            onClick={() => void create()}
          />
        )}
        <IconButton icon="close" label={t("ruleQuestion.close")} onClick={onClose} />
      </div>
    </section>
  );
}
