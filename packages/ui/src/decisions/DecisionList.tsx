import { useId } from "react";
import { formatNumber, useI18n } from "@willowsum/i18n";
import { Button } from "../button/Button.tsx";
import { Skeleton } from "../skeleton/Skeleton.tsx";
import { StepMarker, type StepMarkerState } from "../stepper/StepMarker.tsx";

export interface DecisionItem {
  id: string;
  title: string;
  /** The explanation under the title. */
  description?: string | undefined;
  /** The amount of the subject, already formatted by the caller (tabular digits). */
  count: string;
  /** `done` — decided; `current` — the one in work; `pending` — not decided; `error` — has something new. */
  state: StepMarkerState;
  /** The one quiet action of the row («Змінити» on a done row). */
  actionLabel: string;
  /** Still being worked on by the system: not one to decide, so the heading's counter leaves it out. */
  waiting?: boolean | undefined;
}

export interface DecisionListProps {
  items: readonly DecisionItem[];
  /** The row's action; the argument is the item's id. */
  onAction?: ((id: string) => void) | undefined;
  /** Rows are loading: a skeleton in the shape of the rows. */
  loading?: boolean | undefined;
}

const STATE_KEY = {
  done: "decisions.state.done",
  current: "decisions.state.current",
  pending: "decisions.state.pending",
  error: "decisions.state.new",
} as const;

/**
 * DS-14@main-flows FR 2 «Список рішень»: a heading with the counter («Лишилось вирішити · 4 з 5»; «Усе вирішено» once
 * nothing is left), then rows — the status
 * marker, the title with its explanation, the count on the right and one quiet action. The current row is on
 * `tint-info`; done rows stay on top with «Змінити». The state is also in the row's hidden text, so colour is not the
 * only sign. The flags a person sets are plain checkboxes (CMP-04), never this marker.
 */
export function DecisionList({ items, onAction, loading = false }: DecisionListProps) {
  const { t, locale } = useI18n();
  const headingId = useId();
  const ordered = [...items.filter((i) => i.state === "done"), ...items.filter((i) => i.state !== "done")];
  const mine = items.filter((i) => !i.waiting);
  const numbered = ordered.filter((i) => !i.waiting);
  const left = mine.filter((i) => i.state !== "done").length;
  return (
    <section className="ws-decision-list" aria-labelledby={headingId} aria-busy={loading || undefined}>
      <h3 id={headingId} className="ws-decision-heading">
        {loading || items.length === 0 || (left === 0 && mine.length < items.length)
          ? t("decisions.heading")
          : left === 0
            ? t("decisions.allDone")
            : t("decisions.title", {
                left: formatNumber(locale, String(left)),
                total: formatNumber(locale, String(mine.length)),
              })}
      </h3>
      {loading ? (
        <Skeleton variant="row" lines={3} />
      ) : ordered.length === 0 ? (
        <p className="ws-decision-empty">{t("decisions.empty")}</p>
      ) : (
        <ul className="ws-decision-rows">
          {ordered.map((item) => (
            <li
              key={item.id}
              className="ws-decision-row"
              data-state={item.state}
              aria-current={item.state === "current" ? "true" : undefined}
            >
              <StepMarker
                state={item.state}
                number={item.waiting ? undefined : String(numbered.indexOf(item) + 1)}
                size="dialog"
              />
              <span className="ws-decision-body">
                <span className="ws-decision-title">{item.title}</span>
                {item.description ? (
                  <span className="ws-decision-description">{item.description}</span>
                ) : null}
                <span className="ws-visually-hidden">
                  {t(item.waiting ? "decisions.state.waiting" : STATE_KEY[item.state])}
                </span>
              </span>
              <span className="ws-decision-count">{item.count}</span>
              <Button
                label={item.actionLabel}
                ariaLabel={`${item.actionLabel}: ${item.title}`}
                variant="quiet"
                size="sm"
                onClick={() => onAction?.(item.id)}
              />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
