import { useCallback, useEffect, useRef, useState } from "react";
import {
  currencySymbolOf,
  formatDate,
  formatMoney,
  formatNumber,
  useI18n,
  type Locale,
  type MessageKey,
} from "@willowsum/i18n";
import { currencyAcceptedBefore, knownCurrencies } from "@willowsum/domain-kernel";
import {
  Banner,
  Button,
  ChangedValue,
  ChoiceCard,
  ChoiceGroup,
  Dialog,
  Icon,
  SearchSelect,
  Skeleton,
  StepMarker,
} from "@willowsum/ui";
import type { Outcome } from "../auth/api.ts";
import type { AccountItem } from "./api.ts";
import {
  CURRENCY_OF_ACCOUNT,
  type CurrencyChoiceInput,
  type CurrencyExample,
  type CurrencyPreview,
  type CurrencyReading,
  type MoneyText,
} from "./accountCurrencyApi.ts";
import "./import.css";

/** What the row says about the currency of its account: the reading, the codes of it and whether it can be changed. */
export interface CurrencyFact {
  readonly reading: CurrencyReading;
  readonly codes: readonly string[];
  /** The currency of the account the person chose as theirs: nothing to choose (FR 7). */
  readonly ofAccount: boolean;
}

/**
 * The fact of «Це мій наявний»: the account's own currencies win over the file's reading; with «+ додати ще валюту»
 * (`added`) the account is read as one in several currencies.
 */
export function accountFact(account: AccountItem, added: readonly string[] = []): CurrencyFact | null {
  const own = account.currencies.map((c) => c.currency);
  if (own.length === 0) return null;
  const codes = [...new Set([...own, ...added])];
  return {
    reading: {
      currency: codes.length === 1 ? codes[0]! : null,
      multiCurrency: codes.length > 1,
      currencyBasis: "account",
      currencyBasisColumn: null,
    },
    codes,
    ofAccount: true,
  };
}

type T = ReturnType<typeof useI18n>["t"];

/** «UAH · одна валюта» / «UAH, EUR · кілька валют» / «Валюту рахунку не визначено». */
function factText(t: T, reading: CurrencyReading, codes: readonly string[]): string {
  if (reading.multiCurrency) return t("importAccounts.cur.several", { currencies: codes.join(", ") });
  return reading.currency
    ? t("importAccounts.cur.one", { currency: reading.currency })
    : t("importAccounts.cur.unknown");
}

/** The ground of the reading in one line; an inference is worded as one, never as certain. */
function groundText(t: T, reading: CurrencyReading, ofAccount = false): string {
  const column = reading.currencyBasisColumn;
  switch (reading.currencyBasis) {
    case "chosen":
      return t("importAccounts.cur.basis.chosen");
    case "column":
      return column
        ? t("importAccounts.cur.basis.column", { column })
        : t("importAccounts.cur.basis.columnUnnamed");
    case "header":
      return column
        ? t("importAccounts.cur.basis.header", { column })
        : t("importAccounts.cur.basis.headerUnnamed");
    case "equal-amounts":
      return t("importAccounts.cur.basis.equal");
    case "account":
      return t(ofAccount ? "importAccounts.cur.basis.ofAccount" : "importAccounts.cur.basis.account");
    default:
      return t("importAccounts.cur.basis.unknown");
  }
}

export function CurrencyLine({
  name,
  fact,
  onChange,
}: {
  name: string;
  fact: CurrencyFact;
  onChange: () => void;
}) {
  const { t } = useI18n();
  const known = fact.reading.multiCurrency || fact.reading.currency !== null;
  return (
    <span className="imp-acc-currency">
      <span className="imp-acc-currency-fact">
        {known ? null : <StepMarker state="error" />}
        <span>{factText(t, fact.reading, fact.codes)}</span>
        {fact.ofAccount ? null : (
          <Button
            size="sm"
            variant="quiet"
            label={t(known ? "importAccounts.cur.change" : "importAccounts.cur.set")}
            ariaLabel={t(known ? "importAccounts.cur.change.label" : "importAccounts.cur.set.label", {
              name,
            })}
            onClick={onChange}
          />
        )}
      </span>
      <span className="imp-note imp-acc-ground">{groundText(t, fact.reading, fact.ofAccount)}</span>
    </span>
  );
}

