import type { ReactNode } from "react";

/** A ready choice of a date or a period: the calendar's «Сьогодні», the filter's «Минулий місяць». */
export function CalendarChip({
  pressed,
  onClick,
  children,
}: {
  /** Whether this choice is the current one; left out for a plain action («Без дати»). */
  pressed?: boolean | undefined;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button type="button" className="ws-calendar-chip" aria-pressed={pressed} onClick={onClick}>
      {children}
    </button>
  );
}
