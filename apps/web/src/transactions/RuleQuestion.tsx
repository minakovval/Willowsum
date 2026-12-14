import { useEffect, useState } from "react";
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

/** The question of a transaction, or `null` when it has none (or it could not be read: the question is never required). */
export async function loadRuleQuestion(
  api: ReturnType<typeof useAuthApi>,
  transactionId: string,
): Promise<Question | null> {
  const o = await outcome(
    api.GET("/v1/transaction-review/transactions/{transactionId}/rule-question", {
      params: { path: { transactionId } },
    }),
  );
  return o.ok ? o.data : null;
}

export function RuleQuestion({
  transactionId,
  categories,
  onClose,
}: {
  transactionId: string;
  categories: Categories;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const api = useAuthApi();
  const [question, setQuestion] = useState<Question | null>(null);
  const [state, setState] = useState<"asking" | "busy" | "created" | "exists" | "error">("asking");

  useEffect(() => {
    let live = true;
    void loadRuleQuestion(api, transactionId).then(
      (q) => live && setQuestion(q),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [api, transactionId]);

  if (!question) return null;
  const category = categories.byId.get(question.categoryId)?.name ?? "";
  const names = { merchant: question.merchant, category };
  const create = async () => {
    setState("busy");
    const o = await outcome(
      api.POST("/v1/transaction-review/transactions/{transactionId}/rule-question/create-rule", {
        params: { path: { transactionId } },
        body: {},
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
