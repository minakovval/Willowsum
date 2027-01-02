import { useEffect, useRef, type ReactNode, type RefObject } from "react";
import { formatDate, formatMoney, speakMoney, useI18n, type MessageKey } from "@willowsum/i18n";
import { Decimal } from "@willowsum/domain-kernel";
import { Badge, MAIN_ID, Skeleton } from "@willowsum/ui";
import { transactionPath } from "../routing/routes.ts";
import { hrefFor } from "../routing/useHashPath.ts";
import type { pairFailure, Proposal } from "./pairs.ts";
import "./doubtfulPairs.css";
import "./pairs.css";

/** What the three parts of «Пари» share (S-059): the table, the cell of one side, the amounts, the focus after a decision. */
export type PairKind = Proposal["pairKind"];
export const KIND: Readonly<Record<PairKind, MessageKey>> = {
  transfer: "pairs.kind.transfer",
  exchange: "pairs.kind.exchange",
  refund: "pairs.kind.refund",
  hold: "pairs.kind.hold",
};
/** FR 10, FR 11: the names of the two sides of a refund pair and of a hold pair; a transfer's sides have none. */
export const SIDES: Readonly<Partial<Record<PairKind, readonly [MessageKey, MessageKey]>>> = {
  refund: ["pairs.side.purchase", "pairs.side.refund"],
  hold: ["pairs.side.hold", "pairs.side.charge"],
};
/** The sides of a transfer and of an exchange have no visible name; their links are told apart by the direction. */
export const DIRECTIONS: readonly [MessageKey, MessageKey] = ["pairs.side.out", "pairs.side.in"];

interface MoneyValue {
  amount: string;
  currency: string;
}
export interface SideData {
  accountId: string;
  date: string;
  amount: MoneyValue;
  transactionId: string;
  description?: string | null;
  counterparty?: string | null;
  categoryId?: string | null;
}

/** The same text but for case and spacing: not worth a second line. */
export const same = (a: string, b: string) =>
  a.replace(/\s+/g, " ").trim().toLocaleLowerCase() === b.replace(/\s+/g, " ").trim().toLocaleLowerCase();

/** The two sides move the same sum: it is said once. */
export const sameSum = (a: MoneyValue, b: MoneyValue) =>
  a.currency === b.currency && new Decimal(a.amount).abs().equals(new Decimal(b.amount).abs());

/** A human name of the operation: the counterparty, else the bank's text. */
export function useSideName() {
  const { t } = useI18n();
  return (s: SideData) => s.counterparty || s.description || t("accountCard.tx.noCounterparty");
}

/** What tells one row's buttons from another's: the kind, the operation, its date and sum. */
export function useRowName() {
  const { locale } = useI18n();
  const name = useSideName();
  return (kind: string, s: SideData) =>
    [
      kind,
      name(s),
      formatDate(locale, s.date),
      speakMoney(locale, s.amount.amount, s.amount.currency, { signed: true }),
    ].join(", ");
}

/**
 * One operation of a pair (IMP-03 FR 35): its human name as the link to it, the account and the date, the bank's text
 * when it differs, the category. `name` tells the link of one side from the other's; `hiddenAmount` — the sum stands once
 * in the column of sums, each side still says its own to a screen reader.
 */
export function Side({
  side: s,
  names,
  categories,
  label,
  name,
  hiddenAmount,
}: {
  side: SideData;
  names: ReadonlyMap<string, string>;
  categories?: ReadonlyMap<string, string> | undefined;
  label?: MessageKey | undefined;
  name: MessageKey;
  hiddenAmount?: boolean;
}) {
  const { t, locale } = useI18n();
  const title = useSideName()(s);
  const account = names.get(s.accountId) ?? "—";
  const date = formatDate(locale, s.date);
  const spoken = speakMoney(locale, s.amount.amount, s.amount.currency, { signed: true });
  const description =
    s.counterparty && s.description && !same(s.description, s.counterparty) ? s.description : null;
  const category = s.categoryId ? categories?.get(s.categoryId) : undefined;
  return (
    <div className="pairs-side">
      {label ? <p className="pairs-side-label ws-text-caption">{t(label)}</p> : null}
      <p>
        <a
          className="pairs-side-open"
          href={hrefFor(transactionPath(s.transactionId))}
          aria-label={`${t("pairs.side.openLabel", { side: t(name), account, date, amount: spoken })}, ${title}`}
        >
          {title}
        </a>
      </p>
      <p className="pairs-side-where">
        <span>{account}</span> <span className="pairs-date">{date}</span>
      </p>
      {hiddenAmount ? (
        <span className="ws-visually-hidden" aria-label={spoken}>
          {formatMoney(locale, s.amount.amount, s.amount.currency, { signed: true })}
        </span>
      ) : null}
      {description ? <p className="pairs-side-text">{description}</p> : null}
      {category ? (
        <p>
          <Badge label={category} tone="neutral" />
        </p>
      ) : null}
    </div>
  );
}

