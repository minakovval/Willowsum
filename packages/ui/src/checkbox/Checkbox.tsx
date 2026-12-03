import { useEffect, useId, useRef } from "react";
import { useI18n } from "@willowsum/i18n";
import { Icon } from "../icons/Icon.tsx";
import { TruncatedText } from "../tooltip/Tooltip.tsx";

export interface CheckboxProps {
  /** Short label; one line, cut off with an ellipsis (full text in a tooltip) when it does not fit. */
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  /** «Частково»: some child items are checked (aria-checked="mixed"). */
  indeterminate?: boolean | undefined;
  disabled?: boolean | undefined;
  /** Optional hint under the label, indented to the label. */
  hint?: string | undefined;
  /** Why the checkbox is disabled; shown beside it while `disabled`. */
  disabledReason?: string | undefined;
  /** Error text (a required consent not checked); shown under the row after the word «Помилка». */
  error?: string | undefined;
  name?: string | undefined;
  id?: string | undefined;
}

/**
 * CMP-04@PoC: a native `input type="checkbox"` tied to its label. The row (at least 44 px) is the click area;
 * the 16 px square is drawn beside the hidden input, so the state is a symbol (tick, dash), not only a colour.
 */
export function Checkbox({
  label,
  checked,
  onChange,
  indeterminate = false,
  disabled = false,
  hint,
  disabledReason,
  error,
  name,
  id,
}: CheckboxProps) {
  const { t } = useI18n();
  const auto = useId();
  const inputId = id ?? `${auto}-input`;
  const hintId = `${auto}-hint`;
  const reasonId = `${auto}-reason`;
  const errorId = `${auto}-error`;
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (input.current) input.current.indeterminate = indeterminate;
  }, [indeterminate]);

  const reason = disabled ? disabledReason : undefined;
  const invalid = Boolean(error) && !disabled;
  const described =
    [hint ? hintId : "", reason ? reasonId : "", invalid ? errorId : ""].filter(Boolean).join(" ") ||
    undefined;
  const state = indeterminate ? "mixed" : checked ? "checked" : "unchecked";

  return (
    <div
      className="ws-checkbox"
      data-state={state}
      data-disabled={disabled ? "true" : undefined}
      // The label, hint and reason sit outside the input's `:disabled`: the marker makes them inactive for assistive
      // tech and for the DS-06 contrast check (WCAG 1.4.3 exempts inactive components).
      aria-disabled={disabled ? "true" : undefined}
    >
      <label className="ws-checkbox-row" htmlFor={inputId}>
        <span className="ws-checkbox-control">
          <input
            ref={input}
            id={inputId}
            className="ws-checkbox-input"
            type="checkbox"
            name={name}
            checked={checked}
            disabled={disabled}
            aria-checked={indeterminate ? "mixed" : checked}
            aria-invalid={invalid ? true : undefined}
            aria-describedby={described}
            onChange={(e) => onChange(e.target.checked)}
          />
          <span className="ws-checkbox-box" aria-hidden="true">
            <svg className="ws-checkbox-tick" viewBox="0 0 12 12" focusable="false">
              <path
                d="M2 6.5 4.8 9 10 3"
                fill="none"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
            <span className="ws-checkbox-dash" />
          </span>
        </span>
        <TruncatedText text={label} className="ws-checkbox-label" />
      </label>
      {hint && (
        <span className="ws-checkbox-hint" id={hintId}>
          {hint}
        </span>
      )}
      {reason && (
        <span className="ws-checkbox-hint ws-checkbox-reason" id={reasonId}>
          {reason}
        </span>
      )}
      {invalid && (
        <span className="ws-checkbox-error" id={errorId}>
          <Icon name="warning" size={16} />
          <span>{`${t("field.error.word")} ${error}`}</span>
        </span>
      )}
    </div>
  );
}
