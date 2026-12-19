import type { ReactNode } from "react";
import { useT } from "@willowsum/i18n";
import { IconButton } from "../icons/IconButton.tsx";
import { Skeleton } from "../skeleton/Skeleton.tsx";

export interface LabelValueItem {
  id: string;
  /** The name of the value; it does not repeat the value. */
  label: string;
  /** Empty or missing: the «не вказано» text is shown. */
  value?: ReactNode;
  /** The pencil at the end of the row: it changes this value only. */
  edit?: {
    /** The accessible name and tooltip («Змінити назву простору»). */
    label: string;
    onClick: () => void;
    /** Set when the value cannot be changed now: the reason is shown under the value. */
    disabledReason?: string | undefined;
  };
}

/**
 * DS-24@ui-base FR 1 (R1) «назва — значення»: a description list; labels share one column and values start on one
 * line in every row. A long value wraps, a word without spaces breaks. Rows: `div` groups in a `dl`.
 */
export function LabelValueGrid({
  items,
  label,
  loading = false,
}: {
  items: readonly LabelValueItem[];
  /** The accessible name of the list. */
  label: string;
  loading?: boolean;
}) {
  const t = useT();
  if (loading) return <Skeleton variant="text" lines={Math.max(items.length, 1)} />;
  return (
    <div role="group" aria-label={label}>
      <dl className="ws-label-value">
        {items.map((item) => {
          const empty = item.value === undefined || item.value === null || item.value === "";
          const blocked = item.edit?.disabledReason !== undefined;
          return (
            <div key={item.id} className="ws-label-value__row">
              <dt className="ws-label-value__label">{item.label}</dt>
              <dd className="ws-label-value__value">
                <span className="ws-label-value__text" data-empty={empty ? "true" : undefined}>
                  {empty ? t("labelValue.empty") : item.value}
                  {blocked ? (
                    <span className="ws-label-value__reason">{item.edit?.disabledReason}</span>
                  ) : null}
                </span>
                {item.edit ? (
                  <IconButton
                    icon="edit"
                    label={item.edit.label}
                    aria-disabled={blocked ? true : undefined}
                    onClick={blocked ? undefined : item.edit.onClick}
                  />
                ) : null}
              </dd>
            </div>
          );
        })}
      </dl>
    </div>
  );
}
