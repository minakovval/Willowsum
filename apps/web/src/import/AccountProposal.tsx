import { formatDate, useI18n, type MessageKey } from "@willowsum/i18n";
import { Button, StepMarker } from "@willowsum/ui";
import { pluralForm, type Proposal } from "./accountsModel.ts";

/**
 * IMP-08@main-flows FR 7, AC57–AC58 (owner, 2026-12-22: «система має пропонувати і пояснювати вибір»): under the choice
 * of a row — which of the person's accounts it looks like and why. An unsure one is marked «!» and says «перевірте».
 */
export function AccountProposal({
  rowName,
  accountName,
  reasons,
  state,
  focusId,
  inCard,
  onChoose,
}: {
  rowName: string;
  accountName: string;
  reasons: Proposal["reasons"];
  state: "sure" | "suggest" | "check";
  /** Where the focus goes once the offered account is chosen (`data-focus`). */
  focusId: string;
  /** The offered account is already one of the variants of a card: no second button. */
  inCard: boolean;
  onChoose(): void;
}) {
  const { t, locale } = useI18n();
  const because = reasons
    .map((r) =>
      r.kind === "operations"
        ? t(`importAccounts.proposal.reason.operations.${pluralForm(locale, r.checked ?? 0)}` as MessageKey, {
            matched: r.matched ?? 0,
            checked: r.checked ?? 0,
          })
        : t(`importAccounts.proposal.reason.${r.kind}` as MessageKey, {
            date: r.date ? formatDate(locale, r.date) : "",
          }),
    )
    .join("; ");
  const text =
    state === "check"
      ? t("importAccounts.proposal.check", {
          reasons: because.charAt(0).toLocaleUpperCase(locale) + because.slice(1),
        })
      : t(state === "sure" ? "importAccounts.proposal.sure" : "importAccounts.proposal.maybe", {
          name: accountName,
          reasons: because,
        });
  return (
    <span className="imp-acc-proposal">
      <span className="imp-note imp-acc-proposal-text" tabIndex={-1} data-focus={focusId}>
        {state === "sure" ? null : <StepMarker state="error" />}
        <span>{text}</span>
      </span>
      {state === "suggest" && !inCard ? (
        <Button
          size="sm"
          variant="quiet"
          label={t("importAccounts.proposal.choose")}
          ariaLabel={t("importAccounts.proposal.choose.label", { name: rowName })}
          onClick={onChoose}
        />
      ) : null}
    </span>
  );
}
