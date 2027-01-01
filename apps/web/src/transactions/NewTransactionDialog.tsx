import { cardOf } from "../categories/look.ts";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { newIdempotencyKey } from "@willowsum/api-contract";
import {
  formatDate,
  formatLocaleOf,
  formatMoney,
  formatNumber,
  useI18n,
  useT,
  type MessageKey,
} from "@willowsum/i18n";
import {
  AmountField,
  Button,
  CategorySelect,
  currencyPlaces,
  DateField,
  Dialog,
  Field,
  GuardedDialog,
  merchantInitials,
  SearchSelect,
  Select,
  Skeleton,
  Stepper,
  unsavedQuestion,
  useQuestionFocus,
  type CategoryChoice,
  type DialogAction,
  type SearchGroup,
  type StepState,
  Link,
} from "@willowsum/ui";
import { useAuthApi } from "../auth/api.ts";
import { maskedNumber } from "../accounts/format.ts";
import { failureOf } from "../auth/failure.ts";
import { useSpaceToday, type SpaceDay } from "../space/today.tsx";
import { IMPORT_WIZARD_PATH, transactionPath } from "../routing/routes.ts";
import { hrefFor } from "../routing/useHashPath.ts";
import { useUnsavedGuard, type Pending } from "../routing/useUnsavedGuard.ts";
import {
  ACCOUNT_KINDS,
  createAccount,
  createCategory,
  fetchTransferQuote,
  fitAmount,
  isZero,
  receivedAtRate,
  saveTransaction,
  similarExists,
  similarExpense,
  type SimilarExpense,
  saveTransfer,
  tagNames,
  useFormChoices,
  type Account,
  type AccountKind,
  type CategoryGroup,
  type FormType,
  type QuoteState,
  type SaveFailure,
  type Transaction,
  type TxStatus,
  type TxType,
} from "./newTransaction.ts";
import { counted } from "./format.ts";
import "./newTransaction.css";

const DESCRIPTION_MAX = 1000;
const ACCOUNT_NAME_MAX = 80;
const CATEGORY_NAME_MAX = 60;

export interface NewTransactionDialogProps {
  open: boolean;
  onClose: () => void;
  /** The saved transaction (the list or the account card refreshes). */
  onCreated?: ((transaction: Transaction) => void) | undefined;
  /** «Нова транзакція» on an account card: that account is filled in (FR 1). */
  accountId?: string | undefined;
  /** UX-09@PoC FR 9 (№ 52): «Додати переказ» of a goal opens the form as «Новий переказ» with the goal's account as the receiver. */
  transferTo?: string | undefined;
  /** «Сьогодні» of the space; until the API gives it (wave 2 rows 176–178) — Kyiv, as the server counts it now. */
  today?: string | undefined;
}

/**
 * S-048 «Нова транзакція» (FIN-03@PoC FR 1, FR 2, FR 29, FR 30, FR 33): the create-form dialog in three steps —
 * «1 Основне · 2 Контрагент і категорія · 3 Додатково». Every required field is on step 1, so the transaction can be
 * added from it; steps not opened keep their defaults (no counterparty or category, «Проведена»).
 */
export function NewTransactionDialog(props: NewTransactionDialogProps) {
  // The lists load when the dialog opens, and the form starts empty each time.
  return props.open ? <NewTransactionForm {...props} /> : null;
}

const STEPS = ["newTx.step.main", "newTx.step.party", "newTx.step.more"] as const;
const COUNT_FORMS = ["one", "few", "many", "other"] as const;
const CURRENCIES = ["EUR", "UAH", "USD", "PLN", "GBP", "CHF"] as const;
type Mode = "form" | "account" | "category";

/** A subaccount of the list: one currency of an account (FR 28: the currency comes from the account). */
const choiceValue = (accountId: string, currency: string) => `${accountId}|${currency}`;
const parseChoice = (value: string) => {
  const [accountId = "", currency = ""] = value.split("|");
  return { accountId, currency };
};
const firstChoice = (accounts: readonly Account[], preferred?: string) => {
  const account = accounts.find((a) => a.id === preferred) ?? accounts[0];
  const currency = account?.currencies[0]?.currency;
  return account && currency ? choiceValue(account.id, currency) : "";
};

