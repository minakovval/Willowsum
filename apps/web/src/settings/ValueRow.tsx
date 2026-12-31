import type { ReactNode } from "react";

/**
 * Rule Е-4 / Е-5 of the board `ScreenSettings` (2026-12-07): one «name — value» grid for every row of a card —
 * the name, the value with a note under it, and the pencil at the end (`action`) only when the value can be changed.
 * A value that cannot be changed is a row without a pencil, with the reason in the note (no «Змінити» button).
 */
export function ValueRow({
  label,
  note,
  action,
  children,
}: {
  label: string;
  note?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="value-row">
      <dt className="value-row-label">{label}</dt>
      <dd className="value-row-value">
        {children}
        {note ? <span className="ws-muted value-row-note ws-measure">{note}</span> : null}
      </dd>
      <dd className="value-row-action">{action}</dd>
    </div>
  );
}