type Preview =
  | { readonly kind: "none" }
  | { readonly kind: "loading" }
  | { readonly kind: "failed" }
  | { readonly kind: "refused"; readonly issue: string }
  | { readonly kind: "ready"; readonly data: CurrencyPreview };

const issueOf = (o: Outcome<unknown>): string | null =>
  !o.ok && o.kind === "problem" && o.problem.status === 422
    ? (o.problem.errors?.[0]?.issue ?? o.problem.code)
    : null;

const refusalKey = (issue: string): MessageKey =>
  issue === CURRENCY_OF_ACCOUNT ? "importAccounts.cur.refused.account" : "importAccounts.cur.refused.other";

/** The currencies a person can choose for an account: fiat money the product still takes. */
export const SUPPORTED = knownCurrencies()
  .filter((c) => c.kind === "fiat" && currencyAcceptedBefore(c.code) === null)
  .map((c) => c.code);

/** The app's currency input: the `own` codes first, then every other one a person can choose. */
export function currencyGroups(t: T, locale: Locale, own: readonly string[]) {
  const names = new Intl.DisplayNames(locale, { type: "currency" });
  // «₴ · UAH · гривня»; a currency without a sign of its own is not written twice.
  const option = (code: string) => {
    const symbol = currencySymbolOf(locale, code);
    const rest = `${code} · ${names.of(code) ?? code}`;
    return { value: code, label: symbol === code ? rest : `${symbol} · ${rest}` };
  };
  return [
    { id: "own", title: t("importAccounts.cur.group.own"), options: own.map(option) },
    {
      id: "all",
      title: t("importAccounts.cur.group.all"),
      options: SUPPORTED.filter((c) => !own.includes(c)).map(option),
    },
  ];
}

