import {
  useEffect,
  useId,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
  type ClipboardEvent,
} from "react";
import { newIdempotencyKey, type operations } from "@willowsum/api-contract";
import { useI18n, type Locale, type MessageKey } from "@willowsum/i18n";
import {
  amountErrorText,
  Button,
  DateField,
  FormFooter,
  Icon,
  oneLine,
  readAmountText,
  RefusedDates,
  RequiredHint,
  SearchSelect,
  Select,
  selectVariant,
  Skeleton,
  type SelectOption,
  UnsavedDialog,
  useAmountPaste,
  useRefusedDates,
} from "@willowsum/ui";
import { outcome, useAuthApi, type Outcome } from "../auth/api.ts";
import { failureOf } from "../auth/failure.ts";
import { AppLayout } from "../pages/AppLayout.tsx";
import { ChildHeader } from "../pages/SectionPage.tsx";
import { RECURRING, type ChildDef } from "../routing/routes.ts";
import { hrefFor } from "../routing/useHashPath.ts";
import { useUnsavedGuard } from "../routing/useUnsavedGuard.ts";
import { useDocumentTitle } from "../useDocumentTitle.ts";
import { FIELD_LABELS, SavedField, savedText, type SavedKey } from "./conflict.tsx";
import { FREQUENCIES, loadFormChoices, useLoad, type FormChoices, type Frequency } from "./data.ts";
import { FREQUENCY_KEYS } from "./format.ts";
import { LoadError } from "./LoadError.tsx";
import { WithSpaceToday } from "../space/today.tsx";

/**
 * BUD-07@PoC FR 6, S-141 «Додати вручну»: name, amount, frequency, anchor date, category, account, end date, type,
 * «Підписка» and «Змінна сума». The canvas has no board for this form (PR body, owner question): it follows the
 * fields of the payment details (PocPlanRecurringPayment) and the minimal fields of the sign-in cards (CMP-02).
 * «Змінити платіж» (FR 23) is the same form.
 */
type Body = operations["createRecurringPayment"]["requestBody"]["content"]["application/json"];
/** The fields of a `PATCH`; `version` is added by the page that read the payment. */
export type Changes = Partial<Body>;
type Field = "name" | "amount" | "currency" | "anchorDate" | "endDate" | "categoryId" | "accountId";
type Errors = Partial<Record<Field, MessageKey | undefined>>;

const NAME_MAX = 60;
const AMOUNT = /^\d{1,13}([.,]\d{1,2})?$/;
const CURRENCY = /^[A-Z]{3}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

const ISSUE_KEYS: Readonly<Record<string, MessageKey>> = {
  name: "recurring.form.error.name",
  amount: "recurring.form.error.amount",
  frequency: "recurring.form.error.date",
  anchorDate: "recurring.form.error.date",
  endDate: "recurring.form.error.endDate",
  categoryId: "recurring.form.error.category",
  accountId: "recurring.form.error.account",
};

export interface Values {
  name: string;
  amount: string;
  currency: string;
  frequency: Frequency;
  anchorDate: string;
  type: "expense" | "income";
  categoryId: string;
  accountId: string;
  endDate: string;
  subscription: boolean;
  variable: boolean;
}

/**
 * «Сума» as the API takes it, or null: «12,50», and also with the sign, code or word of the chosen currency
 * («12,50 €», CMP-02@ds FR 11). Another currency is not taken.
 */
function amountOf(v: Values, locale: Locale): string | null {
  const plain = v.amount.replace(/\s/g, "");
  if (AMOUNT.test(plain)) return /^[0.,]+$/.test(plain) ? null : plain.replace(",", ".");
  // A bare number the field's own rule refused («1.250») is not read a second way.
  if (/^[\d.,]+$/.test(plain) || !CURRENCY.test(v.currency)) return null;
  const { value } = readAmountText(v.amount, locale, 2, v.currency);
  return value !== null && AMOUNT.test(value) && !/^[0.]+$/.test(value) ? value : null;
}

