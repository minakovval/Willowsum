import { formatPercent, useI18n, useT, type MessageKey } from "@willowsum/i18n";
import { Icon, Progress } from "@willowsum/ui";
import { accountSettingsPath, childPath, DEBTS, type ChildId } from "../routing/routes.ts";
import { hrefFor } from "../routing/useHashPath.ts";
import type { Debt } from "./api.ts";
import { isCard } from "./model.ts";

export type DebtsTab = "list" | "plan" | "strategy" | "progress";

export const TABS: readonly { id: DebtsTab; label: MessageKey; subtitle: MessageKey; child?: ChildId }[] = [
  { id: "list", label: "debts.tab.list", subtitle: "debts.subtitle.list" },
  { id: "plan", label: "debts.tab.plan", subtitle: "debts.subtitle.plan", child: "debtsPlan" },
  {
    id: "strategy",
    label: "debts.tab.strategy",
    subtitle: "debts.subtitle.strategy",
    child: "debtsStrategy",
  },
  {
    id: "progress",
    label: "debts.tab.progress",
    subtitle: "debts.subtitle.progress",
    child: "debtsProgress",
  },
];

export const tabPath = (tab: DebtsTab): string => {
  const def = TABS.find((x) => x.id === tab)!;
  return def.child ? childPath(def.child) : DEBTS.path;
};

/** The debt's name and its kind («Кредитна картка», «Кредит»). */
export function DebtName({ debt }: { debt: Debt }) {
  const t = useT();
  return (
    <span className="debts-stack">
      <span className="debts-strong">{debt.name}</span>
      <span className="ws-muted debts-small">{t(`debts.kind.${debt.kind}`)}</span>
    </span>
  );
}

/** FR 7: «Погашено N %» as a progress bar (CMP-74, no ring); the share is rounded down on the server. */
export function PaidBar({ debt }: { debt: Debt }) {
  const { t, locale } = useI18n();
  return (
    <Progress
      label={t("debts.paidOf", { name: debt.name })}
      value={debt.progress.paidPercent}
      max={100}
      text={formatPercent(locale, String(debt.progress.paidPercent))}
      className="debts-paid"
    />
  );
}

/** FR 2: without a rate or a payment (a card: without «Гасити щомісяця: …») there is no calculation. */
export const lacksTerms = (d: Debt): boolean => d.termsMissing || d.base === null;

/** Why there is no date: «не погашаються» only when a calculated debt says so, not for missing terms (FR 2, FR 3). */
export const noDateKey = (debts: readonly Debt[]): MessageKey =>
  !debts.some((d) => !lacksTerms(d) && d.base?.status !== "paid") && debts.some(lacksTerms)
    ? "debts.summary.unknown"
    : "debts.summary.never";

/** What a debt left out of the calculation lacks, as the action to take (FR 2). */
const termsAction = (d: Debt): MessageKey => {
  if (isCard(d)) return "debts.terms.cardAmount";
  if (d.annualRate === null && d.monthlyPayment !== null) return "debts.terms.rate";
  if (d.monthlyPayment === null && d.annualRate !== null) return "debts.terms.payment";
  return "debts.terms.both";
};

/**
 * FR 2: the debts left out for lack of terms, each as a link that names the action and the debt (rule 10.4) and leads
 * to where it is done: a loan — the account's settings; a card — «План погашення», which asks for its amount.
 */
export function MissingTerms({ debts }: { debts: readonly Debt[] }) {
  const t = useT();
  return debts.filter(lacksTerms).map((d) => (
    <p key={d.accountId} className="debts-small">
      <a href={hrefFor(isCard(d) ? tabPath("plan") : accountSettingsPath(d.accountId))}>
        {t(termsAction(d), { name: d.name })}
      </a>
    </p>
  ));
}

/** FR 10: every result carries «Розрахунок за введеними даними, не фінансова порада». */
/** BUD-19@PoC FR 9, EC3: the note of a variable-rate loan, shown by the server's `note` (never by the browser's guess). */
export function RateNote() {
  const t = useT();
  return (
    <p className="debts-rate-note" role="note">
      <Icon name="info" size={16} tone="muted" />
      <span>{t("status.i.variableRate")}</span>
    </p>
  );
}

export function Disclaimer() {
  const t = useT();
  return (
    <p className="debts-disclaimer" role="note">
      <Icon name="info" size={16} tone="muted" />
      <span>{t("debts.disclaimer")}</span>
    </p>
  );
}
