import { useState } from "react";
import { formatLocaleOf, useI18n } from "@willowsum/i18n";
import { AmountField, GuardedDialog } from "@willowsum/ui";
import { useAuthApi } from "../auth/api.ts";
import type { AccountDetail } from "./card.ts";
import { maskedNumber } from "./format.ts";
import { fieldIssue, setOpeningBalance } from "./manage.ts";

/** «2 листопада 2026» (uk), «2 November 2026» (en). */
function fullDay(locale: string, isoDate: string): string {
  const [y, m, d] = isoDate.split("-").map(Number);
  return new Intl.DateTimeFormat(locale, {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(Date.UTC(y ?? 1970, (m ?? 1) - 1, d ?? 1)));
}

/**
 * «Вказати залишок» (FIN-01@main-flows FR 2; `POST /v1/accounts/{id}/opening-balance`): the balance today of an
 * account created from a file. The date is today (read only); the server puts «Початковий залишок» before the
 * earliest transaction of the account. A card's or a loan's debt is given as a positive amount.
 * Wording of the texts: «варіант від агента, потребує погодження».
 */
export function SetOpeningBalanceDialog({
  account,
  currency,
  today,
  onCancel,
  onSet,
  onGone,
}: {
  account: AccountDetail;
  currency: string;
  /** «Сьогодні» of the space (П-27), YYYY-MM-DD. */
  today: string;
  onCancel: () => void;
  onSet: () => void;
  /** Not in the caller's space or closed meanwhile: the card reads the account again. */
  onGone: () => void;
}) {
  const { t, locale } = useI18n();
  const api = useAuthApi();
  const debt = account.group === "credit";
  const [value, setValue] = useState<string | null>(null);
  const [required, setRequired] = useState(false);
  const [refused, setRefused] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<{ text: string; supportId?: string | undefined } | null>(null);
  const mask = account.number ? maskedNumber(account.number.last4) : null;
  const subtitle = [mask ? `${account.name} ${mask}` : account.name, account.institution?.name]
    .filter(Boolean)
    .join(" · ");

  const submit = async () => {
    if (value === null) {
      setRequired(true);
      return;
    }
    setBusy(true);
    setFailure(null);
    const o = await setOpeningBalance(api, account.id, { amount: value, currency });
    setBusy(false);
    if (o.ok) return onSet();
    if (o.kind === "problem" && (o.problem.code === "NOT_FOUND" || o.problem.code === "ACCOUNT_CLOSED"))
      return onGone();
    if (fieldIssue(o, "balance.amount") !== null) return setRefused(true);
    // The error of the API as it came: its detail, else its title (the code when it has neither).
    setFailure(
      o.kind === "problem"
        ? {
            text: o.problem.detail ?? o.problem.title ?? o.problem.code,
            supportId: o.supportId,
          }
        : { text: t("accountOpening.error.network") },
    );
  };

  return (
    <GuardedDialog
      unsaved={{
        dirty: value !== null,
        canSave: value !== null,
        failed: refused,
        subject: "balance",
        busyLabel: t("accountOpening.busy"),
        onSave: () => void submit(),
      }}
      open
      onClose={onCancel}
      title={t("accountOpening.title")}
      closeLabel={t("shell.close")}
      align="start"
      actions={[
        { label: t("accountOpening.cancel"), onClick: onCancel },
        {
          label: t("accountOpening.action"),
          variant: "primary",
          busyLabel: t("accountOpening.busy"),
          onClick: () => void submit(),
        },
      ]}
      busy={busy}
      error={
        failure ? (
          <>
            <p>{t("accountOpening.error.failed", { reason: failure.text })}</p>
            {failure.supportId ? <p>{t("accounts.error.code", { code: failure.supportId })}</p> : null}
          </>
        ) : undefined
      }
    >
      <p className="ws-muted abal-subtitle">{subtitle}</p>
      <p className="abal-now">
        <span className="ws-muted">{t("accountOpening.date")}</span>
        <b>
          <time dateTime={today}>{fullDay(formatLocaleOf(locale), today)}</time>
        </b>
      </p>
      <AmountField
        label={t("accountOpening.field")}
        required
        currency={currency}
        value={value}
        hint={t(debt ? "accountOpening.hint.debt" : "accountOpening.hint")}
        error={
          required && value === null
            ? t("accountOpening.error.required")
            : refused
              ? t("accountOpening.error.amount")
              : undefined
        }
        onChange={(v) => {
          setFailure(null);
          setRefused(false);
          setValue(v);
        }}
      />
      <p className="abal-note ws-muted">{t("accountOpening.explain")}</p>
    </GuardedDialog>
  );
}