function NewTransactionForm({
  onClose,
  onCreated,
  accountId,
  transferTo,
  today: given,
}: NewTransactionDialogProps) {
  const { t, locale } = useI18n();
  const api = useAuthApi();
  // ARC-03@PoC FR 7: the default date is «сьогодні» of the space. The form opens at once; the date fills in when the
  // space's zone is known, and the form cannot be saved before (no date of another zone in between).
  const spaceDay = useSpaceToday(given === undefined);
  const today = given ?? (spaceDay.kind === "ready" ? spaceDay.today : null);
  const choices = useFormChoices(api);
  // One key per content sent: a repeated press or a retry after a lost answer creates the transaction once; a
  // changed form (after «Валюта не відповідає рахунку») is a new request with a new key.
  const [sent, setSent] = useState<{ body: string; key: string } | null>(null);

  const [step, setStep] = useState(0);
  const stepsRef = useRef<HTMLDivElement>(null);
  // Bumped by each move between steps: the effect below then focuses the new step's first field.
  const [moves, setMoves] = useState(0);
  const [visited, setVisited] = useState<ReadonlySet<number>>(new Set([0]));
  const [mode, setMode] = useState<Mode>("form");
  const [formType, setType] = useState<FormType>(transferTo ? "transfer" : "expense");
  const transfer = formType === "transfer";
  // «Категорія» and the sign belong to a transaction; a transfer has neither (FR 28), the category list shows expenses.
  const type = formType === "transfer" ? "expense" : formType;
  const [amount, setAmount] = useState<string | null>(null);
  const [amountTouched, setAmountTouched] = useState(false);
  const [chosen, setChosen] = useState<string | null>(null);
  const [picked, setDate] = useState<string | null>(null);
  const date = picked ?? today ?? "";
  const [counterparty, setCounterparty] = useState("");
  const [categoryId, setCategoryId] = useState("");
  const [description, setDescription] = useState("");
  const [tags, setTags] = useState("");
  const [status, setStatus] = useState<TxStatus>("posted");
  const [toChosen, setToChosen] = useState<string | null>(null);
  const [receivedTyped, setReceived] = useState<string | null>(null);
  const [receivedEdited, setReceivedEdited] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<SaveFailure | null>(null);
  const [partial, setPartial] = useState<Transaction | null>(null);
  // BUD-11@PoC FR 3: saved, and a transaction of the same date, amount and category was there before it.
  const [similar, setSimilar] = useState<Transaction | null>(null);
  const [match, setMatch] = useState<SimilarExpense | null>(null);

  const accounts = choices.accounts.kind === "ready" ? (choices.accounts.items ?? []) : [];
  // The given account, else the first one, until the user picks another (the board shows a filled «Рахунок»).
  const account =
    chosen ?? firstChoice(transferTo ? accounts.filter((a) => a.id !== transferTo) : accounts, accountId);
  const { accountId: chosenAccount, currency } = parseChoice(account);
  // The receiving account: the first one that is not the debit's, until the user picks another (FR 28).
  const toAccount =
    toChosen ?? firstChoice(accounts.filter((a) => a.id !== chosenAccount) as Account[], transferTo);
  const { accountId: toAccountId, currency: toCurrency } = parseChoice(toAccount);
  const crossCurrency = transfer && !!currency && !!toCurrency && currency !== toCurrency;
  const dateOk = today !== null && !!date && date <= today;
  const amountReady = amount !== null && !isZero(amount);

  // FR 36: the rate of the date (`transferQuote`) prefills the credit; the amounts of both sides give the deviation.
  // An answer is kept with the request it belongs to; an answer to another request counts as «loading».
  const rateKey = crossCurrency && dateOk ? `${currency}|${toCurrency}|${date}` : null;
  const [rateAnswer, setRateAnswer] = useState<{ key: string; state: QuoteState } | null>(null);
  const answered = (key: string | null, a: typeof rateAnswer): QuoteState =>
    key === null ? { kind: "idle" } : a?.key === key ? a.state : { kind: "loading" };
  const rateQuote = answered(rateKey, rateAnswer);
  const rate =
    rateQuote.kind === "ready" && rateQuote.quote.status !== "unavailable" ? rateQuote.quote.rate : null;
  // The credit follows the debit at the rate of the date until the user types it themselves.
  const received =
    receivedTyped !== null || receivedEdited
      ? receivedTyped
      : rate && amountReady
        ? receivedAtRate(amount ?? "", rate, currencyPlaces(currency), currencyPlaces(toCurrency))
        : null;
  const receivedReady = received !== null && !isZero(received);
  const devKey =
    rateKey && amountReady && receivedReady ? `${rateKey}|${amount ?? ""}|${received ?? ""}` : null;
  const [devAnswer, setDevAnswer] = useState<{ key: string; state: QuoteState } | null>(null);
  useEffect(() => {
    if (!rateKey) return;
    let live = true;
    void fetchTransferQuote(api, { from: currency, to: toCurrency, date }).then((state) => {
      if (live) setRateAnswer({ key: rateKey, state });
    });
    return () => {
      live = false;
    };
  }, [api, rateKey, currency, toCurrency, date]);
  useEffect(() => {
    if (!devKey) return;
    let live = true;
    void fetchTransferQuote(api, {
      from: currency,
      to: toCurrency,
      date,
      sent: amount ?? "",
      received: received ?? "",
    }).then((state) => {
      if (live) setDevAnswer({ key: devKey, state });
    });
    return () => {
      live = false;
    };
  }, [api, devKey, currency, toCurrency, date, amount, received]);
  const deviationQuote = answered(devKey, devAnswer);
  const quoteLoading = rateQuote.kind === "loading" || deviationQuote.kind === "loading";

  const amountError =
    amountTouched && amount === null
      ? t("newTx.required")
      : amount !== null && isZero(amount)
        ? t("newTx.amount.zero")
        : null;
  const missing: string[] = [];
  if (!amountReady) missing.push(t(transfer ? "newTx.transfer.sent" : "newTx.amount"));
  if (!chosenAccount) missing.push(t(transfer ? "newTx.transfer.from" : "newTx.account"));
  if (transfer && (!toAccountId || toAccountId === chosenAccount)) missing.push(t("newTx.transfer.to"));
  if (crossCurrency && !receivedReady) missing.push(t("newTx.transfer.received"));
  if (!dateOk) missing.push(t("newTx.date"));
  const valid = missing.length === 0;
  // The save waits for the quote: the credit and the warning must not change under a pressed button.
  // A text over its limit stays in its field, which says so; nothing is saved with it (CMP-02@ds FR 15).
  const canSave = valid && description.length <= DESCRIPTION_MAX && !(transfer && quoteLoading);

  // CMP-21@ds FR 6: something differs from what the form opened with (a value put back is not a change).
  const openedAccount = firstChoice(
    transferTo ? accounts.filter((a) => a.id !== transferTo) : accounts,
    accountId,
  );
  const openedToAccount = firstChoice(
    accounts.filter((a) => a.id !== chosenAccount) as Account[],
    transferTo,
  );
  const dirty =
    !partial &&
    !similar &&
    (formType !== (transferTo ? "transfer" : "expense") ||
      amount !== null ||
      (chosen !== null && chosen !== openedAccount) ||
      (transfer && toChosen !== null && toChosen !== openedToAccount) ||
      (picked !== null && picked !== today) ||
      [counterparty, categoryId, description, tags].some((value) => value !== "") ||
      status !== "posted" ||
      (receivedEdited && receivedTyped !== null));
  const guard = useUnsavedGuard(dirty);
  const asking = guard.pending !== null && mode === "form" && !partial && !similar;
  useQuestionFocus(
    asking,
    stepsRef,
    `[data-step="${step}"] :is(input, select, textarea, button):not([disabled])`,
  );
  // A link or «Назад» met a quick «Новий рахунок» / «Нова категорія»: the person stays, nothing is lost.
  useEffect(() => {
    if (mode !== "form" && guard.pending) guard.keep();
  }, [mode, guard]);
  // After «Не зберігати» or «Зберегти» on the way elsewhere the dialog closes once the browser has arrived: the header
  // and the list outlive the address change, and closing earlier would replace the address being travelled to. The
  // close runs from an effect, so it is the arrived screen's `onClose` (and nothing runs once the dialog is gone).
  const [left, setLeft] = useState(false);
  useEffect(() => {
    if (left) onClose();
  }, [left, onClose]);
  const goOn = (waiting: Pending) => {
    if (waiting.navigation)
      window.addEventListener("hashchange", () => setTimeout(() => setLeft(true)), { once: true });
    waiting.go();
  };
  const close = () => guard.request(onClose);

  const go = (next: number) => {
    setMoves((n) => n + 1);
    setStep(next);
    setVisited((v) => new Set([...v, next]));
  };
  // A new step takes the focus to its first field, so focus never stays on a hidden step (as FormDialog does).
  useLayoutEffect(() => {
    if (moves === 0) return;
    const shown = stepsRef.current?.querySelector<HTMLElement>(`[data-step="${step}"]`);
    shown?.querySelector<HTMLElement>("input:not([disabled]), button:not([disabled])")?.focus();
  }, [moves, step]);

  // Another account: the amount keeps its value only in the digits the new currency has (45,50 € → JPY is cleared).
  const changeAccount = (next: string) => {
    setChosen(next);
    setReceivedEdited(false);
    const to = parseChoice(next).currency;
    if (amount === null || !to) return;
    const fitted = fitAmount(amount, currencyPlaces(to));
    setAmount(fitted);
    if (fitted === null) setAmountTouched(true);
  };
  const stepState = (index: number): StepState => {
    if (index === step) return "current";
    if (index === 0) return valid ? "done" : "error";
    if (!valid) return "unavailable";
    return visited.has(index) ? "done" : "available";
  };

  const submit = async () => {
    if (!canSave || busy) return;
    // Pressed in the question: after the save the person goes where they were heading.
    const waiting = guard.pending;
    const finish = () => {
      guard.release();
      if (waiting) goOn(waiting);
      else onClose();
    };
    setBusy(true);
    setFailure(null);
    if (transfer) {
      const input = {
        fromAccountId: chosenAccount,
        fromCurrency: currency,
        toAccountId,
        toCurrency,
        amount: amount ?? "",
        received: crossCurrency ? received : null,
        date,
        counterparty,
        description,
      };
      const body = JSON.stringify(input);
      const key = sent?.body === body ? sent.key : newIdempotencyKey();
      setSent({ body, key });
      const result = await saveTransfer(api, input, key);
      setBusy(false);
      if (result.kind === "failed") {
        setFailure(result.failure);
        return;
      }
      onCreated?.(result.transaction);
      finish();
      return;
    }
    const input = {
      accountId: chosenAccount,
      currency,
      type,
      amount: amount ?? "",
      date,
      counterparty,
      categoryId,
      description,
      tags: tagNames(tags),
      status,
    };
    const body = JSON.stringify(input);
    const key = sent?.body === body ? sent.key : newIdempotencyKey();
    setSent({ body, key });
    // BUD-11@PoC FR 3: asked before the save (so the new one is not its own match); the answer never stops the save.
    const hint = type === "expense" && (await similarExists(api, input));
    setMatch(hint ? await similarExpense(api, input) : null);
    const result = await saveTransaction(api, input, key);
    setBusy(false);
    if (result.kind === "failed") {
      setFailure(result.failure);
      return;
    }
    onCreated?.(result.transaction);
    if (result.kind === "partial" || hint) {
      // There is something to tell about the saved transaction: the person stays on it.
      guard.keep();
      if (result.kind === "partial") setPartial(result.transaction);
      else setSimilar(result.transaction);
    } else finish();
  };

  if (partial) {
    return (
      <Dialog
        open
        onClose={onClose}
        title={t("newTx.title")}
        closeLabel={t("shell.close")}
        actions={[
          { label: t("newTx.done"), onClick: onClose },
          // The text points to the details (S-047), where the category and the tags are changed (#462).
          {
            label: t("newTx.openTransaction"),
            onClick: () => window.location.assign(hrefFor(transactionPath(partial.id))),
            variant: "primary",
          },
        ]}
        error={<ErrorText text={t("newTx.partial")} />}
      />
    );
  }

  if (similar) {
    return (
      <Dialog
        open
        onClose={onClose}
        title={t("newTx.similar")}
        closeLabel={t("shell.close")}
        tone="info"
        icon="info"
        text={t("newTx.similarSaved")}
        actions={[
          {
            label: t("newTx.similarOpenAdded"),
            onClick: () => window.location.assign(hrefFor(transactionPath(similar.id))),
          },
          { label: t("newTx.done"), onClick: onClose, variant: "primary" },
        ]}
      >
        {match ? (
          <SimilarDetail added={similar} match={match} accounts={accounts} groups={choices.groups} />
        ) : null}
      </Dialog>
    );
  }

  if (mode === "account" && today !== null)
    return (
      <QuickAccount
        today={today}
        onCancel={() => setMode("form")}
        onCreated={async (created) => {
          await choices.reloadAccounts();
          const code = created.currencies[0]?.currency;
          if (code) changeAccount(choiceValue(created.id, code));
          setMode("form");
        }}
      />
    );
  if (mode === "category")
    return (
      <QuickCategory
        groups={choices.groups.filter((g) => g.kind === type)}
        onCancel={() => setMode("form")}
        onCreated={async (id) => {
          await choices.reloadCategories();
          setCategoryId(id);
          setMode("form");
        }}
      />
    );

  const actions: DialogAction[] = [{ label: t("newTx.cancel"), onClick: close }];
  if (step > 0) actions.push({ label: t("newTx.back"), onClick: () => go(step - 1) });
  if (step < STEPS.length - 1)
    actions.push({ label: t("newTx.next"), onClick: () => go(step + 1), disabled: !valid });
  actions.push({
    label: t("newTx.submit"),
    busyLabel: t("newTx.submitBusy"),
    onClick: () => void submit(),
    variant: "primary",
    disabled: !canSave,
  });

  const question = asking
    ? unsavedQuestion(t, {
        subject: transfer ? "transfer" : "transaction",
        canSave: valid,
        saveDisabled: !canSave,
        busyLabel: t("newTx.submitBusy"),
        onKeep: guard.keep,
        onDiscard: () => {
          const waiting = guard.pending;
          guard.release();
          guard.keep();
          if (waiting) goOn(waiting);
        },
        onSave: () => void submit(),
      })
    : null;

  return (
    <Dialog
      open
      onClose={asking ? guard.keep : close}
      title={question?.title ?? t(transferTo ? "newTx.transfer.title" : "newTx.title")}
      text={question?.text}
      icon={asking ? "edit" : undefined}
      alert={asking ? true : undefined}
      align="start"
      bar={asking ? "equal" : "form"}
      closeLabel={asking ? undefined : t("shell.close")}
      actions={question?.actions ?? actions}
      busy={busy}
      note={asking || valid ? undefined : t("newTx.missing", { fields: missing.join(", ") })}
      error={
        failure ? (
          <FailureText failure={failure} />
        ) : spaceDay.kind === "error" ? (
          <SpaceFailureText day={spaceDay} />
        ) : undefined
      }
    >
      <div className="newtx" hidden={asking || undefined} inert={asking || undefined}>
        <Stepper
          steps={STEPS.map((s, i) => ({
            label: t(s === "newTx.step.party" ? `${s}.${formType}` : s),
            state: stepState(i),
          }))}
          onSelect={go}
        />
        <div ref={stepsRef} className="ws-form-steps">
          {[0, 1, 2].map((i) => (
            <div
              key={i}
              className="ws-form-step"
              data-step={i}
              inert={i !== step || undefined}
              aria-hidden={i !== step || undefined}
            >
              {i === 0 ? (
                <>
                  <div className="newtx-head">
                    <p className="newtx-hint">{t("newTx.hint.required")}</p>
                    <a
                      className="app-quiet-link"
                      href={hrefFor(IMPORT_WIZARD_PATH)}
                      // With input the navigation itself is held and asked about.
                      onClick={dirty ? undefined : onClose}
                    >
                      {t("action.importStatement")}
                    </a>
                  </div>
                  <Segmented
                    legend={t("newTx.type")}
                    name="newtx-type"
                    value={formType}
                    onChange={(v) => {
                      setType(v);
                      setCategoryId("");
                    }}
                    options={[
                      { value: "expense", label: t("newTx.type.expense") },
                      { value: "income", label: t("newTx.type.income") },
                      { value: "transfer", label: t("newTx.type.transfer") },
                    ]}
                  />
                  <AmountField
                    label={t(transfer ? "newTx.transfer.sent" : "newTx.amount")}
                    required
                    value={amount}
                    currency={currency || "EUR"}
                    hint={t(transfer ? "newTx.transfer.sent.hint" : "newTx.amount.hint")}
                    error={amountError}
                    onChange={(v) => setAmount(v === null ? null : v.replace(/^-/, ""))}
                    onBlur={() => setAmountTouched(true)}
                  />
                  <AccountField
                    label={transfer ? t("newTx.transfer.from") : undefined}
                    state={choices.accounts}
                    value={account}
                    onChange={changeAccount}
                    onCreate={() => setMode("account")}
                  />
                  {transfer ? (
                    <>
                      <AccountField
                        label={t("newTx.transfer.to")}
                        state={choices.accounts}
                        value={toAccount}
                        onChange={(next) => {
                          setToChosen(next);
                          setReceivedEdited(false);
                        }}
                        onCreate={() => setMode("account")}
                        exclude={chosenAccount}
                      />
                      {crossCurrency ? (
                        <TransferReceived
                          received={received}
                          currency={toCurrency}
                          onChange={(v) => {
                            setReceived(v);
                            setReceivedEdited(true);
                          }}
                          rateQuote={rateQuote}
                          deviationQuote={deviationQuote}
                          from={currency}
                          to={toCurrency}
                        />
                      ) : null}
                    </>
                  ) : null}
                  {today === null ? (
                    // ARC-03@PoC FR 7: the field waits for the space's «сьогодні»; no date of another zone in between.
                    <Skeleton variant="block" className="space-today-loading" />
                  ) : (
                    <DateField
                      label={t("newTx.date")}
                      required
                      value={date}
                      onChange={setDate}
                      today={today}
                      max={today}
                      chips={[
                        { label: t("newTx.date.today"), value: today },
                        { label: t("newTx.date.yesterday"), value: yesterday(today) },
                      ]}
                      limitNote={t("newTx.date.limit")}
                    />
                  )}
                </>
              ) : i === 1 ? (
                <>
                  <p className="newtx-hint">{t(`newTx.hint.party.${formType}`)}</p>
                  <CounterpartyField
                    label={t(transfer ? "newTx.counterparty" : `newTx.counterparty.${type}`)}
                    merchants={choices.merchants}
                    kind={transfer ? undefined : type}
                    value={counterparty}
                    onChange={setCounterparty}
                    count={(n) => {
                      const rule = new Intl.PluralRules(formatLocaleOf(locale)).select(n);
                      const form = (COUNT_FORMS as readonly string[]).includes(rule) ? rule : "other";
                      return t(`newTx.counterparty.count.${form}` as MessageKey, { count: n });
                    }}
                  />
                  {transfer ? null : (
                    <CategoryField
                      groups={choices.groups}
                      type={type}
                      value={categoryId}
                      onChange={setCategoryId}
                      onCreate={() => setMode("category")}
                    />
                  )}
                </>
              ) : (
                <>
                  <p className="newtx-hint">{t("newTx.hint.more")}</p>
                  <Field
                    label={t("newTx.description")}
                    value={description}
                    onChange={setDescription}
                    placeholder={t("newTx.description.placeholder")}
                    maxLength={DESCRIPTION_MAX}
                  />
                  {transfer ? null : (
                    <>
                      <Field
                        label={t("newTx.tags")}
                        value={tags}
                        onChange={setTags}
                        placeholder={t("newTx.tags.placeholder")}
                        hint={t("newTx.tags.hint")}
                      />
                      <Segmented
                        legend={t("newTx.status")}
                        visibleLegend
                        name="newtx-status"
                        value={status}
                        onChange={setStatus}
                        options={[
                          { value: "posted", label: t("newTx.status.posted") },
                          { value: "pending", label: t("newTx.status.pending") },
                        ]}
                      />
                    </>
                  )}
                </>
              )}
            </div>
          ))}
        </div>
      </div>
    </Dialog>
  );
}

