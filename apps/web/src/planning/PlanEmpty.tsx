import type { ReactNode } from "react";
import { useT, type MessageKey } from "@willowsum/i18n";
import { EmptyState, type IconName, type StateAction } from "@willowsum/ui";

/**
 * GRID-04@PoC EC1, EC2: the empty state of a «Планування» page whose data is not there yet: the title, one sentence
 * and the actions of the screens that own them (BUD-02, BUD-05), as one card.
 */
const KEYS = {
  budget: { title: "planning.budget.empty.title", body: "planning.budget.empty.body" },
  goals: { title: "planning.goals.empty.title", body: "planning.goals.empty.body" },
} as const satisfies Record<string, { title: MessageKey; body: MessageKey }>;

export function PlanEmpty({
  icon,
  page,
  primary,
  secondary,
  children,
}: {
  icon: IconName;
  page: keyof typeof KEYS;
  primary?: StateAction;
  secondary?: StateAction;
  /** The templates of «Цілі» with their «Нова ціль» (BUD-05 c). */
  children?: ReactNode;
}) {
  const t = useT();
  return (
    <div className="ws-card plan-empty">
      <EmptyState
        icon={icon}
        title={t(KEYS[page].title)}
        text={t(KEYS[page].body)}
        {...(primary ? { primary } : {})}
        {...(secondary ? { secondary } : {})}
      >
        {children}
      </EmptyState>
    </div>
  );
}
