import type { ReactNode } from "react";
import { formatMoney, useI18n, type Locale, type MessageKey, type Translate } from "@willowsum/i18n";
import { Button } from "@willowsum/ui";
import type { FormChoices } from "./data.ts";
import { dayWithYear, FREQUENCY_KEYS } from "./format.ts";
import type { Changes, Values } from "./NewRecurringPaymentPage.tsx";

/**
 * BUD-07@PoC FR 23 after a version conflict (UX guide 20.5): a field changed both here and in another window shows the
 * saved value and offers it. «Сума» and «Валюта» are one value, the key `amount`.
 */
export type SavedKey = keyof Changes;

export const FIELD_LABELS: Readonly<Record<SavedKey, MessageKey>> = {
  name: "recurring.form.name",
  amount: "recurring.form.amount",
  frequency: "recurring.form.frequency",
  anchorDate: "recurring.form.anchorDate",
  type: "recurring.form.type",
  categoryId: "recurring.form.category",
  accountId: "recurring.form.account",
  endDate: "recurring.form.endDate",
  subscription: "recurring.form.subscription",
  variable: "recurring.form.variable",
};

/** A saved value in the words of the form; `amount` is the sum as the API takes it, null when it is not one. */
export function savedText(
  t: Translate,
  locale: Locale,
  key: SavedKey,
  saved: Values,
  amount: string | null,
  choices: FormChoices,
): string {
  switch (key) {
    case "name":
      return saved.name;
    case "amount":
      // A currency the formatter does not know is written as it is.
      return amount !== null && /^[A-Z]{3}$/.test(saved.currency)
        ? formatMoney(locale, amount, saved.currency)
        : `${saved.amount} ${saved.currency}`;
    case "frequency":
      return t(FREQUENCY_KEYS[saved.frequency]);
    case "type":
      return t(saved.type === "expense" ? "recurring.form.type.expense" : "recurring.form.type.income");
    case "anchorDate":
    case "endDate":
      return saved[key] === "" ? t("recurring.edit.saved.noDate") : dayWithYear(locale, saved[key]);
    case "categoryId":
      return saved.categoryId === ""
        ? t("recurring.noCategory")
        : (choices.categories.get(saved.categoryId)?.name ?? t("recurring.edit.category.current"));
    case "accountId":
      return saved.accountId === ""
        ? t("recurring.noAccount")
        : (choices.accounts.get(saved.accountId)?.label ?? t("recurring.edit.account.current"));
    case "subscription":
    case "variable":
      return t(saved[key] ? "recurring.edit.saved.on" : "recurring.edit.saved.off");
  }
}

/** A field with, after a conflict, the saved value under it and «Взяти збережене». */
export function SavedField({
  field,
  saved,
  onTake,
  children,
}: {
  field: SavedKey;
  /** The saved value as words; null when there is nothing to choose. */
  saved: string | null;
  onTake: (field: SavedKey) => void;
  children: ReactNode;
}) {
  const { t } = useI18n();
  return (
    <div className="rec-form-field" data-field={field}>
      {children}
      {saved === null ? null : (
        <div className="rec-form-saved">
          <span>{t("recurring.edit.saved", { value: saved })}</span>
          <Button
            size="sm"
            label={t("recurring.edit.take")}
            ariaLabel={`${t("recurring.edit.take")}: ${t(FIELD_LABELS[field])}`}
            onClick={() => onTake(field)}
          />
        </div>
      )}
    </div>
  );
}