export function CurrencyDialog({
  name,
  fact,
  rowCount,
  fileCurrencies,
  hints = [],
  spaceCurrency,
  onPreview,
  onApply,
  onClose,
}: {
  name: string;
  fact: CurrencyFact;
  /** The transactions of the row; null — not known. */
  rowCount: number | null;
  fileCurrencies: readonly string[];
  /** ENG-05@engine FR 3: codes the column names print while the currency is unknown; offered first, never selected. */
  hints?: readonly string[] | undefined;
  spaceCurrency: string | null;
  onPreview: (choice: CurrencyChoiceInput) => Promise<Outcome<CurrencyPreview>>;
  onApply: (choice: CurrencyChoiceInput) => Promise<Outcome<unknown>>;
  onClose: () => void;
}) {
  const { t, locale } = useI18n();
  // Nothing is preselected: the person says it, the screen never guesses for them.
  const [mode, setMode] = useState<"one" | "several" | null>(null);
  const [currency, setCurrency] = useState("");
  const [preview, setPreview] = useState<Preview>({ kind: "none" });
  const [applying, setApplying] = useState(false);
  const [applyError, setApplyError] = useState<string | null>(null);
  const asked = useRef(0);
  const effectRef = useRef<HTMLDivElement>(null);

  const multiCurrency = mode === "several";
  const complete = mode === "several" || (mode === "one" && currency !== "");
  const choice: CurrencyChoiceInput = { currency: multiCurrency ? null : currency, multiCurrency };

  const load = useCallback(
    async (next: CurrencyChoiceInput) => {
      const round = ++asked.current;
      setApplyError(null);
      setPreview({ kind: "loading" });
      const out = await onPreview(next);
      if (round !== asked.current) return;
      const issue = issueOf(out);
      setPreview(
        out.ok ? { kind: "ready", data: out.data } : issue ? { kind: "refused", issue } : { kind: "failed" },
      );
    },
    [onPreview],
  );
  // `onPreview` is made anew on every render of the step: only the choice starts a new preview.
  const loadRef = useRef(load);
  useEffect(() => {
    loadRef.current = load;
  }, [load]);
  useEffect(() => {
    if (mode === "several") void loadRef.current({ currency: null, multiCurrency: true });
    else if (mode === "one" && currency !== "") void loadRef.current({ currency, multiCurrency: false });
    else {
      asked.current += 1;
    }
  }, [mode, currency]);

  const apply = async () => {
    setApplying(true);
    setApplyError(null);
    const out = await onApply(choice);
    if (out.ok) return onClose();
    setApplying(false);
    const issue = issueOf(out);
    setApplyError(t(issue ? refusalKey(issue) : "importAccounts.cur.applyFailed"));
  };

  // An incomplete choice shows nothing of the one before it.
  const shown: Preview = complete ? preview : { kind: "none" };
  // A code read from a column name is offered only where a person can choose it (not XAU or BTC).
  const named = hints.filter((code) => SUPPORTED.includes(code));
  const own = [...new Set([...named, ...fileCurrencies, ...(spaceCurrency ? [spaceCurrency] : [])])];
  const groups = currencyGroups(t, locale, own);

  return (
    <Dialog
      open
      onClose={onClose}
      title={t("importAccounts.cur.dialog.title", { name })}
      text={`${factText(t, fact.reading, fact.codes)}. ${groundText(t, fact.reading)}.`}
      align="start"
      closeLabel={t("shell.close")}
      busy={applying}
      note={complete ? undefined : t("importAccounts.cur.pick")}
      error={applyError ?? undefined}
      actions={[
        { label: t("importAccounts.cur.dialog.cancel"), onClick: onClose, variant: "secondary" },
        {
          label: t("importAccounts.cur.dialog.apply"),
          busyLabel: t("importAccounts.cur.dialog.applying"),
          variant: "primary",
          disabled: shown.kind !== "ready",
          onClick: () => void apply(),
        },
      ]}
    >
      <div className="imp-cur">
        <ChoiceGroup
          mode="select"
          label={t("importAccounts.cur.dialog.kind")}
          value={mode}
          onChange={(v) => {
            if (!applying) setMode(v as "one" | "several" | null);
          }}
        >
          <ChoiceCard value="one">
            <strong>{t("importAccounts.cur.mode.one")}</strong>
            <span className="imp-note">{t("importAccounts.cur.mode.one.text")}</span>
          </ChoiceCard>
          <ChoiceCard value="several">
            <strong>{t("importAccounts.cur.mode.several")}</strong>
            <span className="imp-note">{t("importAccounts.cur.mode.several.text")}</span>
          </ChoiceCard>
        </ChoiceGroup>
        {mode === "one" ? (
          <SearchSelect
            label={t("importAccounts.cur.select")}
            placeholder={t("importAccounts.cur.select.placeholder")}
            value={currency}
            groups={groups}
            onChange={setCurrency}
            disabled={applying}
          />
        ) : null}
        <div
          ref={effectRef}
          tabIndex={-1}
          className="imp-cur-preview"
          aria-live="polite"
          aria-busy={shown.kind === "loading"}
        >
          {shown.kind === "loading" ? (
            <Counting />
          ) : shown.kind === "failed" ? (
            <Banner
              tone="error"
              inline
              title={t("importAccounts.cur.failed")}
              action={{
                label: t("importAccounts.cur.retry"),
                onAction: () => {
                  if (!complete) return;
                  // The button goes away with the error: focus stays in the dialog.
                  effectRef.current?.focus();
                  void load(choice);
                },
              }}
            />
          ) : shown.kind === "refused" ? (
            <Banner tone="error" inline title={t(refusalKey(shown.issue))} />
          ) : shown.kind === "ready" ? (
            <Effect preview={shown.data} rowCount={rowCount} codes={fileCurrencies} />
          ) : null}
        </div>
      </div>
    </Dialog>
  );
}

