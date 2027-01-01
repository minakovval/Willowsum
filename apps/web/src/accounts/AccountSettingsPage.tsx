import { useRef, useState, type FormEvent } from "react";
import { flushSync } from "react-dom";
import { useI18n, type MessageKey } from "@willowsum/i18n";
import { Decimal } from "@willowsum/domain-kernel";
import { AmountField, Banner, Button, ErrorState, Field, Skeleton, UnsavedDialog } from "@willowsum/ui";
import { useAuthApi } from "../auth/api.ts";
import { AppLayout } from "../pages/AppLayout.tsx";
import { NotFoundPage } from "../pages/NotFoundPage.tsx";
import { ACCOUNTS, accountPath, DEBTS_PLAN_PATH, settingsAccountIdOf } from "../routing/routes.ts";
import { hrefFor, useHashPath } from "../routing/useHashPath.ts";
import { useUnsavedGuard } from "../routing/useUnsavedGuard.ts";
import { AppToast } from "../toast/AppToast.tsx";
import { useDocumentTitle } from "../useDocumentTitle.ts";
import { Crumbs } from "./AccountCardPage.tsx";
import { useAccount, type AccountDetail } from "./card.ts";
import { maskedNumber } from "./format.ts";
import { fieldIssue, updateDetails, type DetailsBody } from "./manage.ts";
import { isPositive, parseRate } from "./newAccount.ts";
import "./account-settings.css";

/**
 * S-054 «Налаштування рахунку» (canvas V2-S054), so far «Реквізити» of a debt (FIN-12@poc FR 4, BUD-19 FR 9): the rate,
 * the monthly payment and «Ставка змінна» of a loan. The other types are told where their terms are, if they have any.
 */
export function AccountSettingsPage() {
  const accountId = settingsAccountIdOf(useHashPath()) ?? "";
  return <Settings key={accountId} accountId={accountId} />;
}

function Settings({ accountId }: { accountId: string }) {
  const { t } = useI18n();
  const { state, retry } = useAccount(accountId);
  const title = t("page.accountSettings");
  useDocumentTitle(title);
  if (state.kind === "missing") return <NotFoundPage />;
  const account = state.kind === "ready" ? state.data : null;
  const under = account
    ? [account.name, account.institution?.name, account.number && maskedNumber(account.number.last4)]
        .filter(Boolean)
        .join(" · ")
    : null;
  return (
    <AppLayout sectionId="money" pageId={ACCOUNTS.id}>
      <div className="acset">
        <Crumbs
          trail={[{ label: account?.name ?? t("page.account"), href: hrefFor(accountPath(accountId)) }]}
          current={title}
        />
        <h1>{title}</h1>
        {under ? <p className="ws-muted">{under}</p> : null}
        {state.kind === "loading" ? (
          <div className="ws-card" aria-busy="true">
            <Skeleton variant="text" lines={4} />
          </div>
        ) : state.kind === "error" ? (
          <div className="ws-card">
            <ErrorState
              placement="area"
              role="status"
              text={t("accountSettings.error.load")}
              code={state.supportId}
              onRetry={retry}
            />
          </div>
        ) : account?.loan ? (
          <LoanTerms account={account} loan={account.loan} />
        ) : (
          // No «Реквізити» here: these types have none (the heading is the loan's).
          <div className="ws-card acset-card">
            {account?.kind === "credit-card" ? (
              <>
                <p>{t("accountSettings.creditCard")}</p>
                <a className="ws-button" href={hrefFor(DEBTS_PLAN_PATH)}>
                  {t("accountSettings.openPlan")}
                </a>
              </>
            ) : (
              <>
                <p>{t("accountSettings.nothing")}</p>
                <a className="ws-button" href={hrefFor(accountPath(accountId))}>
                  {t("debts.openAccount")}
                </a>
              </>
            )}
          </div>
        )}
      </div>
    </AppLayout>
  );
}

type Loan = NonNullable<AccountDetail["loan"]>;
type ServerIssues = { rate: string | null; payment: string | null };
const NO_ISSUES: ServerIssues = { rate: null, payment: null };

