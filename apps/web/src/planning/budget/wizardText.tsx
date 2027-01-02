import { useI18n, type MessageKey, type Translate } from "@willowsum/i18n";
import { Banner } from "@willowsum/ui";
import type { Base, Wizard } from "./wizard.ts";

/** The month in the running text: lower case in Ukrainian («листопад»), as the catalogue has it in English. */
export const monthWord = (t: Translate, locale: string, period: string): string => {
  const name = t(`planning.budget.month.${period.slice(5, 7)}` as MessageKey);
  return locale === "uk" ? name.toLocaleLowerCase("uk") : name;
};

/** «листопада» (the month in the genitive, after a day number). */
export const genitive = (t: Translate, period: string): string =>
  t(`planning.budget.month.${period.slice(5, 7)}.gen` as MessageKey);

/**
 * The months of a base as the text names them: «жовтень–грудень», with the year when it is not the current one
 * («жовтень–грудень 2025»), both years over a year boundary.
 */
export const rangeOf = (
  t: Translate,
  locale: string,
  { from, to }: Base,
  today: string,
  form: "nominative" | "genitive" = "nominative",
): string => {
  const name = (period: string) => (form === "genitive" ? genitive(t, period) : monthWord(t, locale, period));
  const [first, last] = [from.slice(0, 4), to.slice(0, 4)];
  if (first !== last) return `${name(from)} ${first} – ${name(to)} ${last}`;
  return `${name(from)}–${name(to)}${last === today.slice(0, 4) ? "" : ` ${last}`}`;
};

/** BUD-02@PoC FR 2: the warning of a base that does not end with the last month. */
export function OutdatedBase({ wizard }: { wizard: Wizard }) {
  const { t, locale } = useI18n();
  const { base, outdated, dataTo } = wizard.fromSpending;
  if (!outdated || base === null) return null;
  return (
    <Banner
      inline
      tone="warning"
      title={
        dataTo === base.to
          ? t("planning.budget.wizard.base.dataEnds", {
              month: t(`planning.budget.month.${base.to.slice(5, 7)}.loc` as MessageKey),
              year: base.to.slice(0, 4),
            })
          : t("planning.budget.wizard.base.older", {
              months: rangeOf(t, locale, base, wizard.today),
            })
      }
      text={t("planning.budget.wizard.base.check")}
    />
  );
}
