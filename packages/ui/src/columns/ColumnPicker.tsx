import { useRef, useState } from "react";
import { useI18n } from "@willowsum/i18n";
import { Checkbox } from "../checkbox/Checkbox.tsx";
import { Icon } from "../icons/Icon.tsx";
import { Popover } from "../popover/Popover.tsx";
import { Tooltip } from "../tooltip/Tooltip.tsx";

export interface ColumnChoice {
  key: string;
  /** The heading text, the same as in the table. */
  label: string;
  /** A column that cannot be hidden («Назва»): its checkbox is disabled with the note «завжди». */
  required?: boolean | undefined;
}

export interface ColumnPickerProps {
  columns: readonly ColumnChoice[];
  /** Keys of the hidden columns. */
  hidden: ReadonlySet<string>;
  /** A box was ticked or cleared: the table shows or hides the column at once (no «Застосувати»). */
  onToggle: (key: string, visible: boolean) => void;
  /** «Скинути до типових»: the consumer restores the default set. */
  onReset: () => void;
  /** Which edge of the button the panel lines up with: `end` in a toolbar (default), `start` for a button at the left. */
  align?: "start" | "end" | undefined;
}

/**
 * CMP-63@accounts: the «Колонки» icon button and its popover — a checkbox per column, required columns disabled with
 * «завжди», a quiet «Скинути до типових». The consumer owns what is hidden (and where it is saved); a change is
 * announced in a polite live region («Колонку «Категорія» приховано»). Shown only while the list is a table.
 */
export function ColumnPicker({ columns, hidden, onToggle, onReset, align = "end" }: ColumnPickerProps) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [announced, setAnnounced] = useState("");
  const host = useRef<HTMLSpanElement>(null);
  const label = t("columns.button");
  return (
    <span className="ws-popover-host ws-column-picker" ref={host}>
      <Tooltip text={label}>
        <button
          type="button"
          className="ws-icon-button"
          aria-label={label}
          aria-haspopup="dialog"
          aria-expanded={open}
          onClick={() => setOpen((o) => !o)}
        >
          <Icon name="columns" size={16} inButton />
        </button>
      </Tooltip>
      <Popover
        open={open}
        onClose={() => setOpen(false)}
        label={t("columns.title")}
        anchor={host}
        align={align}
      >
        <div className="ws-column-picker-panel">
          <h2 className="ws-column-picker-title">{t("columns.title")}</h2>
          <ul className="ws-column-picker-list">
            {columns.map((c) => (
              <li key={c.key}>
                <Checkbox
                  label={c.label}
                  checked={c.required ? true : !hidden.has(c.key)}
                  disabled={c.required}
                  disabledReason={c.required ? t("columns.always") : undefined}
                  onChange={(on) => {
                    if (c.required) return;
                    onToggle(c.key, on);
                    setAnnounced(t(on ? "columns.shown" : "columns.hiddenNow", { name: c.label }));
                  }}
                />
              </li>
            ))}
          </ul>
          <button
            type="button"
            className="ws-column-picker-reset"
            onClick={() => {
              onReset();
              setAnnounced(t("columns.resetDone"));
            }}
          >
            {t("columns.reset")}
          </button>
        </div>
      </Popover>
      <span className="ws-visually-hidden" aria-live="polite" data-testid="columns-announcement">
        {announced}
      </span>
    </span>
  );
}
