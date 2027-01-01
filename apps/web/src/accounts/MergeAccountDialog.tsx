import { useId, useState } from "react";
import { useI18n, type MessageKey } from "@willowsum/i18n";
import { Dialog, Icon, Skeleton, type DialogAction, ErrorState, FieldError } from "@willowsum/ui";
import { useAuthApi, type Outcome } from "../auth/api.ts";
import { useAccounts, type Account } from "./api.ts";
import type { AccountDetail } from "./card.ts";
import { maskedNumber, money } from "./format.ts";
import {
  fieldIssue,
  mergeAccount,
  openingChoicesFor,
  type OpeningAmounts,
  type OpeningChoice,
} from "./manage.ts";

/** «Ощадний ··1180» (canvas PocMoneyMergeAcc): the name with the mask. */
function accountName(a: Pick<Account, "name" | "number">): string {
  const mask = a.number ? maskedNumber(a.number.last4) : null;
  return mask ? `${a.name} ${mask}` : a.name;
}

/** «ПриватБанк · EUR · 18 400,00 € зараз» — the institution, the currencies and today's balance in the profile currency. */
function describe(
  a: Account,
  t: ReturnType<typeof useI18n>["t"],
  locale: ReturnType<typeof useI18n>["locale"],
) {
  return t("accountMerge.row", {
    institution: a.institution?.name ?? "—",
    currencies: a.currencies.map((c) => c.currency).join(", "),
    // Marked as today's: the question below is about the opening balances.
    balance: a.inProfileCurrency.total
      ? t("accountMerge.row.balance", { amount: money(locale, a.inProfileCurrency.total) })
      : "—",
  });
}

const supportOf = (o: Exclude<Outcome<unknown>, { ok: true }>) =>
  o.kind === "problem" ? o.supportId : undefined;

/**
 * S-055 «Об'єднати рахунки» (FIN-12@PoC FR 12, AC8, AC20; canvas PocMoneyMergeAcc), on the CMP-21 a) dialog: the
 * duplicate is picked from the active accounts of the same group and kind; the account the card belongs to is kept.
 * The opening balance is the user's choice (owner decision 2026-11-28, «питати користувача»): the question comes when
 * the server answers `ACCOUNT_MERGE_OPENING_CHOICE_REQUIRED` (it alone knows the balances differ), with «manual» (or
 * «kept» for two accounts of one source) chosen; each choice shows the opening balance it leaves, as the
 * server computed it. Transfers between the two accounts stop being transfers: the dialog
 * says so before and, once the server reports the count, after. Nothing is computed here.
 */
