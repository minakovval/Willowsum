import { useEffect, useRef, useState, type ReactNode } from "react";
import { formatDate, formatMoney, speakMoney, useI18n, type Locale, type MessageKey } from "@willowsum/i18n";
import { Button, Icon, MAIN_ID } from "@willowsum/ui";
import { useAuthApi } from "../auth/api.ts";
import { dismissPair, mergePair, useDoubtful, type DoubtfulPair } from "./doubtful.ts";
import { pairFailure } from "./pairs.ts";
import { refreshReviewCount } from "./reviewCount.ts";
import "./doubtfulPairs.css";

/** Why an import stored a pair (IMP-04@main-flows AC12); «date» and «amount» are said by what differs. */
const REASONS: Readonly<Record<string, MessageKey>> = {
  ambiguous: "review.dupes.reason.ambiguous",
  refund: "review.dupes.reason.refund",
  transfer: "review.dupes.reason.transfer",
};

/** FIN-03 FR 12: the rule of duplicates takes dates within this many days. */
const CLOSE_DAYS = 3;

type Side = DoubtfulPair["first"];

/** The refusals whose text asks to refresh the list: the row offers it. */
const STALE: ReadonlySet<MessageKey> = new Set([
  "pairs.error.versionConflict",
  "pairs.error.notFound",
  "pairs.error.inTransfer",
]);

/** Names that differ only in spaces are the same name. */
const nameOf = (side: Side) => (side.description || side.counterparty || "").replace(/\s+/g, " ").trim();
const daysApart = (p: DoubtfulPair) =>
  Math.round(Math.abs(Date.parse(p.second.date) - Date.parse(p.first.date)) / 86_400_000);
const namesDiffer = (p: DoubtfulPair) => nameOf(p.first) !== nameOf(p.second);
const amountsDiffer = (p: DoubtfulPair) =>
  p.first.amount.amount !== p.second.amount.amount || p.first.amount.currency !== p.second.amount.currency;
/** Nothing shown tells the sides apart: only then each cell says where its record came from (FR 5). */
const alike = (p: DoubtfulPair) => p.first.date === p.second.date && !namesDiffer(p) && !amountsDiffer(p);

/** What differs between the two origins; `null` when it cannot be said (one unknown, or nothing differs). */
function originDifference({
  first: a,
  second: b,
  sameFile,
}: DoubtfulPair): "manual" | "file" | "sameName" | "row" | null {
  const x = a.origin;
  const y = b.origin;
  if (!x || !y) return null;
  if (x.kind === "manual" || y.kind === "manual") return x.kind === y.kind ? null : "manual";
  if (x.fileName !== y.fileName) return "file";
  // A name may repeat (a bank's monthly statement.csv): only `sameFile` says it is one file.
  if (sameFile === undefined) return null;
  if (!sameFile) return "sameName";
  return x.row === y.row ? null : "row";
}

const ORIGIN_REASONS = {
  manual: "review.dupes.origin.oneManual",
  file: "review.dupes.origin.differentFiles",
  row: "review.dupes.origin.differentRows",
  sameName: "review.dupes.origin.sameName",
} as const satisfies Record<string, MessageKey>;

const keyOf = (p: DoubtfulPair) => `${p.first.transactionId}:${p.second.transactionId}`;

/**
 * FIN-03@main-flows FR 5, AC3, AC4, AC19 (G19; П-16): the doubtful pairs «Можливий дубль» at the top of «До розбору» as
 * one list to compare: a pair is a row, what differs is marked and said in words (ux-guide 1.11), with «Об'єднати» and
 * «Не дубль». Pairs of different names come last. Nothing is shown while loading, with no pairs or when they cannot be
 * read: the queue below is the tab's own state. A decision reads the list again, so a closed pair leaves it.
 */
