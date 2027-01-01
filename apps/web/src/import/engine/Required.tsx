import { useI18n } from "@willowsum/i18n";

/** The mark of a required answer, as on the labels of the product's forms (`Field`): «*» and the words for a reader. */
export function Required() {
  const { t } = useI18n();
  return (
    <>
      <span className="ws-field-required" aria-hidden="true">
        {" *"}
      </span>
      <span className="ws-visually-hidden">{`, ${t("field.required")}`}</span>
    </>
  );
}
