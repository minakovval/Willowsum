import type { ReactNode } from "react";
import { Button } from "../button/Button.tsx";

export interface TablePanelProps {
  /** The status line on the left («Змінено рішень: 2»): the consumer's words, read politely when they change. */
  status: ReactNode;
  /** The primary action on the right («Прийняти обрані · 7»); none — the panel only reports. */
  action?: { label: string; onClick: () => void; disabled?: boolean | undefined } | undefined;
  /** The panel's accessible name. */
  label: string;
  className?: string | undefined;
}

/**
 * CMP-26@main-flows «Колонка «рішення»» and «Прийняти пропозиції»: the panel under a table. The status line is on the
 * left, the one primary button on the right. It is not the CMP-73 selection bar (that one stays over the table).
 */
export function TablePanel({ status, action, label, className }: TablePanelProps) {
  return (
    <div role="group" aria-label={label} className={["ws-dtable-panel", className].filter(Boolean).join(" ")}>
      <p className="ws-dtable-panel-status" role="status">
        {status}
      </p>
      {action && (
        <Button
          label={action.label}
          variant="primary"
          size="sm"
          onClick={action.onClick}
          {...(action.disabled ? { disabled: true } : {})}
        />
      )}
    </div>
  );
}
