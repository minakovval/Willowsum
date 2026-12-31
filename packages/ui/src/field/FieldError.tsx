import type { ReactNode } from "react";
import { useI18n } from "@willowsum/i18n";
import { Icon } from "../icons/Icon.tsx";

/**
 * CMP-02@ds FR 14: the one mark of an error beside a field — one warning icon, the word «Помилка» and what to do.
 * Every field shows its error with this.
 */
export function FieldError({
  id,
  children,
  alert,
}: {
  id?: string | undefined;
  children: ReactNode;
  /** Announced by itself; left out inside a region that is already live. */
  alert?: boolean | undefined;
}) {
  const { t } = useI18n();
  return (
    <span className="ws-field-error" id={id} role={alert ? "alert" : undefined}>
      <Icon name="warning" size={16} />
      <span>
        {t("field.error.word")} {children}
      </span>
    </span>
  );
}