/** The same decimal string without its sign, its places kept. */
const unsigned = (amount: string) => amount.replace(/^[-+]/, "");

export function SignedAmount({ value }: { value: MoneyValue }) {
  const { locale } = useI18n();
  return (
    <span
      className="dupes-money"
      aria-label={speakMoney(locale, value.amount, value.currency, { signed: true })}
    >
      {formatMoney(locale, value.amount, value.currency, { signed: true })}
    </span>
  );
}

/**
 * The sum of a pair, without signs (the columns say the direction): once when both sides move the same, else both, marked
 * as what differs (ux-guide 1.11); each of the two is still said with its sign.
 */
export function PairAmount({ out, inn }: { out: MoneyValue; inn: MoneyValue }) {
  const { locale } = useI18n();
  if (sameSum(out, inn)) {
    const amount = unsigned(inn.amount);
    return (
      <span className="dupes-money pairs-sum" aria-label={speakMoney(locale, amount, inn.currency)}>
        {formatMoney(locale, amount, inn.currency)}
      </span>
    );
  }
  return (
    <>
      {[out, inn].map((value, i) => (
        <p key={i}>
          <mark className="dupes-diff">
            <span
              className="dupes-money"
              aria-label={speakMoney(locale, value.amount, value.currency, { signed: true })}
            >
              {formatMoney(locale, unsigned(value.amount), value.currency)}
            </span>
          </mark>
        </p>
      ))}
    </>
  );
}

/** Why an action failed: a strip over the whole width, right under its row and after its buttons for a screen reader. */
export function ErrorRow({
  failure,
  columns,
}: {
  failure: ReturnType<typeof pairFailure> | null;
  columns: number;
}) {
  const { t } = useI18n();
  return failure ? (
    <tr role="row" className="pairs-error-row">
      <td role="cell" colSpan={columns}>
        <p className="pairs-error" role="alert">
          {t(failure.key)}
          {failure.code ? ` ${t("state.error.code", { code: failure.code })}` : ""}
        </p>
      </td>
    </tr>
  ) : null;
}

export function PairsLoading() {
  const { t } = useI18n();
  return (
    <div aria-busy="true" aria-label={t("pairs.loading")}>
      <Skeleton variant="block" lines={3} height={168} />
    </div>
  );
}

export interface Column {
  heading: MessageKey;
  className: string;
  /** The heading is for screen readers only. */
  hidden?: boolean;
}

/** One row a pair (ux-guide 1.1), the same columns in every part; `ws-table` stacks the row in a narrow window. */
export function PairsTable({
  nameKey,
  columns,
  body,
  children,
}: {
  /** The name of the table: the part. */
  nameKey: MessageKey;
  columns: readonly (Column | null)[];
  body: RefObject<HTMLTableSectionElement | null>;
  children: ReactNode;
}) {
  const { t } = useI18n();
  return (
    <div className="pairs-table-wrap">
      <div className="ws-card pairs-table-card">
        <table className="ws-table pairs-table" role="table" aria-label={t(nameKey)}>
          <thead role="rowgroup">
            <tr role="row">
              {columns.map((c) =>
                c ? (
                  <th key={c.heading} role="columnheader" scope="col" className={c.className}>
                    {c.hidden ? <span className="ws-visually-hidden">{t(c.heading)}</span> : t(c.heading)}
                  </th>
                ) : null,
              )}
            </tr>
          </thead>
          <tbody role="rowgroup" ref={body}>
            {children}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/**
 * After a decision on a row its list is read again: focus that was lost with the row goes to the row that took its place,
 * or stays with the row when it did not leave; with no rows — to the page. `data` is the list as last read.
 */
export function useRowFocus(data: unknown) {
  const body = useRef<HTMLTableSectionElement>(null);
  const decided = useRef<{ index: number; key: string; data: unknown } | null>(null);
  useEffect(() => {
    const last = decided.current;
    if (!last || !data || data === last.data) return;
    decided.current = null;
    if (document.activeElement && document.activeElement !== document.body) return;
    // The strips of errors are rows too, without a key.
    const rows = Array.from(body.current?.rows ?? []).filter((r) => r.dataset["key"]);
    const row =
      rows.find((r) => r.dataset["key"] === last.key) ?? rows[Math.min(last.index, rows.length - 1)];
    (row?.querySelector("button") ?? document.getElementById(MAIN_ID))?.focus();
  });
  return {
    body,
    remember: (index: number, key: string) => {
      decided.current = { index, key, data };
    },
  };
}