/** The wait for a preview: the words at once, the skeleton only when it takes longer than 300 ms. */
function Counting() {
  const { t } = useI18n();
  const [long, setLong] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setLong(true), 300);
    return () => clearTimeout(timer);
  }, []);
  return (
    <>
      <span className="ws-visually-hidden">{t("importAccounts.cur.loading")}</span>
      {long ? <Skeleton variant="row" lines={3} /> : null}
    </>
  );
}

function Effect({
  preview,
  rowCount,
  codes,
}: {
  preview: CurrencyPreview;
  rowCount: number | null;
  codes: readonly string[];
}) {
  const { t, locale } = useI18n();
  const number = (n: number) => formatNumber(locale, String(n));
  const money = (m: MoneyText) => formatMoney(locale, m.amount, m.currency);
  const { previous, next, rowsChanged, rowsToAsk, examples, balanceCheck } = preview;
  const nothing = rowsChanged === 0 && rowsToAsk === 0;
  const readOtherwise = previous.multiCurrency !== next.multiCurrency || previous.currency !== next.currency;
  const nextCodes = next.multiCurrency
    ? [...new Set([...(next.currency ? [next.currency] : []), ...codes])]
    : [];

  return (
    <>
      <p className="imp-cur-count">
        <strong>
          {nothing
            ? t("importAccounts.cur.nothing")
            : rowCount === null
              ? t("importAccounts.cur.changes", { changed: number(rowsChanged) })
              : t("importAccounts.cur.changesOf", { changed: number(rowsChanged), total: number(rowCount) })}
        </strong>
      </p>
      {readOtherwise ? (
        <p className="imp-cur-why">
          <Icon name="info" size={16} />
          <span>
            <strong>{t("importAccounts.cur.why")}</strong> <Why previous={previous} />
          </span>
        </p>
      ) : null}
      <p>
        <strong>{t("importAccounts.cur.now")}</strong>{" "}
        {`${factText(t, next, nextCodes)}. ${groundText(t, next)}.`}
      </p>
      {examples.length > 0 ? (
        <ul className="imp-cur-examples" aria-label={t("importAccounts.cur.examples")}>
          {examples.slice(0, 3).map((x: CurrencyExample, i) => (
            <li key={i}>
              <span className="imp-cur-what">
                <span className="imp-note">{formatDate(locale, x.date)}</span> {x.description}
              </span>
              <span className="imp-cur-amounts">
                <ChangedValue
                  before={money(x.before)}
                  after={x.after ? money(x.after) : t("importAccounts.cur.asked")}
                />
              </span>
              {x.purchase ? (
                <span className="imp-note imp-cur-purchase">
                  {t("importAccounts.cur.purchase", { amount: money(x.purchase) })}
                </span>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
      {balanceCheck === "differs" ? (
        <Banner tone="warning" inline title={t("importAccounts.cur.balance.differs")} />
      ) : (
        <p>
          {t(
            balanceCheck === "matches"
              ? "importAccounts.cur.balance.matches"
              : "importAccounts.cur.balance.unknown",
          )}
        </p>
      )}
      {rowsToAsk > 0 ? <p>{t("importAccounts.cur.toAsk", { count: number(rowsToAsk) })}</p> : null}
    </>
  );
}

/** Why the file was read otherwise before: what the previous ground relied on. */
function Why({ previous }: { previous: CurrencyReading }) {
  const { t } = useI18n();
  const column = previous.currencyBasisColumn ?? "";
  switch (previous.currencyBasis) {
    case "column":
    case "header": {
      const where = previous.currencyBasis === "column" ? "column" : "header";
      return t(column ? `importAccounts.cur.why.${where}` : "importAccounts.cur.why.unnamed", { column });
    }
    case "equal-amounts":
      return t("importAccounts.cur.why.equal");
    case "account":
      return t("importAccounts.cur.why.account");
    case "chosen":
      return t("importAccounts.cur.why.chosen");
    default:
      return t("importAccounts.cur.why.unknown");
  }
}