function check(v: Values, locale: Locale): Errors {
  const e: Errors = {};
  const name = v.name.trim();
  if (name.length === 0) e.name = "recurring.form.error.nameEmpty";
  else if ([...name].length > NAME_MAX) e.name = "recurring.form.error.name";
  if (amountOf(v, locale) === null) e.amount = "recurring.form.error.amount";
  if (!CURRENCY.test(v.currency)) e.currency = "recurring.form.error.currency";
  if (!DATE.test(v.anchorDate)) e.anchorDate = "recurring.form.error.date";
  if (v.endDate !== "" && (!DATE.test(v.endDate) || v.endDate < v.anchorDate))
    e.endDate = "recurring.form.error.endDate";
  return e;
}

/** «Додати вручну» sends the whole payment. */
function bodyOf(v: Values, locale: Locale): Required<Body> {
  return {
    name: v.name.trim(),
    amount: { amount: amountOf(v, locale) ?? "", currency: v.currency },
    frequency: v.frequency,
    anchorDate: v.anchorDate,
    type: v.type,
    categoryId: v.categoryId || null,
    accountId: v.accountId || null,
    endDate: v.endDate || null,
    subscription: v.subscription,
    variable: v.variable,
  };
}

export function NewRecurringPaymentPage({ child, today }: { child: ChildDef; today?: string }) {
  const { t } = useI18n();
  const title = t(child.title);
  useDocumentTitle(title);
  const { result, reload } = useLoad(loadFormChoices);
  return (
    <AppLayout sectionId={RECURRING.sectionId} pageId={RECURRING.id}>
      <ChildHeader child={child} title={title} />
      <section className="ws-card rec-card rec-form-card">
        {result.state === "ready" ? (
          // ARC-03@PoC FR 7: the anchor date starts on the space's «сьогодні».
          <WithSpaceToday today={today}>
            {(day) => <NewPaymentForm today={day} choices={result.data} />}
          </WithSpaceToday>
        ) : result.state === "error" ? (
          <LoadError failure={result.failure} onRetry={reload} />
        ) : (
          <Skeleton variant="text" lines={6} />
        )}
      </section>
    </AppLayout>
  );
}

function NewPaymentForm({ today, choices }: { today: string; choices: FormChoices }) {
  const api = useAuthApi();
  // The same request keeps its key on a retry (ARC-07 FR 4); a changed request takes a new one.
  const sent = useRef<{ body: string; key: string } | null>(null);
  const start = (): Values => ({
    name: "",
    amount: "",
    currency: "EUR",
    frequency: "month",
    anchorDate: today,
    type: "expense",
    categoryId: "",
    accountId: "",
    endDate: "",
    subscription: false,
    variable: false,
  });
  const send = (body: Changes) => {
    const text = JSON.stringify(body);
    if (sent.current?.body !== text) sent.current = { body: text, key: newIdempotencyKey() };
    return outcome(
      api.POST("/v1/recurring/payments", {
        params: { header: { "Idempotency-Key": sent.current.key } },
        body: body as Body,
      }),
    );
  };
  return (
    <PaymentForm
      today={today}
      choices={choices}
      start={start}
      send={send}
      onSaved={() => window.location.assign(hrefFor(RECURRING.path))}
    />
  );
}

/** A decimal string without the zeros that change nothing: «042.50» and «42.5» are one amount. */
const canonical = (amount: string): string =>
  amount
    .replace(/^0+(?=\d)/, "")
    .replace(/(\.\d*?)0+$/, "$1")
    .replace(/\.$/, "");

/** Whether «Сума» or «Валюта» names another money than the one the form opened with. */
function amountChanged(initial: Values, v: Values, locale: Locale): boolean {
  if (v.currency !== initial.currency) return true;
  if (v.amount === initial.amount) return false;
  const now = amountOf(v, locale);
  const before = amountOf(initial, locale);
  return now === null || before === null || canonical(now) !== canonical(before);
}

