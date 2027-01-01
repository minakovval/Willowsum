import { useI18n } from "@willowsum/i18n";
import { ErrorState } from "@willowsum/ui";
import type { Outcome } from "../auth/api.ts";
import { loadError } from "../states/loadError.ts";

/** «Стани інтерфейсу»: «Не вдалося завантажити регулярні платежі», «Спробувати ще раз» and the code (ARC-09 FR 3). */
export function LoadError({
  failure,
  onRetry,
}: {
  failure: Exclude<Outcome<unknown>, { ok: true }>;
  onRetry: () => void;
}) {
  const { t } = useI18n();
  return (
    <section className="ws-card rec-card">
      <ErrorState
        placement="area"
        role="status"
        {...loadError(t, failure, "recurring.error.title")}
        onRetry={onRetry}
      />
    </section>
  );
}
