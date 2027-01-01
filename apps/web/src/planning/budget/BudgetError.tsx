import { useI18n, type MessageKey } from "@willowsum/i18n";
import { ErrorState } from "@willowsum/ui";
import type { Outcome } from "../../auth/api.ts";
import { loadError } from "../../states/loadError.ts";

/** The error card of the budget pages (П-13, CMP-24): what did not load, in the budget's words. */
export function BudgetError({
  failure,
  onRetry,
  what = "planning.budget.error.body",
}: {
  failure: Exclude<Outcome<unknown>, { ok: true }>;
  onRetry: () => void;
  what?: MessageKey;
}) {
  const { t } = useI18n();
  return (
    <section className="ws-card bud-card">
      <ErrorState placement="area" role="status" {...loadError(t, failure, what)} onRetry={onRetry} />
    </section>
  );
}