/** BUD-07@PoC FR 23: only what differs from the values the form opened with is sent. */
function changesOf(initial: Values, v: Values, locale: Locale): Changes {
  const all = bodyOf(v, locale);
  const out: Changes = {};
  if (v.name.trim() !== initial.name.trim()) out.name = all.name;
  if (amountChanged(initial, v, locale)) out.amount = all.amount;
  if (v.frequency !== initial.frequency) out.frequency = all.frequency;
  if (v.anchorDate !== initial.anchorDate) out.anchorDate = all.anchorDate;
  if (v.type !== initial.type) out.type = all.type;
  if (v.categoryId !== initial.categoryId) out.categoryId = all.categoryId;
  if (v.accountId !== initial.accountId) out.accountId = all.accountId;
  if (v.endDate !== initial.endDate) out.endDate = all.endDate;
  if (v.subscription !== initial.subscription) out.subscription = all.subscription;
  if (v.variable !== initial.variable) out.variable = all.variable;
  return out;
}

/** An edit checks only what it sends: a value kept from the past never blocks another field. */
function ofChanges(found: Errors, changes: Changes): Errors {
  const out: Errors = {};
  const sent = (field: Field): boolean => {
    if (field === "currency") return "amount" in changes;
    if (field === "endDate") return "endDate" in changes || "anchorDate" in changes;
    return field in changes;
  };
  for (const [field, key] of Object.entries(found) as [Field, MessageKey][])
    if (sent(field)) out[field] = key;
  return out;
}

/** What another window saved (`next`), with the person's own unsaved changes kept on top of it. */
function keepChanges(initial: Values, v: Values, next: Values, locale: Locale): Values {
  const changes = changesOf(initial, v, locale);
  const out: Record<string, unknown> = { ...next };
  for (const key of Object.keys(changes) as (keyof Values)[]) out[key] = v[key];
  if ("amount" in changes) {
    out["amount"] = v.amount;
    out["currency"] = v.currency;
  }
  return out as unknown as Values;
}

export type SaveFailure = Exclude<Outcome<unknown>, { ok: true }>;