const shownRate = (rate: string | null, comma: boolean): string => {
  if (rate === null) return "";
  const text = new Decimal(rate).toString();
  return comma ? text.replace(".", ",") : text;
};
const differs = (a: string | null, b: string | null): boolean =>
  a === null || b === null ? a !== b : !new Decimal(a).equals(b);

function LoanTerms({ account, loan }: { account: AccountDetail; loan: Loan }) {
  const { t, locale } = useI18n();
  const api = useAuthApi();
  const comma = locale === "uk";
  const currency = loan.monthlyPayment?.currency ?? account.currencies[0]?.currency ?? "EUR";
  const closed = account.status === "closed";

  const [stored, setStored] = useState(loan);
  const [rate, setRate] = useState(() => shownRate(loan.annualRate, comma));
  const [payment, setPayment] = useState<{ value: string | null; problem: boolean }>({
    value: loan.monthlyPayment?.amount ?? null,
    problem: false,
  });
  const [variable, setVariable] = useState(loan.rateVariable);
  const [left, setLeft] = useState({ rate: false, payment: false });
  const [server, setServer] = useState<ServerIssues>(NO_ISSUES);
  const [failure, setFailure] = useState<{ code?: string | undefined } | null>(null);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(0);
  const [askFailed, setAskFailed] = useState(false);
  const form = useRef<HTMLFormElement>(null);

  const storedRate = stored.annualRate;
  const storedPayment = stored.monthlyPayment?.amount ?? null;
  const parsedRate = parseRate(rate);
  const rateEmpty = rate.trim() === "";
  const rateChanged = rateEmpty
    ? storedRate !== null
    : parsedRate === null || differs(parsedRate, storedRate);
  const paymentChanged = payment.problem || differs(payment.value, storedPayment);
  const variableChanged = variable !== stored.rateVariable;
  const dirty = !closed && (rateChanged || paymentChanged || variableChanged);

  const rateError = !rateChanged
    ? null
    : rateEmpty
      ? t("accountSettings.error.rateClear")
      : parsedRate === null
        ? t("newAccount.error.rate")
        : null;
  // A text the amount field cannot read is told by the field itself.
  const paymentError =
    !paymentChanged || payment.problem
      ? null
      : payment.value === null
        ? t("accountSettings.error.paymentClear")
        : isPositive(payment.value)
          ? null
          : t("accountSettings.error.payment");

  const serverText = (issue: string | null, invalid: MessageKey) =>
    issue === null ? null : t(issue === "unavailable" ? "accountSettings.error.unavailable" : invalid);

  const guard = useUnsavedGuard(dirty);
  const valid = !rateError && !paymentError && !payment.problem;

  const focusField = (name: "annualRate" | "monthlyPayment") =>
    form.current?.querySelector<HTMLInputElement>(`input[name="${name}"]`)?.focus();

  /** Sends only what changed; `false` when nothing was saved. */
  const persist = async (): Promise<boolean> => {
    setLeft({ rate: true, payment: true });
    setFailure(null);
    setServer(NO_ISSUES);
    if (!valid) {
      focusField(rateError ? "annualRate" : "monthlyPayment");
      return false;
    }
    const body: DetailsBody = {
      ...(rateChanged ? { annualRate: parsedRate } : {}),
      ...(paymentChanged ? { monthlyPayment: payment.value } : {}),
      ...(variableChanged ? { rateVariable: variable } : {}),
    };
    setBusy(true);
    const o = await updateDetails(api, account.id, body);
    setBusy(false);
    if (!o.ok) {
      const issues = { rate: fieldIssue(o, "annualRate"), payment: fieldIssue(o, "monthlyPayment") };
      if (issues.rate || issues.payment) {
        // The error is on the field before the focus comes, so both are read together. Under the question about
        // unsaved changes the focus stays in that dialog.
        flushSync(() => setServer(issues));
        if (guard.pending === null) focusField(issues.rate ? "annualRate" : "monthlyPayment");
      } else setFailure({ code: o.kind === "problem" ? o.supportId : undefined });
      return false;
    }
    const next = o.data.loan ?? stored;
    setStored(next);
    setRate(shownRate(next.annualRate, comma));
    setPayment({ value: next.monthlyPayment?.amount ?? null, problem: false });
    setVariable(next.rateVariable);
    setLeft({ rate: false, payment: false });
    setSaved((n) => n + 1);
    return true;
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (dirty && !busy) void persist();
  };
  const required = (value: string | null) => !closed && value !== null;

  return (
    <form
      ref={form}
      className="ws-card acset-card"
      aria-labelledby="acset-section"
      noValidate
      onSubmit={submit}
    >
      <h2 id="acset-section" className="ws-card-title">
        {t("accountSettings.section")}
      </h2>
      {closed ? <p>{t("accountSettings.closed")}</p> : null}
      {!closed && (storedRate === null || storedPayment === null) ? (
        <Banner
          inline
          tone="warning"
          title={t("accountSettings.termsMissing.title")}
          text={t("accountSettings.termsMissing.text")}
        />
      ) : null}
      {!closed && storedRate === null && storedPayment === null ? (
        <p className="ws-form-hint">{t("accountSettings.termsMissing.either")}</p>
      ) : null}
      {required(storedRate) || required(storedPayment) ? (
        <p className="ws-form-hint">{t("dialog.form.requiredHint")}</p>
      ) : null}
      <Field
        label={t("newAccount.rate")}
        name="annualRate"
        inputMode="decimal"
        value={rate}
        readOnly={closed || busy}
        required={required(storedRate)}
        onChange={(value) => {
          setRate(value);
          setServer((s) => ({ ...s, rate: null }));
        }}
        onBlur={() => setLeft((was) => ({ ...was, rate: true }))}
        error={(left.rate ? rateError : null) ?? serverText(server.rate, "newAccount.error.rate")}
      />
      <AmountField
        label={t("newAccount.monthly")}
        name="monthlyPayment"
        currency={currency}
        value={payment.value}
        readOnly={closed || busy}
        required={required(storedPayment)}
        onChange={(value, problem) => {
          setPayment({ value, problem: problem !== null });
          setServer((s) => ({ ...s, payment: null }));
        }}
        onBlur={() => setLeft((was) => ({ ...was, payment: true }))}
        error={
          (left.payment ? paymentError : null) ?? serverText(server.payment, "accountSettings.error.payment")
        }
      />
      <label className="ws-switch">
        <input
          type="checkbox"
          checked={variable}
          disabled={closed}
          onChange={(e) => {
            if (!busy) setVariable(e.target.checked);
          }}
        />
        <span className="ws-switch-track" aria-hidden="true" />
        <span>{t("newAccount.rateVariable")}</span>
      </label>
      {closed ? null : <p className="ws-form-hint">{t("accountSettings.fromToday")}</p>}
      {failure ? (
        <Banner
          inline
          tone="error"
          title={t("accountSettings.error.save.title")}
          text={[
            t("accountSettings.error.save.text"),
            failure.code ? t("newAccount.error.code", { code: failure.code }) : null,
          ]
            .filter(Boolean)
            .join(" ")}
        />
      ) : null}
      {closed ? null : (
        <div className="acset-actions">
          <a className="ws-button" href={hrefFor(accountPath(account.id))}>
            {t("dialog.form.cancel")}
          </a>
          <Button
            label={t("accountSettings.save")}
            variant="primary"
            type="submit"
            loading={busy}
            reasonSide="before"
            {...(dirty ? {} : { disabled: true as const, disabledReason: t("accountSettings.noChanges") })}
          />
        </div>
      )}
      <UnsavedDialog
        open={guard.pending !== null}
        subject="account"
        canSave={valid}
        busy={busy}
        busyLabel={t("accountSettings.save")}
        error={askFailed ? t("dialog.unsaved.saveError") : undefined}
        onKeep={() => {
          setAskFailed(false);
          guard.keep();
        }}
        onDiscard={guard.proceed}
        onSave={() => {
          setAskFailed(false);
          void persist().then((ok) => (ok ? guard.proceed() : setAskFailed(true)));
        }}
      />
      {saved > 0 ? (
        <AppToast
          key={saved}
          text={t("accountSettings.saved")}
          closeLabel={t("shell.close")}
          onDismiss={() => setSaved(0)}
        />
      ) : null}
    </form>
  );
}