const yesterday = (iso: string): string =>
  new Date(Date.parse(`${iso}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);

/** CMP-12 Segmented on native radios (arrows move the choice); the legend is hidden where the board shows none. */
function Segmented<V extends string>({
  legend,
  visibleLegend,
  name,
  value,
  onChange,
  options,
}: {
  legend: string;
  visibleLegend?: boolean;
  name: string;
  value: V;
  onChange: (value: V) => void;
  options: readonly { value: V; label: string }[];
}) {
  return (
    <fieldset className="ws-segmented">
      <legend className={visibleLegend ? "ws-segmented-legend" : "ws-visually-hidden"}>{legend}</legend>
      <div className="ws-segmented-options">
        {options.map((o) => (
          <label key={o.value} className="ws-segmented-option">
            <input
              type="radio"
              name={name}
              value={o.value}
              checked={o.value === value}
              onChange={() => onChange(o.value)}
            />
            {o.label}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

function AccountField({
  label,
  exclude,
  state,
  value,
  onChange,
  onCreate,
}: {
  /** «Рахунок» by default; «Рахунок списання» / «Рахунок зарахування» in a transfer. */
  label?: string | undefined;
  /** The account the choice must not offer (the debit account in «Рахунок зарахування»). */
  exclude?: string | undefined;
  state: ReturnType<typeof useFormChoices>["accounts"];
  value: string;
  onChange: (value: string) => void;
  onCreate: () => void;
}) {
  const t = useT();
  const title = label ?? t("newTx.account");
  if (state.kind === "loading")
    return <SearchSelect label={title} required loading groups={[]} value="" onChange={onChange} />;
  const accounts = state.items;
  if (accounts === null || accounts.length === 0) {
    // FR 32, AC17: no account yet (or the list failed) — the explanation and «Новий рахунок» in place of the list.
    return (
      <div className="newtx-noaccount">
        <SearchSelect
          label={title}
          required
          groups={[]}
          value=""
          onChange={onChange}
          placeholder={t("newTx.account.placeholder")}
          hint={accounts === null ? t("newTx.account.loadError") : t("newTx.account.none")}
          disabled
        />
        <Button
          // eslint-disable-next-line no-restricted-syntax -- «plus» is the icon name, not a plan
          icon="plus"
          label={t("select.account.new")}
          onClick={onCreate}
        />
      </div>
    );
  }
  const option = (a: Account, currency: string) => {
    const masked = a.number ? maskedNumber(a.number.last4) : null;
    return {
      value: choiceValue(a.id, currency),
      label:
        masked && a.number ? t("select.account.masked", { name: a.name, last4: a.number.last4 }) : a.name,
      secondary: currency,
    };
  };
  const group = (id: "cash" | "credit"): SearchGroup => ({
    id,
    title: t(id === "cash" ? "accounts.group.cash" : "accounts.group.credit"),
    options: accounts
      .filter((a) => a.group === id && a.id !== exclude)
      .flatMap((a) => a.currencies.map((c) => option(a, c.currency))),
  });
  return (
    <SearchSelect
      label={title}
      required
      groups={[group("cash"), group("credit")]}
      value={value}
      onChange={onChange}
      placeholder={t("newTx.account.placeholder")}
      searchLabel={t("select.account.search")}
      create={{ label: t("select.account.new"), onCreate }}
    />
  );
}

/** FR 30: the space's known counterparties with their number of transactions, and «Додати «…» як нового контрагента». */
export function CounterpartyField({
  merchants,
  value,
  onChange,
  count,
  label,
  kind,
}: {
  merchants: readonly { id: string; name: string; transactionCount: number }[];
  value: string;
  onChange: (value: string) => void;
  count: (n: number) => string;
  /** «Отримувач» of an expense, «Платник» of an income; both where the kind is not one of them. */
  label?: string;
  kind?: "expense" | "income" | undefined;
}) {
  const t = useT();
  const suffix = kind ? (`.${kind}` as const) : "";
  const known = merchants.map((m) => ({
    value: m.name,
    label: m.name,
    secondary: count(m.transactionCount),
    leading: (
      <span className="newtx-initials" aria-hidden="true">
        {merchantInitials(m.name)}
      </span>
    ),
  }));
  const groups: SearchGroup[] = [
    { id: "known", title: t(`newTx.counterparty.known${suffix}`), options: known },
  ];
  if (value && !merchants.some((m) => m.name === value))
    groups.push({ id: "new", title: "", options: [{ value, label: value }] });
  return (
    <SearchSelect
      label={label ?? t("newTx.counterparty")}
      groups={groups}
      value={value}
      onChange={onChange}
      placeholder={t("newTx.counterparty.placeholder")}
      searchLabel={t("newTx.counterparty.search")}
      create={{
        label: (q) => t(`newTx.counterparty.add${suffix}`, { name: q }),
        onCreate: (q) => {
          if (q) onChange(q);
        },
      }}
    />
  );
}

/** FR 31: the categories of the transaction's kind by their groups; «Нова категорія» always last. */
function CategoryField({
  groups,
  type,
  value,
  onChange,
  onCreate,
}: {
  groups: readonly CategoryGroup[];
  type: TxType;
  value: string;
  onChange: (value: string) => void;
  onCreate: () => void;
}) {
  const t = useT();
  const shown = useMemo(
    () =>
      groups
        .filter((g) => g.kind === type)
        .map((g) => ({
          id: g.id,
          title: g.name,
          categories: g.categories
            .filter((c) => !c.hidden)
            .map((c): CategoryChoice => ({ value: c.id, label: c.name, card: cardOf(c) })),
        })),
    [groups, type],
  );
  return (
    <CategorySelect
      label={t("newTx.category")}
      value={value}
      onChange={onChange}
      top={[]}
      groups={shown}
      onCreate={onCreate}
      placeholder={t("transactionRow.uncategorized")}
    />
  );
}

function ErrorText({ text, code }: { text: string; code?: string | undefined }) {
  const t = useT();
  return (
    <p className="newtx-error">
      <strong>{t("field.error.word")}</strong> {text}
      {code ? <span className="newtx-code">{t("newTx.error.code", { code })}</span> : null}
    </p>
  );
}

const FAILURE_TEXT: Record<SaveFailure["kind"], MessageKey> = {
  currency: "newTx.error.currency",
  future: "newTx.error.future",
  closed: "newTx.error.closed",
  rate: "newTx.error.rate",
  other: "newTx.error.save",
};

function FailureText({ failure }: { failure: SaveFailure }) {
  const t = useT();
  return (
    <ErrorText
      text={t(FAILURE_TEXT[failure.kind])}
      code={failure.kind === "other" ? failure.supportId : undefined}
    />
  );
}

/** ARC-03@PoC FR 7: `GET /v1/space` failed, so the form has no «сьогодні»; the reason, its code and a retry. */
function SpaceFailureText({ day }: { day: Extract<SpaceDay, { kind: "error" }> }) {
  const t = useT();
  const reason = failureOf(day.failure);
  return (
    <>
      <ErrorText text={t(reason.key)} code={reason.code} />
      <Link tone="muted" className="app-quiet-link" onClick={day.retry}>
        {t("state.error.retry")}
      </Link>
    </>
  );
}

/** The short form of FR 32 over the transaction form, in the same dialog: type, name, currency, balance today. */
function QuickAccount({
  today,
  onCancel,
  onCreated,
}: {
  today: string;
  onCancel: () => void;
  onCreated: (account: Account) => Promise<void>;
}) {
  const t = useT();
  const api = useAuthApi();
  const [kind, setKind] = useState<AccountKind>("current");
  const [name, setName] = useState("");
  const [currency, setCurrency] = useState("EUR");
  const [balance, setBalance] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ReactNode>(null);
  // One key per content sent, as for the transaction: a retry after a lost answer creates the account once.
  const [sent, setSent] = useState<{ body: string; key: string } | null>(null);
  const missing = [
    !name.trim() && t("newTx.newAccount.name"),
    balance === null && t("newTx.newAccount.balance"),
  ]
    .filter(Boolean)
    .join(", ");

  const save = async () => {
    if (missing || balance === null || busy || name.length > ACCOUNT_NAME_MAX) return;
    setBusy(true);
    setError(null);
    const input = { kind, name, currency, balance, today };
    const body = JSON.stringify(input);
    const key = sent?.body === body ? sent.key : newIdempotencyKey();
    setSent({ body, key });
    const o = await createAccount(api, input, key);
    if (o.ok) {
      await onCreated(o.data);
      return;
    }
    setBusy(false);
    setError(
      <ErrorText text={t("newTx.error.save")} code={o.kind === "problem" ? o.supportId : undefined} />,
    );
  };

  return (
    <GuardedDialog
      unsaved={{
        dirty: name !== "" || balance !== null || kind !== "current" || currency !== "EUR",
        canSave: !missing,
        subject: "account",
        onSave: () => void save(),
      }}
      open
      onClose={onCancel}
      title={t("newTx.newAccount.title")}
      align="start"
      closeLabel={t("shell.close")}
      busy={busy}
      error={error}
      note={missing ? t("newTx.missing", { fields: missing }) : undefined}
      actions={[
        { label: t("newTx.cancel"), onClick: onCancel },
        {
          label: t("newTx.newAccount.submit"),
          onClick: () => void save(),
          variant: "primary",
          disabled: Boolean(missing) || name.length > ACCOUNT_NAME_MAX,
        },
      ]}
    >
      <div className="newtx-step">
        <Select
          label={t("newTx.newAccount.kind")}
          required
          value={kind}
          onChange={(v) => setKind(v as AccountKind)}
          options={ACCOUNT_KINDS.map((k) => ({ value: k, label: t(KIND_LABEL[k]) }))}
        />
        <Field
          label={t("newTx.newAccount.name")}
          required
          value={name}
          onChange={setName}
          placeholder={t("newTx.newAccount.name.placeholder")}
          maxLength={ACCOUNT_NAME_MAX}
        />
        <div className="newtx-pair">
          <AmountField
            label={t(kind === "loan" ? "newTx.newAccount.debt" : "newTx.newAccount.balance")}
            required
            value={balance}
            currency={currency}
            onChange={(v) => setBalance(v)}
          />
          <Select
            label={t("newTx.newAccount.currency")}
            required
            value={currency}
            onChange={setCurrency}
            options={CURRENCIES.map((c) => ({ value: c, label: c }))}
          />
        </div>
      </div>
    </GuardedDialog>
  );
}

const KIND_LABEL: Record<AccountKind, MessageKey> = {
  current: "accounts.kind.current",
  savings: "accounts.kind.savings",
  deposit: "accounts.kind.deposit",
  cash: "accounts.kind.cash",
  "credit-card": "accounts.kind.creditCard",
  loan: "accounts.kind.loan",
};

/** «Нова категорія» (FR 31): a name and a group of the transaction's kind. */
export function QuickCategory({
  groups,
  onCancel,
  onCreated,
}: {
  groups: readonly CategoryGroup[];
  onCancel: () => void;
  onCreated: (id: string) => Promise<void>;
}) {
  const t = useT();
  const api = useAuthApi();
  const [name, setName] = useState("");
  const [groupId, setGroupId] = useState(groups[0]?.id ?? "");
  const [initialGroup] = useState(groupId);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ReactNode>(null);
  const missing = [!name.trim() && t("newTx.newCategory.name"), !groupId && t("newTx.newCategory.group")]
    .filter(Boolean)
    .join(", ");

  const save = async () => {
    if (missing || busy || name.length > CATEGORY_NAME_MAX) return;
    setBusy(true);
    setError(null);
    const o = await createCategory(api, { groupId, name });
    if (o.ok) {
      await onCreated(o.data.id);
      return;
    }
    setBusy(false);
    setError(
      <ErrorText text={t("newTx.error.save")} code={o.kind === "problem" ? o.supportId : undefined} />,
    );
  };

  return (
    <GuardedDialog
      unsaved={{
        dirty: name !== "" || groupId !== initialGroup,
        canSave: !missing,
        subject: "category",
        onSave: () => void save(),
      }}
      open
      onClose={onCancel}
      title={t("newTx.newCategory.title")}
      align="start"
      closeLabel={t("shell.close")}
      busy={busy}
      error={error}
      note={missing ? t("newTx.missing", { fields: missing }) : undefined}
      actions={[
        { label: t("newTx.cancel"), onClick: onCancel },
        {
          label: t("newTx.newCategory.submit"),
          onClick: () => void save(),
          variant: "primary",
          disabled: Boolean(missing) || name.length > CATEGORY_NAME_MAX,
        },
      ]}
    >
      <div className="newtx-step">
        <Field
          label={t("newTx.newCategory.name")}
          required
          value={name}
          onChange={setName}
          maxLength={CATEGORY_NAME_MAX}
        />
        <Select
          label={t("newTx.newCategory.group")}
          required
          value={groupId}
          onChange={setGroupId}
          options={groups.map((g) => ({ value: g.id, label: g.name }))}
        />
      </div>
    </GuardedDialog>
  );
}

/** FR 28, FR 36: «Сума зарахування» with the rate line (or why there is none) and the deviation warning. */
function TransferReceived({
  received,
  currency,
  onChange,
  rateQuote,
  deviationQuote,
  from,
  to,
}: {
  received: string | null;
  currency: string;
  onChange: (value: string | null) => void;
  rateQuote: QuoteState;
  deviationQuote: QuoteState;
  from: string;
  to: string;
}) {
  const { t, locale } = useI18n();
  const rateText = (() => {
    switch (rateQuote.kind) {
      case "loading":
        return t("newTx.transfer.rate.loading");
      case "forbidden":
        return t("newTx.transfer.rate.forbidden");
      case "invalid":
        return t("newTx.transfer.rate.invalid");
      case "failed":
        return t("newTx.transfer.rate.failed");
      case "ready": {
        const q = rateQuote.quote;
        if (q.status === "unavailable" || !q.rate) return t("newTx.transfer.rate.unavailable");
        // VAL-05@accounts FR 9: an average central-bank rate is never called the NBU's.
        const key =
          q.source === "FRANKFURTER"
            ? q.approximate
              ? "newTx.transfer.rate.approximateAverage"
              : "newTx.transfer.rate.readyAverage"
            : q.approximate
              ? "newTx.transfer.rate.approximate"
              : "newTx.transfer.rate.ready";
        return t(key, {
          date: q.rateDate ?? q.date,
          from,
          to,
          rate: q.rate,
        });
      }
      default:
        return null;
    }
  })();
  const deviation = deviationQuote.kind === "ready" ? deviationQuote.quote.deviation : null;
  const average = deviationQuote.kind === "ready" && deviationQuote.quote.source === "FRANKFURTER";
  return (
    <>
      <AmountField
        label={t("newTx.transfer.received")}
        required
        value={received}
        currency={currency}
        hint={t("newTx.transfer.received.hint")}
        onChange={(v) => onChange(v === null ? null : v.replace(/^-/, ""))}
      />
      {rateText ? (
        <p className="newtx-rate" role="status">
          {rateText}
        </p>
      ) : null}
      {deviation?.exceeds ? (
        <p className="newtx-warning" role="status">
          {t(average ? "newTx.transfer.deviationAverage" : "newTx.transfer.deviation", {
            percent: formatNumber(locale, deviation.percent),
            threshold: formatNumber(locale, deviation.thresholdPercent),
          })}
        </p>
      ) : null}
    </>
  );
}

/** Guide 9.5, 10.3: the expense just added and the earlier one like it, with the same fields, to compare. */
function SimilarDetail({
  added,
  match: { item, more },
  accounts,
  groups,
}: {
  added: Transaction;
  match: SimilarExpense;
  accounts: readonly Account[];
  groups: readonly CategoryGroup[];
}) {
  const { t, locale } = useI18n();
  // The check matches by category, so both have the earlier one's; the saved answer may not carry it yet.
  const category = groups.flatMap((g) => g.categories).find((c) => c.id === item.categoryId);
  const block = (tx: Transaction | SimilarExpense["item"], label: string, extra?: ReactNode) => {
    const name =
      ["merchantName" in tx ? tx.merchantName : null, tx.counterparty, tx.description].find((text) =>
        text?.trim(),
      ) ??
      category?.name ??
      t("accountCard.tx.noCounterparty");
    const account = accounts.find((a) => a.id === tx.accountId);
    return (
      <div className="ws-card newtx-similar" role="group" aria-label={label}>
        <small className="ws-muted">{label}</small>
        <Link href={hrefFor(transactionPath(tx.id))}>{name}</Link>
        <span>
          {[
            formatMoney(locale, tx.amount.amount, tx.amount.currency),
            formatDate(locale, tx.date),
            account?.number
              ? t("select.account.masked", { name: account.name, last4: account.number.last4 })
              : account?.name,
          ]
            .filter(Boolean)
            .join(" · ")}
        </span>
        {extra}
      </div>
    );
  };
  return (
    <div className="newtx-similar-pair">
      {block(added, t("newTx.similarAdded"))}
      {block(
        item,
        t("newTx.similarEarlier"),
        more > 0 ? <span className="ws-muted">{counted(t, locale, "newTx.similarMore", more)}</span> : null,
      )}
    </div>
  );
}