export function PaymentForm({
  today,
  choices,
  start,
  send,
  onSaved,
  edit,
}: {
  today: string;
  choices: FormChoices;
  /** The values the form opens with. */
  start: () => Values;
  /** Saves: the whole payment for a new one, the changed fields for an edit. */
  send: (body: Changes) => Promise<Outcome<unknown>>;
  /** After «Зберегти»; `changed` is false when there was nothing to send. */
  onSaved: (changed: boolean, name: string) => void;
  /** BUD-07@PoC FR 23: an edit of a saved payment. */
  edit?: {
    /** The payment as it is now, after a version conflict. */
    reread: () => Promise<Values | SaveFailure>;
  };
}) {
  const { t, locale } = useI18n();
  const [initial, setInitial] = useState<Values>(start);
  const [v, setV] = useState<Values>(initial);
  // CMP-21@ds FR 6: asked before leaving only while some value differs from the one the form opened with.
  const changes = edit ? changesOf(initial, v, locale) : null;
  const dirty = changes
    ? Object.keys(changes).length > 0
    : (Object.keys(initial) as (keyof Values)[]).some((k) => v[k] !== initial[k]);
  const guard = useUnsavedGuard(dirty);
  const [askFailed, setAskFailed] = useState(false);
  // The fields the person has left: only those say what is wrong with them.
  const [touched, setTouched] = useState<ReadonlySet<Field>>(() => new Set());
  const [refused, setRefused] = useState<Errors>({});
  const [failure, setFailure] = useState<{ key: MessageKey; code?: string | undefined } | null>(null);
  const [saving, setSaving] = useState(false);
  // FR 23: another window saved first (409 VERSION_CONFLICT); «Оновити» reads the payment again.
  const [conflict, setConflict] = useState(false);
  const [reading, setReading] = useState(false);
  const [readFailed, setReadFailed] = useState<MessageKey | null>(null);
  const [refreshed, setRefreshed] = useState(false);
  // After a conflict: the fields changed both here and elsewhere, and those changed only elsewhere.
  const [both, setBoth] = useState<readonly SavedKey[]>([]);
  const [elsewhere, setElsewhere] = useState<readonly SavedKey[]>([]);
  const refreshedRef = useRef<HTMLParagraphElement>(null);
  const formRef = useRef<HTMLFormElement>(null);
  // Set by a server refusal: the focus moves once the render that marks the fields is done.
  const focusRefused = useRef(false);
  useEffect(() => {
    if (!focusRefused.current) return;
    focusRefused.current = false;
    formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
  }, [refused]);
  const hintId = useId();
  // BUD-07 FR 22: only a hint; it never blocks saving and changes no calculation.
  const loanHint = [...choices.accounts.values()].some((a) => a.loanPayment);

  const set = <K extends keyof Values>(k: K, value: Values[K]) => {
    setV((old) => ({ ...old, [k]: value }));
    // The server's word about a value goes with the value.
    setRefused((old) => ({ ...old, [k]: undefined }));
  };
  const leave = (field: Field) => () => setTouched((old) => new Set([...old, field]));
  // An edit says and blocks only what it sends.
  const found = changes ? ofChanges(check(v, locale), changes) : check(v, locale);
  const errorOf = (field: Field): MessageKey | undefined =>
    refused[field] ?? (touched.has(field) ? found[field] : undefined);
  const currencyKnown = CURRENCY.test(v.currency);
  // The amount as the form itself reads it, never grouped: «1250.00» in English, «1250,00» in Ukrainian.
  const amountPaste = useAmountPaste(currencyKnown ? v.currency : null, 2, (x, value) =>
    set("amount", value === null ? x : locale === "uk" ? value.replace(".", ",") : value),
  );
  // Without a currency nothing is taken: hryvnias would be saved as the euros chosen later. Two cells stay apart.
  const pasteUnread = (e: ClipboardEvent<HTMLInputElement>) => {
    const pasted = e.clipboardData.getData("text");
    if (oneLine(pasted) === pasted.trim()) return;
    e.preventDefault();
    set("amount", oneLine(pasted));
  };
  // What is not a number is said as `AmountField` says it; an empty or zero amount keeps the form's own words.
  const amountProblem = () => {
    const currency = CURRENCY.test(v.currency) ? v.currency : null;
    const { problem } = readAmountText(v.amount, locale, 2, currency);
    return problem === "invalid" || problem === "currency"
      ? amountErrorText(t, locale, 2, currency, problem)
      : undefined;
  };
  // What the payment already has stays offered and chosen, though it is hidden, closed or not in the lists.
  const accounts = [...choices.accounts.values()].filter((a) => a.selectable || a.id === initial.accountId);
  const unknownAccount = initial.accountId !== "" && !choices.accounts.has(initial.accountId);
  const ownType = v.type === initial.type;
  const categories = [...choices.categories.values()].filter(
    (c) => (c.kind === v.type && !c.hidden) || (ownType && c.id === initial.categoryId),
  );
  const unknownCategory = ownType && initial.categoryId !== "" && !choices.categories.has(initial.categoryId);

  const dates = useRefusedDates();
  // What keeps «Зберегти» inactive, by name: empty required fields to fill, wrong values to correct.
  const required: readonly (readonly [Field, MessageKey])[] = [
    ["name", "recurring.form.name"],
    ["amount", "recurring.form.amount"],
    ["currency", "recurring.form.currency"],
    ["anchorDate", "recurring.form.anchorDate"],
    ["endDate", "recurring.form.endDate"],
  ];
  const named = (empty: boolean) =>
    required
      .filter(([field]) => found[field] && (v[field].trim() === "") === empty)
      .map(([, label]) => t(label))
      .join(t("dialog.form.listSeparator"));
  const toFill = named(true);
  const toFix = named(false);
  const valid = Object.keys(found).length === 0;
  const reason = valid
    ? undefined
    : toFill && toFix
      ? t("dialog.form.reason.both", { empty: toFill, invalid: toFix })
      : toFill
        ? t("newTx.missing", { fields: toFill })
        : t("dialog.form.reason.fix", { fields: toFix });

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (saving || !valid) return;
    const nothing = changes !== null && !dirty;
    if (!nothing && !(await persist())) return;
    guard.release();
    onSaved(!nothing, v.name.trim());
  };

  const persist = async (): Promise<boolean> => {
    // A date field shows a text it did not take: its own message is there, and nothing is saved under it.
    if (dates.held()) {
      focusFirstInvalid(formRef.current);
      return false;
    }
    setRefused({});
    setFailure(null);
    setRefreshed(false);
    setSaving(true);
    const o = await send(changes ?? bodyOf(v, locale));
    setSaving(false);
    if (o.ok) return true;
    if (edit && o.kind === "problem" && o.problem.code === "VERSION_CONFLICT") {
      setReadFailed(null);
      setConflict(true);
      return false;
    }
    if (o.kind === "problem" && o.problem.code === "VALIDATION_FAILED" && o.problem.errors?.length) {
      const fromServer: Errors = {};
      for (const issue of o.problem.errors) {
        const key = ISSUE_KEYS[issue.path];
        if (key && issue.path !== "frequency") fromServer[issue.path as Field] = key;
      }
      if (Object.keys(fromServer).length > 0) {
        focusRefused.current = true;
        setRefused(fromServer);
        return false;
      }
    }
    const f = failureOf(o);
    setFailure({ key: f.key, code: f.code });
    return false;
  };

  const refresh = async () => {
    if (!edit) return;
    setReading(true);
    setReadFailed(null);
    const next = await edit.reread();
    setReading(false);
    if ("ok" in next) return setReadFailed(failureOf(next).key);
    const keysOf = (from: Values, to: Values) => Object.keys(changesOf(from, to, locale)) as SavedKey[];
    const mine = keysOf(initial, v);
    const theirs = keysOf(initial, next);
    const differ = keysOf(next, v);
    // A choice left open by an earlier conflict stays open.
    setBoth(mine.filter((k) => differ.includes(k) && (theirs.includes(k) || both.includes(k))));
    setElsewhere(theirs.filter((k) => !mine.includes(k)));
    setV(keepChanges(initial, v, next, locale));
    setInitial(next);
    setRefused({});
    setConflict(false);
    setRefreshed(true);
    // The button that had the focus is gone.
    queueMicrotask(() => refreshedRef.current?.focus());
  };

  /** The saved value of a field to choose over the typed one, as words; null when there is nothing to choose. */
  const savedOf = (k: SavedKey): string | null =>
    changes && both.includes(k) && k in changes
      ? savedText(t, locale, k, initial, amountOf(initial, locale), choices)
      : null;
  const take = (k: SavedKey) => {
    if (k === "amount") amountPaste.clear();
    setV((old) => ({
      ...old,
      // «Сума» with «Валюта»; a category goes with its type.
      ...(k === "amount"
        ? { amount: initial.amount, currency: initial.currency }
        : k === "type"
          ? { type: initial.type, categoryId: initial.categoryId }
          : { [k]: initial[k] }),
    }));
    setRefused({});
    // The button that had the focus is gone.
    const box = formRef.current?.querySelector(`[data-field="${k}"]`);
    queueMicrotask(() =>
      (
        box?.querySelector<HTMLElement>("input:checked") ??
        box?.querySelector<HTMLElement>("input, select, button")
      )?.focus(),
    );
  };

  return (
    <form
      ref={formRef}
      className="auth-form rec-form"
      noValidate
      aria-describedby={loanHint ? hintId : undefined}
      onSubmit={(e) => void submit(e)}
    >
      <RequiredHint />
      <SavedField field="name" saved={savedOf("name")} onTake={take}>
        <Text
          label={t("recurring.form.name")}
          required
          value={v.name}
          onChange={(x) => set("name", x)}
          onBlur={leave("name")}
          error={errorOf("name")}
          maxLength={NAME_MAX}
        />
      </SavedField>
      <SavedField field="amount" saved={savedOf("amount")} onTake={take}>
        <div className="rec-form-row">
          <Text
            label={t("recurring.form.amount")}
            required
            inputMode="decimal"
            value={v.amount}
            onChange={(x) => {
              amountPaste.clear();
              set("amount", x);
            }}
            onBlur={leave("amount")}
            onPaste={currencyKnown ? amountPaste.onPaste : pasteUnread}
            note={amountPaste.note}
            error={errorOf("amount")}
            errorText={amountPaste.error ?? (errorOf("amount") ? amountProblem() : undefined)}
          />
          <Text
            label={t("recurring.form.currency")}
            required
            value={v.currency}
            onChange={(x) => {
              amountPaste.clear();
              set("currency", x.toUpperCase());
            }}
            onBlur={leave("currency")}
            error={errorOf("currency")}
            maxLength={3}
          />
        </div>
      </SavedField>
      <SavedField field="type" saved={savedOf("type")} onTake={take}>
        <fieldset className="rec-fieldset">
          <legend className="auth-label">{t("recurring.form.type")}</legend>
          <div className="rec-choice-row">
            {(["expense", "income"] as const).map((type) => (
              <label key={type} className="rec-choice">
                <input
                  type="radio"
                  name="rec-type"
                  checked={v.type === type}
                  onChange={() =>
                    setV((old) => ({
                      ...old,
                      type,
                      categoryId: type === initial.type ? initial.categoryId : "",
                    }))
                  }
                />
                <span>
                  {t(type === "expense" ? "recurring.form.type.expense" : "recurring.form.type.income")}
                </span>
              </label>
            ))}
          </div>
        </fieldset>
      </SavedField>
      <div className="rec-form-row">
        <SavedField field="frequency" saved={savedOf("frequency")} onTake={take}>
          <Choice
            label={t("recurring.form.frequency")}
            required
            value={v.frequency}
            onChange={(x) => set("frequency", x as Frequency)}
            options={FREQUENCIES.map((f) => ({ value: f, label: t(FREQUENCY_KEYS[f]) }))}
          />
        </SavedField>
        <SavedField field="anchorDate" saved={savedOf("anchorDate")} onTake={take}>
          <RefusedDates.Provider value={dates.report}>
            <DateField
              label={t("recurring.form.anchorDate")}
              required
              today={today}
              value={v.anchorDate}
              onChange={(x) => set("anchorDate", x)}
              error={refused.anchorDate ? t(refused.anchorDate) : undefined}
              hint={t("recurring.form.anchorHint")}
            />
          </RefusedDates.Provider>
        </SavedField>
      </div>
      <SavedField field="categoryId" saved={savedOf("categoryId")} onTake={take}>
        <Choice
          label={t("recurring.form.category")}
          value={v.categoryId}
          onChange={(x) => set("categoryId", x)}
          error={refused.categoryId}
          none={t("recurring.noCategory")}
          options={[
            ...(unknownCategory
              ? [{ value: initial.categoryId, label: t("recurring.edit.category.current") }]
              : []),
            ...categories.map((c) => ({ value: c.id, label: c.name })),
          ]}
        />
      </SavedField>
      <SavedField field="accountId" saved={savedOf("accountId")} onTake={take}>
        <Choice
          label={t("recurring.form.account")}
          value={v.accountId}
          onChange={(x) => {
            // Back to the payment's own account: its own currency, not the account's.
            const currency =
              x !== "" && x === initial.accountId ? initial.currency : choices.accounts.get(x)?.currency;
            if (currency) amountPaste.clear();
            setV((old) => ({ ...old, accountId: x, ...(currency ? { currency } : {}) }));
            setRefused((old) => ({ ...old, accountId: undefined }));
          }}
          error={refused.accountId}
          none={t("recurring.noAccount")}
          options={[
            ...(unknownAccount
              ? [{ value: initial.accountId, label: t("recurring.edit.account.current") }]
              : []),
            ...accounts.map((a) => ({ value: a.id, label: a.label })),
          ]}
        />
      </SavedField>
      <SavedField field="endDate" saved={savedOf("endDate")} onTake={take}>
        <RefusedDates.Provider value={dates.report}>
          <DateField
            label={t("recurring.form.endDate")}
            today={today}
            value={v.endDate}
            onChange={(x) => set("endDate", x)}
            // A date is committed on leaving the field or picking a day, so a wrong one is said then.
            error={v.endDate && found.endDate ? t(found.endDate) : refused.endDate && t(refused.endDate)}
            hint={t("recurring.form.endHint")}
          />
        </RefusedDates.Provider>
      </SavedField>
      <div className="rec-choice-row">
        <SavedField field="subscription" saved={savedOf("subscription")} onTake={take}>
          <label className="rec-choice">
            <input
              type="checkbox"
              checked={v.subscription}
              onChange={(e) => set("subscription", e.target.checked)}
            />
            <span>{t("recurring.form.subscription")}</span>
          </label>
        </SavedField>
        <SavedField field="variable" saved={savedOf("variable")} onTake={take}>
          <label className="rec-choice">
            <input type="checkbox" checked={v.variable} onChange={(e) => set("variable", e.target.checked)} />
            <span>{t("recurring.form.variable")}</span>
          </label>
        </SavedField>
      </div>
      {loanHint ? (
        <p className="rec-loan-hint" id={hintId} role="note">
          <Icon name="info" size={16} />
          <span>{t("recurring.form.loanHint")}</span>
        </p>
      ) : null}
      {edit ? (
        <>
          <p className="ws-muted rec-form-note">{t("recurring.edit.note")}</p>
          <p className="rec-form-note rec-form-refreshed" role="status" ref={refreshedRef} tabIndex={-1}>
            {refreshed
              ? [
                  t("recurring.edit.refreshed"),
                  ...(elsewhere.length > 0
                    ? [
                        t("recurring.edit.refreshed.elsewhere", {
                          fields: elsewhere.map((k) => t(FIELD_LABELS[k])).join(", "),
                        }),
                      ]
                    : []),
                ].join(" ")
              : null}
          </p>
        </>
      ) : null}
      {conflict ? (
        <div className="rec-form-conflict" role="alert">
          <p className="auth-field-error">
            <Icon name="warning" size={16} />
            <span>
              <b>{t("field.error.word")}</b> {t("recurring.edit.conflict")}
              {readFailed ? ` ${t("recurring.edit.refreshFailed")} ${t(readFailed)}` : ""}
            </span>
          </p>
          <Button label={t("recurring.edit.refresh")} disabled={reading} onClick={() => void refresh()} />
        </div>
      ) : null}
      {failure ? (
        <p className="auth-field-error" role="alert">
          <Icon name="warning" size={16} />
          <span>
            <b>{t("field.error.word")}</b> {t("recurring.form.error.save")} {t(failure.key)}
            {failure.code ? ` ${t("recurring.error.code", { code: failure.code })}` : ""}
          </span>
        </p>
      ) : null}
      <FormFooter
        busy={saving}
        note={reason ?? (dates.any ? t("date.blocked") : undefined)}
        actions={[
          {
            label: t("recurring.form.cancel"),
            variant: "quiet",
            onClick: () => window.location.assign(hrefFor(RECURRING.path)),
          },
          {
            label: t("recurring.form.save"),
            variant: "primary",
            submit: true,
            disabled: !valid || dates.any,
            onClick: () => {},
          },
        ]}
      />
      <UnsavedDialog
        open={guard.pending !== null}
        subject="recurringPayment"
        canSave={valid && !dates.any}
        busy={saving}
        busyLabel={t("recurring.form.save")}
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
    </form>
  );
}

