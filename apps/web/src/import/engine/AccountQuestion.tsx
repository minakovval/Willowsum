import { useCallback, useEffect, useRef, useState } from "react";
import { useI18n } from "@willowsum/i18n";
import { Banner, Button, ChoiceCard, ChoiceGroup } from "@willowsum/ui";
import { useAuthApi } from "../../auth/api.ts";
import { bounded, failureOf, type Failure } from "../useReviewStep.ts";
import { AnswerFailed, type Undone } from "./AnswerNotes.tsx";
import { FileRow } from "./FileRow.tsx";
import type { Question } from "./accountQuestions.ts";
import { sendAnswer, type Answers, type Reading } from "./readingApi.ts";
import { isReadAgain } from "../readAgain.ts";

interface Failed {
  readonly key: string;
  /** The file was read again meanwhile (409): the step is read anew. */
  readonly conflict: boolean;
  readonly failure: Failure;
  readonly answers: Answers;
  /** The question as it was asked: «Повторити» sends the answer with the parse it was given for. */
  readonly question: Question;
}

/** ENG-08@engine FR 5, EC 10: the answers of «Рахунки», one request at a time; a failed one keeps everything. */
export function useEngineAnswer(
  batchId: string,
  onRead: () => void,
  onAnswered: (fileId: string, data: Undone, set: Answers) => void,
) {
  const api = useAuthApi();
  const [posting, setPosting] = useState<string | null>(null);
  const [failed, setFailed] = useState<Failed | null>(null);
  const busy = useRef(false);
  const send = useCallback(
    async (q: Question, answers: Answers) => {
      if (busy.current) return;
      busy.current = true;
      setPosting(q.key);
      setFailed(null);
      const o = await bounded(sendAnswer(api, batchId, q.fileId, q.parseId, answers));
      // The step reads itself again and shows the panel: no banner here.
      if (isReadAgain(o)) {
        busy.current = false;
        setPosting(null);
        return;
      }
      const conflict = !o.ok && o.kind === "problem" && o.problem.code === "BATCH_STATE_CONFLICT";
      if (!o.ok) setFailed({ key: q.key, conflict, failure: failureOf(o), answers, question: q });
      if (o.ok) onAnswered(q.fileId, o.data, answers);
      if (o.ok || conflict) onRead();
      busy.current = false;
      setPosting(null);
    },
    [api, batchId, onRead, onAnswered],
  );
  return { posting, failed, send };
}

/** ENG-08@engine FR 4, FR 6: «ваші гроші чи ваш борг» (or one account or several) with its answer. */
export function AccountQuestion({
  batchId,
  question,
  row,
  reading,
  answer,
  level,
}: {
  batchId: string;
  question: Question;
  /** The example row, where the card around does not show one. */
  row: number | null;
  /** The reading of the file: its column names stand over the row. */
  reading: Reading | null;
  answer: ReturnType<typeof useEngineAnswer>;
  /** Of the question's heading: 3 right under the step's title, 4 in a card with a heading of its own. */
  level: 3 | 4;
}) {
  const { t } = useI18n();
  const [changing, setChanging] = useState(false);
  const { posting, failed, send } = answer;
  const mine = failed?.key === question.key ? failed : null;
  const heading = t(question.heading);
  const Heading = level === 3 ? "h3" : "h4";
  const id = `${question.key}-h`;
  const change = useRef<HTMLDivElement>(null);
  const picked = useRef(false);
  // The tapped variant is gone once answered: the focus goes to «Змінити».
  useEffect(() => {
    if (!picked.current || !question.answered || changing) return;
    picked.current = false;
    change.current?.querySelector("button")?.focus();
  });
  return (
    <div className="imp-card-field" role="group" aria-labelledby={id}>
      <Heading id={id}>{heading}</Heading>
      {row !== null ? (
        <FileRow batchId={batchId} fileId={question.fileId} row={row} reading={reading} />
      ) : null}
      {question.answered && !changing ? (
        <div className="imp-card-filled" ref={change}>
          <span>
            {t("importAccounts.engine.answer")} <strong>{t(question.answered)}</strong>
          </span>
          {question.options.length > 0 ? (
            <Button
              variant="quiet"
              label={t("importCard.change")}
              ariaLabel={t("importAccounts.engine.change", { name: heading })}
              onClick={() => setChanging(true)}
            />
          ) : null}
        </div>
      ) : (
        <ChoiceGroup mode="action" label={heading}>
          <div className="imp-card-variants">
            {question.options.map((o) => (
              <ChoiceCard
                key={o.label}
                disabled={posting !== null}
                onChoose={() => {
                  picked.current = true;
                  setChanging(false);
                  void send(question, o.answers);
                }}
              >
                {t(o.label)}
              </ChoiceCard>
            ))}
          </div>
        </ChoiceGroup>
      )}
      <p className="imp-note" role="status" aria-live="polite">
        {posting === question.key ? t("importCard.saving") : ""}
      </p>
      {mine?.conflict ? <Banner tone="warning" title={t("importCard.conflict")} /> : null}
      {mine && !mine.conflict ? (
        <AnswerFailed failure={mine.failure} onRetry={() => void send(mine.question, mine.answers)} />
      ) : null}
    </div>
  );
}