export function MergeAccountDialog({
  account,
  onCancel,
  onMerged,
  onGone,
}: {
  /** The account that stays. */
  account: AccountDetail;
  onCancel: () => void;
  /** The merge is done (or was done already): the card reads again. */
  onMerged: () => void;
  onGone: () => void;
}) {
  const { t, locale } = useI18n();
  const api = useAuthApi();
  const accounts = useAccounts(false);
  const [picked, setPicked] = useState("");
  const [choice, setChoice] = useState<OpeningChoice | null>(null);
  const [askChoice, setAskChoice] = useState(false);
  const [amounts, setAmounts] = useState<OpeningAmounts>([]);
  const [pickError, setPickError] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<{ key: MessageKey; supportId?: string | undefined } | null>(null);
  const [done, setDone] = useState<{ name: string; dissolved: number } | null>(null);
  const groupId = useId();
  const choiceId = useId();

  const candidates =
    accounts.state.kind === "ready"
      ? accounts.state.data.filter(
          (a) =>
            a.id !== account.id &&
            a.status === "active" &&
            a.group === account.group &&
            a.kind === account.kind,
        )
      : [];
  const other = candidates.find((a) => a.id === picked);
  const choices = other ? openingChoicesFor(account, other) : [];
  const chosen: OpeningChoice | null = askChoice
    ? choice && choices.includes(choice)
      ? choice
      : (choices[0] ?? null)
    : null;

  const pick = (id: string) => {
    setPicked(id);
    setPickError(false);
    setFailure(null);
    // Another account may have other balances: the question is asked again if it matters.
    setAskChoice(false);
    setChoice(null);
    setAmounts([]);
  };

  const submit = async () => {
    if (!other) {
      setPickError(true);
      return;
    }
    setBusy(true);
    setFailure(null);
    const o = await mergeAccount(api, account.id, {
      mergeAccountId: other.id,
      ...(chosen ? { openingBalance: chosen } : {}),
    });
    setBusy(false);
    if (o.ok) {
      const dissolved = o.data.warnings.find((w) => w.code === "internal_transfers_dissolved")?.count ?? 0;
      if (dissolved > 0) return setDone({ name: other.name, dissolved });
      return onMerged();
    }
    if (o.kind === "problem") {
      const code = o.problem.code;
      if (code === "NOT_FOUND") return onGone();
      if (code === "ACCOUNT_CLOSED") return onMerged();
      if (code === "ACCOUNT_MERGE_OPENING_CHOICE_REQUIRED") {
        setAmounts(o.problem.openingChoices ?? []);
        return setAskChoice(true);
      }
      if (code === "ACCOUNT_POSTINGS_PENDING") return setFailure({ key: "accountMerge.error.pending" });
      if (fieldIssue(o, "mergeAccountId") === "other_entries")
        return setFailure({ key: "accountMerge.error.other" });
      if (code === "VALIDATION_FAILED") return setFailure({ key: "accountMerge.error.refused" });
    }
    setFailure({ key: "accountMerge.error.failed", supportId: supportOf(o) });
  };

  const error = failure ? (
    <>
      <p>
        {failure.key === "accountMerge.error.other"
          ? t(failure.key, { name: other?.name ?? "" })
          : t(failure.key)}
      </p>
      {failure.supportId ? <p>{t("accounts.error.code", { code: failure.supportId })}</p> : null}
    </>
  ) : undefined;

  if (done)
    return (
      <Dialog
        open
        onClose={onMerged}
        title={t("accountMerge.done.title")}
        text={t("accountMerge.done.text", { name: done.name, kept: account.name })}
        closeLabel={t("accountMerge.closeLabel")}
        align="start"
        actions={[{ label: t("accountMerge.done.close"), variant: "primary", onClick: onMerged }]}
      >
        <p className="abal-note" role="note">
          <Icon name="info" size={16} />
          <span>{t("accountMerge.done.transfers", { count: String(done.dissolved) })}</span>
        </p>
      </Dialog>
    );

  // Nothing to merge with: the dialog says what is missing and what to do instead, not how merging works.
  if (accounts.state.kind === "ready" && candidates.length === 0)
    return (
      <Dialog
        open
        onClose={onCancel}
        title={t("accountMerge.title", { name: account.name })}
        text={t("accountMerge.none")}
        closeLabel={t("accountMerge.closeLabel")}
        align="start"
        actions={[{ label: t("accountMerge.closeLabel"), onClick: onCancel }]}
      >
        <p>{t("accountMerge.none.instead")}</p>
      </Dialog>
    );

  const actions: DialogAction[] = [
    { label: t("accountMerge.cancel"), onClick: onCancel },
    {
      label: t("accountMerge.action"),
      variant: "primary",
      busyLabel: t("accountMerge.busy"),
      disabled: accounts.state.kind !== "ready",
      onClick: () => void submit(),
    },
  ];

  return (
    <Dialog
      open
      onClose={onCancel}
      title={t("accountMerge.title", { name: account.name })}
      text={t("accountMerge.text", { group: t(`accountMerge.group.${account.group}`) })}
      closeLabel={t("accountMerge.closeLabel")}
      align="start"
      actions={actions}
      busy={busy}
      error={error}
    >
      {accounts.state.kind === "loading" ? (
        <div aria-busy="true">
          <Skeleton variant="row" lines={3} leading="circle" />
        </div>
      ) : accounts.state.kind !== "ready" ? (
        <ErrorState
          text={t("accountMerge.error.list")}
          code={accounts.state.kind === "error" ? accounts.state.supportId : undefined}
          onRetry={accounts.retry}
        />
      ) : (
        <fieldset className="aclose-options" aria-describedby={pickError ? `${groupId}-err` : undefined}>
          <legend className="ws-field-label">{t("accountMerge.pick")}</legend>
          {candidates.map((a) => (
            <div key={a.id} className="aclose-option" data-checked={picked === a.id || undefined}>
              <label className="aclose-option-head">
                <input
                  type="radio"
                  name={`${groupId}-pick`}
                  checked={picked === a.id}
                  // Locked while the merge runs: its answer is about the account it was sent for.
                  disabled={busy}
                  onChange={() => pick(a.id)}
                />
                <span className="aclose-option-body">
                  <b>{accountName(a)}</b>
                  <span className="ws-muted">{describe(a, t, locale)}</span>
                </span>
              </label>
            </div>
          ))}
          {pickError ? (
            <FieldError id={`${groupId}-err`} alert>
              {t("accountMerge.error.pick")}
            </FieldError>
          ) : null}
        </fieldset>
      )}
      {other ? (
        <p className="amerge-outcome">
          {t("accountMerge.outcome", { kept: accountName(account), merged: accountName(other) })}
        </p>
      ) : null}
      <p className="abal-note" role="note">
        <Icon name="info" size={16} />
        <span>{t("accountMerge.duplicates")}</span>
      </p>
      <p className="abal-note" role="note">
        <Icon name="warning" size={16} />
        <span>{t("accountMerge.transfers", { name: other?.name ?? "…" })}</span>
      </p>
      {askChoice && other ? (
        <fieldset className="aclose-options">
          <legend className="ws-field-label">{t("accountMerge.opening.question")}</legend>
          {choices.map((c) => {
            const offered = amounts.find((a) => a.choice === c)?.amounts;
            // «manual» and «import» do not say which of the two accounts they mean: the line under them does.
            const source =
              c === "manual" || c === "import" ? [account, other].find((a) => a.source === c) : undefined;
            const sourceId = `${choiceId}-${c}`;
            return (
              <div key={c} className="aclose-option amerge-choice" data-checked={chosen === c || undefined}>
                <label className="aclose-option-head">
                  <input
                    type="radio"
                    name={`${choiceId}-opening`}
                    checked={chosen === c}
                    disabled={busy}
                    aria-describedby={source ? sourceId : undefined}
                    onChange={() => setChoice(c)}
                  />
                  <span className="aclose-option-body">
                    <b>
                      {t(`accountMerge.opening.${c}`, {
                        name: c === "kept" ? account.name : other.name,
                      })}
                    </b>
                  </span>
                  {offered ? (
                    <>
                      {" "}
                      <span className="amerge-amounts">
                        {offered.map((a) => (
                          <span key={a.currency} className="amerge-amount">
                            {money(locale, a)}
                          </span>
                        ))}
                      </span>
                    </>
                  ) : null}
                </label>
                {source ? (
                  <span id={sourceId} className="ws-muted amerge-source">
                    {accountName(source)}
                  </span>
                ) : null}
              </div>
            );
          })}
        </fieldset>
      ) : null}
    </Dialog>
  );
}