function focusFirstInvalid(form: HTMLFormElement | null): void {
  // After the render that marks the fields.
  queueMicrotask(() => form?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus());
}

interface FrameProps {
  readonly label: string;
  readonly required?: boolean | undefined;
  readonly error?: MessageKey | undefined;
  /** An error already in words; it takes the place of `error`. */
  readonly errorText?: string | undefined;
  /** A short line under the field, said politely: what it took from a pasted text. */
  readonly pasted?: string | null | undefined;
  readonly hint?: string | undefined;
  readonly children: (ids: { id: string; describedBy: string | undefined; invalid: boolean }) => ReactNode;
}

/** Label above, the error with «Помилка» in place of the hint, the required mark in words too (CMP-02, as auth). */
function Frame({ label, required, error, errorText, pasted, hint, children }: FrameProps) {
  const { t } = useI18n();
  const id = useId();
  const noteId = `${id}-note`;
  const pastedId = `${id}-pasted`;
  const shown = errorText ?? (error ? t(error) : undefined);
  const note = shown ? (
    <span className="auth-field-error" id={noteId}>
      <Icon name="warning" size={16} />
      <span>
        <b>{t("field.error.word")}</b> {shown}
      </span>
    </span>
  ) : hint ? (
    <span className="auth-hint" id={noteId}>
      {hint}
    </span>
  ) : null;
  return (
    <div className="auth-field">
      <label className="auth-label" htmlFor={id}>
        {label}
        {required ? (
          <>
            <span className="auth-required" aria-hidden="true">
              {" *"}
            </span>
            <span className="ws-visually-hidden">{`, ${t("recurring.form.required")}`}</span>
          </>
        ) : null}
      </label>
      {children({
        id,
        describedBy: [note && noteId, pasted && pastedId].filter(Boolean).join(" ") || undefined,
        invalid: Boolean(shown),
      })}
      {note}
      {pasted === undefined ? null : (
        <span className="auth-hint" id={pastedId} aria-live="polite">
          {pasted}
        </span>
      )}
    </div>
  );
}