export function DoubtfulPairs() {
  const { t } = useI18n();
  const { state, reload } = useDoubtful();
  const body = useRef<HTMLTableSectionElement>(null);
  /** The row of the decision just taken: focus goes to the row that takes its place. */
  const decided = useRef<{ index: number; key: string } | null>(null);
  // A pair without both sides cannot be shown or decided: it is left out, as an unreadable list is.
  const items =
    state.kind === "ready"
      ? state.data.pairs.items
          .filter((p) => p.first && p.second)
          .sort((a, b) => Number(namesDiffer(a)) - Number(namesDiffer(b)))
      : [];
  useEffect(() => {
    const last = decided.current;
    if (!last || state.kind === "loading" || items.some((p) => keyOf(p) === last.key)) return;
    decided.current = null;
    const rows = body.current?.rows;
    const row = rows?.[Math.min(last.index, rows.length - 1)];
    (row?.querySelector("button") ?? document.getElementById(MAIN_ID))?.focus();
  });
  if (state.kind !== "ready" || items.length === 0) return null;
  const { pairs, names } = state.data;
  const accounts = new Set(items.map((p) => p.first.accountId));
  const oneAccount = accounts.size === 1 ? names.get(items[0]!.first.accountId) : undefined;
  const intro: MessageKey = items.some(amountsDiffer)
    ? "review.dupes.intro.account"
    : items.every((p) => daysApart(p) <= CLOSE_DAYS)
      ? "review.dupes.intro.full"
      : "review.dupes.intro.amount";
  return (
    <section className="dupes" aria-labelledby="review-dupes-title">
      <div>
        <h2 id="review-dupes-title" className="ws-text-heading-3">
          {t("review.dupes.title", { count: String(pairs.count) })}
        </h2>
        <p className="ws-muted">
          {oneAccount ? `${oneAccount}. ` : ""}
          {t(intro)} {t("review.dupes.intro.marked")}
        </p>
      </div>
      <div className="ws-card dupes-card">
        <table className="ws-table dupes-table" role="table" aria-labelledby="review-dupes-title">
          <thead role="rowgroup">
            <tr role="row">
              <th role="columnheader" scope="col" className="dupes-col-side">
                {t("review.dupes.column.first")}
              </th>
              <th role="columnheader" scope="col" className="dupes-col-side">
                {t("review.dupes.column.second")}
              </th>
              <th role="columnheader" scope="col" className="dupes-col-amount">
                {t("review.dupes.column.amount")}
              </th>
              <th role="columnheader" scope="col" className="dupes-col-why">
                {t("review.dupes.column.why")}
              </th>
              <th role="columnheader" scope="col">
                <span className="ws-visually-hidden">{t("review.dupes.column.actions")}</span>
              </th>
            </tr>
          </thead>
          <tbody role="rowgroup" ref={body}>
            {items.map((p, index) => (
              <Row
                key={keyOf(p)}
                pair={p}
                account={accounts.size > 1 ? (names.get(p.first.accountId) ?? "—") : undefined}
                onDone={() => {
                  decided.current = { index, key: keyOf(p) };
                  reload();
                }}
              />
            ))}
          </tbody>
        </table>
      </div>
      {pairs.more ? (
        <p className="ws-muted">{t("review.dupes.more", { shown: String(items.length) })}</p>
      ) : null}
    </section>
  );
}

/** What differs is a `mark`; what is the same is quiet. Never the colour alone: «Чому тут» says it. */
function Value({ differs, children }: { differs: boolean; children: ReactNode }) {
  return differs ? (
    <mark className="dupes-diff">{children}</mark>
  ) : (
    <span className="dupes-same">{children}</span>
  );
}

function Amount({ side }: { side: Side }) {
  const { locale } = useI18n();
  const { amount, currency } = side.amount;
  return (
    <span className="dupes-money" aria-label={speakMoney(locale, amount, currency, { signed: true })}>
      {formatMoney(locale, amount, currency, { signed: true })}
    </span>
  );
}

/** Both sides name a row of a file, and the rows are not the same. */
const rowsDiffer = ({ first: { origin: x }, second: { origin: y } }: DoubtfulPair) =>
  x?.kind === "file" && y?.kind === "file" && x.row !== y.row;

function Origin({
  side,
  differs,
  rowDiffers,
}: {
  side: Side;
  differs: ReturnType<typeof originDifference>;
  rowDiffers: boolean;
}) {
  const { t } = useI18n();
  const origin = side.origin;
  if (!origin) return null;
  if (origin.kind === "manual")
    return (
      <p>
        <Value differs={differs === "manual"}>{t("review.dupes.origin.manual")}</Value>
      </p>
    );
  const file = t("review.dupes.origin.file", { file: origin.fileName });
  const row = t("review.dupes.origin.row", { row: String(origin.row) });
  if (differs === "manual")
    return (
      <p>
        <Value differs>
          {file}, {row}
        </Value>
      </p>
    );
  // The file's name alone is marked, not the word before it.
  const [before, after] = t("review.dupes.origin.file", { file: "\n" }).split("\n");
  return (
    <p>
      {differs === "file" ? (
        <>
          <span className="dupes-same">{before}</span>
          <Value differs>{origin.fileName}</Value>
          <span className="dupes-same">{after}, </span>
        </>
      ) : (
        <span className="dupes-same">{file}, </span>
      )}
      <Value differs={differs === "row" || (differs === "sameName" && rowDiffers)}>{row}</Value>
    </p>
  );
}

