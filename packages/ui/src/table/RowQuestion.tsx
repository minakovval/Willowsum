import { useEffect, useId, useRef, type KeyboardEvent } from "react";
import { useT } from "@willowsum/i18n";
import { Button } from "../button/Button.tsx";
import { IconButton } from "../icons/IconButton.tsx";

export interface RowQuestionProps {
  /** What exactly becomes lasting («Ставити «Дім › Побут» для Rozetka завжди?»); the region's name. */
  title: string;
  /** The ground, `ink-muted`: on how many past records this would have matched. */
  basis: string;
  /** The one action that makes it lasting («Створити правило»). */
  actionLabel: string;
  onAction: () => void;
  /** Close without changes: the «×» button and Esc. */
  onClose: () => void;
}

/**
 * CMP-26@main-flows «Питання під рядком»: the question in the `detail` of a row (with `tone: "info"` on the row). A
 * `region` named by its title; the focus goes to the action when it opens and back to the row when it closes. There
 * is no «Ні» and no «Питати щоразу»: without the action nothing changes. The consumer keeps one question open.
 */
export function RowQuestion({ title, basis, actionLabel, onAction, onClose }: RowQuestionProps) {
  const t = useT();
  const titleId = useId();
  const root = useRef<HTMLElement>(null);
  const actionRef = useRef<HTMLElement | null>(null);
  useEffect(() => {
    actionRef.current?.focus();
  }, []);
  /** The row is the line right before the question's own line. */
  const backToRow = () => {
    const row = root.current?.closest("tr")?.previousElementSibling;
    if (row instanceof HTMLElement) row.focus();
  };
  const close = () => {
    backToRow();
    onClose();
  };
  const keys = (e: KeyboardEvent<HTMLElement>) => {
    if (e.key !== "Escape") return;
    e.stopPropagation();
    close();
  };
  return (
    <section ref={root} className="ws-row-question" aria-labelledby={titleId} onKeyDown={keys}>
      <div className="ws-row-question-text">
        <h3 id={titleId} className="ws-row-question-title">
          {title}
        </h3>
        <p className="ws-row-question-basis">{basis}</p>
      </div>
      <Button
        ref={actionRef}
        label={actionLabel}
        variant="primary"
        size="sm"
        onClick={() => {
          backToRow();
          onAction();
        }}
      />
      <IconButton icon="close" label={t("table.question.close")} onClick={close} />
    </section>
  );
}