function Text({
  label,
  required,
  value,
  onChange,
  onBlur,
  error,
  errorText,
  onPaste,
  note,
  hint,
  inputMode,
  maxLength,
}: {
  label: string;
  required?: boolean;
  value: string;
  onChange: (value: string) => void;
  onBlur: () => void;
  error?: MessageKey | undefined;
  errorText?: string | undefined;
  onPaste?: (e: ClipboardEvent<HTMLInputElement>) => void;
  note?: string | null;
  hint?: string;
  inputMode?: "decimal";
  maxLength?: number;
}) {
  return (
    <Frame label={label} required={required} error={error} errorText={errorText} pasted={note} hint={hint}>
      {({ id, describedBy, invalid }) => (
        <input
          id={id}
          className="auth-input"
          type="text"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onPaste={onPaste}
          onBlur={onBlur}
          aria-invalid={invalid || undefined}
          aria-describedby={describedBy}
          aria-required={required || undefined}
          {...(inputMode ? { inputMode } : {})}
          {...(maxLength ? { maxLength } : {})}
          autoComplete="off"
        />
      )}
    </Frame>
  );
}

export function Choice({
  label,
  required,
  value,
  onChange,
  error,
  options,
  none,
}: {
  label: string;
  required?: boolean;
  value: string;
  onChange: (value: string) => void;
  error?: MessageKey | undefined;
  options: readonly SelectOption[];
  /** The choice «nothing» («Без категорії»); left out when one must be taken. */
  none?: string;
}) {
  const { t } = useI18n();
  const shared = { label, required, value, onChange, error: error ? t(error) : undefined };
  // A long list is the «з пошуком» variant (CMP-03 AC4), where «nothing» is a row too, to go back to it.
  return none !== undefined && selectVariant(options.length) === "search" ? (
    <SearchSelect
      {...shared}
      groups={[{ id: "all", title: "", options: [{ value: "", label: none }, ...options] }]}
    />
  ) : (
    <Select {...shared} options={options} {...(none === undefined ? {} : { placeholder: none })} />
  );
}