/** «Чому тут»: the days between, then everything else that differs and why an import stored the pair. */
function reasons(p: DoubtfulPair, locale: Locale, t: ReturnType<typeof useI18n>["t"]): readonly string[] {
  const days = daysApart(p);
  const form = new Intl.PluralRules(locale === "uk" ? "uk-UA" : "en").select(days);
  const why = [
    days === 0
      ? t("review.dupes.sameDay")
      : t(`review.dupes.daysApart.${form}` as MessageKey, { count: String(days) }),
  ];
  if (namesDiffer(p)) why.push(t("review.dupes.namesDiffer"));
  const origins = alike(p) ? originDifference(p) : null;
  if (origins) why.push(t(ORIGIN_REASONS[origins]));
  const diff = p.amountDifference;
  if (amountsDiffer(p))
    why.push(
      diff
        ? t("review.dupes.difference", { amount: formatMoney(locale, diff.amount, diff.currency) })
        : t("review.dupes.reason.amount"),
    );
  if (p.reason && p.reason !== "date" && p.reason !== "amount")
    why.push(t(REASONS[p.reason] ?? "review.dupes.reason.ambiguous"));
  return why;
}

function Row({
  pair: p,
  account,
  onDone,
}: {
  pair: DoubtfulPair;
  /** Named in the row only when the pairs are on several accounts. */
  account: string | undefined;
  onDone: () => void;
}) {
  const { t, locale } = useI18n();
  const api = useAuthApi();
  const [busy, setBusy] = useState<"merge" | "dismiss" | null>(null);
  const [failure, setFailure] = useState<ReturnType<typeof pairFailure> | null>(null);
  const run = async (kind: "merge" | "dismiss") => {
    if (busy) return;
    setBusy(kind);
    setFailure(null);
    const o = await (kind === "merge" ? mergePair(api, p) : dismissPair(api, p));
    setBusy(null);
    if (o.ok) {
      onDone();
      void refreshReviewCount(api);
    } else setFailure(pairFailure(o));
  };
  const dateDiffers = p.first.date !== p.second.date;
  const actions = useRef<HTMLDivElement>(null);
  const refresh = () => {
    // The button goes with the error: focus stays in the row, or moves on if the row leaves.
    actions.current?.querySelector("button")?.focus();
    setFailure(null);
    onDone();
  };
  const name = (side: Side) => nameOf(side) || t("accountCard.tx.noCounterparty");
  const record = (side: Side, column: MessageKey) => (
    <td role="cell" className={alike(p) ? "dupes-alike" : undefined} data-label={t(column)}>
      <div>
        <p>
          <Value differs={dateDiffers}>{formatDate(locale, side.date)}</Value>
        </p>
        <p>
          <Value differs={namesDiffer(p)}>{name(side)}</Value>
        </p>
        {alike(p) ? <Origin side={side} differs={originDifference(p)} rowDiffers={rowsDiffer(p)} /> : null}
        {amountsDiffer(p) ? (
          <p className="ws-tabular">
            <Value differs>
              <Amount side={side} />
            </Value>
          </p>
        ) : null}
      </div>
    </td>
  );
  /** The button's name tells the rows apart; it starts with the visible label (WCAG 2.5.3). */
  const named = (action: string) =>
    t("review.dupes.actionFor", {
      action,
      first: `${name(p.first)}, ${formatDate(locale, p.first.date)}`,
      second: `${name(p.second)}, ${formatDate(locale, p.second.date)}`,
      amount: speakMoney(locale, p.first.amount.amount, p.first.amount.currency, { signed: true }),
    });
  return (
    <tr role="row" aria-label={t("transactionRow.possibleDuplicate")}>
      {record(p.first, "review.dupes.column.first")}
      {record(p.second, "review.dupes.column.second")}
      <td role="cell" className="dupes-amount ws-tabular" data-label={t("review.dupes.column.amount")}>
        <div>{amountsDiffer(p) ? t("review.dupes.amountsDiffer") : <Amount side={p.first} />}</div>
      </td>
      <td role="cell" data-label={t("review.dupes.column.why")}>
        <div>
          {reasons(p, locale, t).map((line, i) => (
            <p key={line} className={i > 0 ? "ws-muted" : undefined}>
              {line}
            </p>
          ))}
          {account ? <p className="ws-muted">{account}</p> : null}
        </div>
      </td>
      <td role="cell" className="dupes-decide">
        <div className="dupes-actions" ref={actions}>
          <Button
            label={t("txDetail.merge")}
            ariaLabel={named(t("txDetail.merge"))}
            loading={busy === "merge"}
            onClick={() => void run("merge")}
          />
          <Button
            label={t("review.dupes.dismiss")}
            ariaLabel={named(t("review.dupes.dismiss"))}
            variant="quiet"
            loading={busy === "dismiss"}
            onClick={() => void run("dismiss")}
          />
        </div>
        {failure ? (
          <div className="dupes-failure">
            <p className="dupes-error" role="alert">
              <Icon name="warning" size={16} />
              <span>
                {t(failure.key)}
                {failure.code ? ` ${t("state.error.code", { code: failure.code })}` : ""}
              </span>
            </p>
            {STALE.has(failure.key) ? <Button label={t("review.dupes.refresh")} onClick={refresh} /> : null}
          </div>
        ) : null}
      </td>
    </tr>
  );
}
