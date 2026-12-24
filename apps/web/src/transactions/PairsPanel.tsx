import { useCallback, useEffect, useId, useState, type ReactNode } from "react";
import { formatDate, formatMoney, formatNumber, speakMoney, useI18n, type MessageKey } from "@willowsum/i18n";
import { Badge, Button, EmptyState, ErrorState, Segmented, Skeleton } from "@willowsum/ui";
import { useAuthApi } from "../auth/api.ts";
import { transactionPath } from "../routing/routes.ts";
import { hrefFor } from "../routing/useHashPath.ts";
import {
  confirmPair,
  dismissProposal,
  dismissPurchases,
  pairFailure,
  searchPairs,
  setOneSided,
  unpair,
  useOneSided,
  useConfirmed,
  usePairs,
  usePairTotal,
  type ConfirmedPair,
  type OneSidedTransfer,
  type Proposal,
  type Purchase,
  type TotalPart,
} from "./pairs.ts";
import { PairsBulk, PickBox, useBulkEnabled, usePairSelection, type Pickable } from "./pairsBulk.tsx";
import "./pairs.css";

/**
 * S-059 «Пари» (IMP-03@PoC FR 10, FR 11, FR 17, FR 18, FR 20, FR 21; canvas PocMoneyPairs, texts PocMoneyPairsTexts): the tab «Пари · N»
 * of «Транзакції» — a segmented switch «Пропозиції · N» · «Односторонні · N» · «Підтверджені · N» (a radio group, not tabs; GRID-02@PoC FR 20) and the
 * cards of the open proposals (transfers, exchanges, refunds, holds) with «Підтвердити» and «Не пара», and «Підтверджені» with «Роз'єднати». There is no «Поєднати вручну» (FR 24, AC22): a manual pair
 * is «Позначити як переказ» in the details of a transaction. The board's card «Переказ брокеру» and the fee text for
 * USD→EUR are left out (#459 item 1): the currency difference is a loss or a gain (FR 21).
 */
type Part = "proposals" | "oneWay" | "confirmed";

const EVIDENCE: Readonly<Record<Proposal["evidence"][number]["code"], MessageKey>> = {
  "exact-amount": "pairs.evidence.exactAmount",
  "amount-less-fee": "pairs.evidence.amountLessFee",
  "rate-within-1": "pairs.evidence.rateWithin1",
  "rate-within-3": "pairs.evidence.rateWithin3",
  "same-day": "pairs.evidence.sameDay",
  "days-apart": "pairs.evidence.daysApart",
  "same-wallet-group": "pairs.evidence.sameWallet",
  "same-merchant": "pairs.evidence.sameMerchant",
  "partial-refund": "pairs.evidence.partialRefund",
  "refund-30-days": "pairs.evidence.refundWithin30Days",
  "refund-after-30-days": "pairs.evidence.refundAfter30Days",
  "hold-amount-close": "pairs.evidence.holdAmountClose",
  "hold-amount-differs": "pairs.evidence.holdAmountDiffers",
  "hold-within-3-days": "pairs.evidence.holdWithin3Days",
  "hold-within-10-days": "pairs.evidence.holdWithin10Days",
  "hold-marker": "pairs.evidence.holdMarker",
};
type PairKind = Proposal["pairKind"];
const KIND: Readonly<Record<PairKind, MessageKey>> = {
  transfer: "pairs.kind.transfer",
  exchange: "pairs.kind.exchange",
  refund: "pairs.kind.refund",
  hold: "pairs.kind.hold",
};
/** FR 10, FR 11: the names of the two sides of a refund pair and of a hold pair; a transfer's sides have none. */
const SIDES: Readonly<Partial<Record<PairKind, readonly [MessageKey, MessageKey]>>> = {
  refund: ["pairs.side.purchase", "pairs.side.refund"],
  hold: ["pairs.side.hold", "pairs.side.charge"],
};
/** The sides of a transfer and of an exchange have no visible name; their links are told apart by the direction. */
const DIRECTIONS: readonly [MessageKey, MessageKey] = ["pairs.side.out", "pairs.side.in"];
/**
 * The part of the tab is kept on the history entry, so that Back from an operation opened by a side returns to it; a fresh
 * visit of the tab starts at «Пропозиції».
 */
function storedPart(): Part {
  const stored = (window.history.state as { pairsPart?: unknown } | null)?.pairsPart;
  return stored === "oneWay" || stored === "confirmed" ? stored : "proposals";
}
const CONFIDENCE: Readonly<Record<Proposal["confidence"], MessageKey>> = {
  high: "pairs.confidence.high",
  medium: "pairs.confidence.medium",
  low: "pairs.confidence.low",
};
/** IMP-03 п. 3: from this score the word is «висока» unless the server holds it lower. */
const HIGH_SCORE = 80;
/**
 * The word without the score: a list card, and a word the server held below what its score says (FR 30) — «Середня · 100»
 * would contradict itself. «Висока» is never held below.
 */
const CONFIDENCE_WORD: Readonly<Partial<Record<Proposal["confidence"], MessageKey>>> = {
  medium: "pairs.confidence.medium.word",
  low: "pairs.confidence.low.word",
};

export function PairsPanel({ onCount }: { onCount: (count: number) => void }) {
  const { t } = useI18n();
  const api = useAuthApi();
  const { state, reload, reloading } = usePairs();
  const oneSided = useOneSided();
  const confirmed = useConfirmed();
  const [part, setPartState] = useState<Part>(storedPart);
  const bulk = useBulkEnabled();
  const shown: Pickable | null =
    part === "proposals" && state.kind === "ready"
      ? { part, items: state.data.proposals.items }
      : part === "oneWay" && oneSided.state.kind === "ready"
        ? { part, items: oneSided.state.data.list.items }
        : null;
  const selection = usePairSelection(shown);
  const pick = (item: Pickable["items"][number], kind: string) =>
    bulk ? (
      <PickBox
        item={item}
        kind={kind}
        checked={selection.selected.has("pairKind" in item ? item.id : item.transactionId)}
        onToggle={selection.toggle}
      />
    ) : null;
  const setPart = (next: Part) => {
    selection.clear();
    window.history.replaceState({ ...window.history.state, pairsPart: next }, "");
    setPartState(next);
  };
  const [searching, setSearching] = useState(false);
  /** FR 28: how many pairs the last search joined; null — no search yet, or the server does not say (the flag is off). */
  const [joined, setJoined] = useState<number | null>(null);
  const count = state.kind === "ready" ? state.data.proposals.count : null;
  const oneWayCount = oneSided.state.kind === "ready" ? oneSided.state.data.list.count : null;
  const confirmedCount = confirmed.state.kind === "ready" ? confirmed.state.data.pairs.count : null;
  /**
   * After an action every part is read again: a pair takes an operation out of «Односторонні» (AC 11), a confirmed or
   * unpaired one moves between «Пропозиції» and «Підтверджені» (GRID-02@PoC FR 20: each count in the switch is live).
   */
  const reloadOneSided = oneSided.reload;
  const reloadConfirmed = confirmed.reload;
  const reloadBoth = useCallback(() => {
    reload();
    reloadOneSided();
    reloadConfirmed();
  }, [reload, reloadOneSided, reloadConfirmed]);
  /** «Шукати пари знову» (FR 18, FR 23): the server searches over every free operation, then both lists are read again. */
  const rescan = async () => {
    if (searching) return;
    setSearching(true);
    setJoined(null);
    const found = await searchPairs(api);
    if (found.ok) setJoined(found.data.joined ?? null);
    setSearching(false);
    reloadBoth();
  };
  // The tab «Пари · N» follows the list after every read: an action, «Шукати пари знову», «Роз'єднати» of a hold.
  useEffect(() => {
    if (count !== null) onCount(count);
  }, [count, onCount]);
  const options = [
    {
      value: "proposals",
      label: count === null ? t("pairs.part.proposals") : t("pairs.part.proposalsCount", { count }),
    },
    {
      value: "oneWay",
      label:
        oneWayCount === null ? t("pairs.part.oneWay") : t("pairs.part.oneWayCount", { count: oneWayCount }),
    },
    {
      value: "confirmed",
      label:
        confirmedCount === null
          ? t("pairs.part.confirmed")
          : t("pairs.part.confirmedCount", { count: confirmedCount }),
    },
  ];
  return (
    <div className="pairs">
      <p className="ws-muted pairs-intro">{t("pairs.intro")}</p>
      <div className="pairs-bar">
        <Segmented
          legend={t("pairs.parts")}
          options={options}
          value={part}
          onChange={(v) => setPart(v as Part)}
        />
        <Button
          label={t("pairs.rescan")}
          variant="quiet"
          loading={reloading || searching}
          onClick={() => void rescan()}
        />
      </div>
      <TotalLine
        part={part === "oneWay" ? "one-sided" : part}
        list={part === "confirmed" ? confirmed.state : part === "oneWay" ? oneSided.state : state}
      />
      <p className="pairs-joined" role="status">
        {joined === null ? null : t("pairs.rescan.joined", { count: joined })}
      </p>
      {bulk ? (
        <PairsBulk
          part={part}
          shown={shown}
          selection={selection}
          more={
            shown?.part === "oneWay"
              ? oneWayCount !== null && oneWayCount > shown.items.length
              : state.kind === "ready" && state.data.proposals.more
          }
          unambiguousCount={state.kind === "ready" ? state.data.proposals.unambiguousCount : 0}
          onChanged={reloadBoth}
        />
      ) : null}
      {part === "confirmed" ? (
        <ConfirmedPart confirmed={confirmed} onChanged={reloadBoth} />
      ) : part === "oneWay" ? (
        <OneSidedPart oneSided={oneSided} onRescan={() => void rescan()} pick={pick} />
      ) : state.kind === "loading" ? (
        <div aria-busy="true" aria-label={t("pairs.loading")}>
          <Skeleton variant="block" lines={3} height={168} />
        </div>
      ) : state.kind === "error" || state.kind === "off" ? (
        <ErrorState
          text={t("pairs.error.title")}
          code={state.kind === "error" ? state.supportId : undefined}
          onRetry={reload}
          retrying={reloading}
        />
      ) : state.data.proposals.items.length === 0 ? (
        <EmptyState
          placement="block"
          title={t("pairs.empty.title")}
          text={t("pairs.empty.text")}
          primary={{ label: t("pairs.rescan"), onClick: () => void rescan() }}
        />
      ) : (
        <ul className="pairs-list">
          {state.data.proposals.items.map((p) => (
            // A refund keeps its card while the purchases offered for it change (FR 31).
            <li
              key={
                p.pairKind === "refund"
                  ? p.inflow.transactionId
                  : `${p.outflow.transactionId}:${p.inflow.transactionId}`
              }
            >
              <ProposalCard
                pick={pick(p, t(KIND[p.pairKind]))}
                proposal={p}
                names={state.data.names}
                categories={state.data.categories}
                onDone={reloadBoth}
              />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function ProposalCard({
  pick,
  proposal: p,
  names,
  categories,
  onDone,
}: {
  pick: ReactNode;
  proposal: Proposal;
  names: ReadonlyMap<string, string>;
  categories: ReadonlyMap<string, string>;
  onDone: () => void;
}) {
  const { t, locale } = useI18n();
  const api = useAuthApi();
  const [busy, setBusy] = useState<"confirm" | "dismiss" | null>(null);
  const [failure, setFailure] = useState<ReturnType<typeof pairFailure> | null>(null);
  /**
   * FR 31: the purchases that fit this refund; the server puts the suggested one first. It is chosen until the person
   * picks another, and again once the picked one has left the list.
   */
  const purchases = p.purchases;
  const [chosenId, setChosenId] = useState<string | null>(null);
  const chosen = purchases?.find((c) => c.transactionId === chosenId) ?? purchases?.[0];
  const evidence = chosen?.evidence ?? p.evidence;
  const confidence = chosen?.confidence ?? p.confidence;
  const score = chosen?.score ?? p.score;
  const word = purchases || score >= HIGH_SCORE ? CONFIDENCE_WORD[confidence] : undefined;
  const badge = word ? t(word) : t(CONFIDENCE[confidence], { score });
  const run = async (kind: "confirm" | "dismiss") => {
    if (busy) return;
    setBusy(kind);
    setFailure(null);
    const o = await (kind === "confirm"
      ? confirmPair(api, chosen ? { ...p, outflow: chosen } : p)
      : purchases
        ? dismissPurchases(api, p)
        : dismissProposal(api, p));
    setBusy(null);
    if (!o.ok) setFailure(pairFailure(o));
    // A list's «Не пара» may have rejected some of its purchases before failing: the card is read again (FR 31).
    if (o.ok || (kind === "dismiss" && purchases)) onDone();
  };
  const kind = t(KIND[p.pairKind]);
  const out = p.outflow.amount;
  const inn = p.inflow.amount;
  const difference = p.difference;
  const loss = difference?.amount.startsWith("-") ?? false;
  return (
    <article className="ws-card pairs-card" aria-label={`${kind}: ${out.currency} → ${inn.currency}`}>
      <header className="pairs-head">
        {pick}
        <h3 className="ws-text-heading-3">{kind}</h3>
        <Badge label={badge} tone={confidence === "high" ? "positive" : "attention"} />
        {!purchases && p.ambiguousWith.length > 0 ? (
          <Badge label={t("pairs.ambiguous", { count: p.ambiguousWith.length })} tone="neutral" />
        ) : null}
      </header>
      {purchases ? (
        <>
          <div className="pairs-sides pairs-sides-single">
            <Side
              side={p.inflow}
              names={names}
              label={SIDES.refund?.[1]}
              details={{ categories, name: "pairs.side.refund" }}
            />
          </div>
          <PurchaseChoice
            purchases={purchases}
            names={names}
            categories={categories}
            chosenId={chosen?.transactionId}
            onChoose={setChosenId}
          />
        </>
      ) : (
        <div className="pairs-sides">
          <Side
            side={p.outflow}
            names={names}
            label={SIDES[p.pairKind]?.[0]}
            details={{ categories, name: SIDES[p.pairKind]?.[0] ?? DIRECTIONS[0] }}
          />
          <span className="pairs-arrow" aria-hidden="true">
            →
          </span>
          <Side
            side={p.inflow}
            names={names}
            label={SIDES[p.pairKind]?.[1]}
            details={{ categories, name: SIDES[p.pairKind]?.[1] ?? DIRECTIONS[1] }}
          />
        </div>
      )}
      {p.pairKind === "refund" || p.pairKind === "hold" ? (
        <p className="pairs-fee">
          {t(p.pairKind === "refund" ? "pairs.refund.effect" : "pairs.hold.effect")}
        </p>
      ) : null}
      {p.kind === "same-currency" && p.fee ? (
        <p className="pairs-fee">
          <span aria-hidden="true">! </span>
          {t("pairs.fee", { amount: formatMoney(locale, p.fee.amount, p.fee.currency) })}
        </p>
      ) : null}
      {p.kind === "cross-currency" ? (
        <div className="pairs-fee">
          {difference && !/^[-+]?0*(\.0*)?$/.test(difference.amount) ? (
            <p>
              <span aria-hidden="true">! </span>
              {t(loss ? "pairs.difference.loss" : "pairs.difference.gain", {
                amount: formatMoney(locale, difference.amount.replace(/^-/, ""), difference.currency),
              })}
            </p>
          ) : null}
          <p className="ws-muted">
            {p.bankRate ? t("pairs.rate.bank", { rate: formatNumber(locale, p.bankRate) }) : null}
            {p.bankRate && p.rate ? " · " : null}
            {p.rate ? t("pairs.rate.reference", { rate: formatNumber(locale, p.rate.rate) }) : null}
            {!p.bankRate && !p.rate ? t("pairs.rate.none") : null}
          </p>
        </div>
      ) : null}
      <section aria-label={t("pairs.why")}>
        <p className="pairs-why ws-muted">{t("pairs.why")}</p>
        <ul className="pairs-evidence">
          {evidence.map((e) => (
            <li key={e.code}>{t(EVIDENCE[e.code], { days: e.days ?? 0 })}</li>
          ))}
        </ul>
      </section>
      {failure ? (
        <p className="pairs-error" role="alert">
          {t(failure.key)}
          {failure.code ? ` ${t("state.error.code", { code: failure.code })}` : ""}
        </p>
      ) : null}
      <div className="pairs-actions">
        <Button label={t("pairs.dismiss")} loading={busy === "dismiss"} onClick={() => void run("dismiss")} />
        <Button
          label={t("pairs.confirm")}
          variant="primary"
          loading={busy === "confirm"}
          onClick={() => void run("confirm")}
        />
      </div>
    </article>
  );
}

const TOTAL_LABELS = {
  all: "pairs.total.label",
  out: "pairs.total.out",
  in: "pairs.total.in",
} as const satisfies Readonly<Record<string, MessageKey>>;

/**
 * «Загальна сума» of the open part (FR 34), one line under the switch; «Односторонні» — money out and money in. An empty
 * part has no line; a failed total says so here and leaves the list as it is.
 */
function TotalLine({ part, list }: { part: TotalPart; list: Parameters<typeof usePairTotal>[1] }) {
  const { t, locale } = useI18n();
  const { state, reload } = usePairTotal(part, list);
  if (state.kind === "loading")
    return (
      <div className="pairs-total">
        <Skeleton variant="text" lines={1} />
      </div>
    );
  if (state.kind !== "ready")
    return (
      <div className="pairs-total">
        <p className="pairs-error" role="alert">
          {t("pairs.total.error")}
          {state.kind === "error" && state.supportId
            ? ` ${t("state.error.code", { code: state.supportId })}`
            : ""}
        </p>
        <Button label={t("state.error.retry")} variant="quiet" onClick={reload} />
      </div>
    );
  if (state.data.directions.every((s) => s.count === 0)) return null;
  return (
    <dl className="pairs-total">
      {state.data.directions.map((s) => (
        <div key={s.direction} className="pairs-total-sum">
          <dt>{t(TOTAL_LABELS[s.direction])}</dt>
          <dd>
            {s.amount ? (
              <span
                className="pairs-total-amount ws-tabular"
                aria-label={speakMoney(locale, s.amount.amount, s.amount.currency)}
              >
                {formatMoney(locale, s.amount.amount, s.amount.currency)}
              </span>
            ) : (
              <span className="pairs-total-amount">—</span>
            )}
            {s.approximate ? <span className="ws-muted">{t("pairs.total.approximate")}</span> : null}
            {s.withoutRateCount > 0 ? (
              <span className="ws-muted">{t("pairs.total.withoutRate", { count: s.withoutRateCount })}</span>
            ) : null}
          </dd>
        </div>
      ))}
    </dl>
  );
}

/** FR 31: the purchases that fit one refund, as a radio list, the suggested one marked; each says which operation it is and links to it. */
function PurchaseChoice({
  purchases,
  names,
  categories,
  chosenId,
  onChoose,
}: {
  purchases: readonly Purchase[];
  names: ReadonlyMap<string, string>;
  categories: ReadonlyMap<string, string>;
  chosenId: string | undefined;
  onChoose: (id: string) => void;
}) {
  const { t, locale } = useI18n();
  const group = useId();
  return (
    <fieldset className="pair-candidates pairs-choices">
      <legend>{t("pairs.choice.legend")}</legend>
      {purchases.map((c, i) => {
        const account = names.get(c.accountId) ?? "—";
        const date = formatDate(locale, c.date);
        const spoken = speakMoney(locale, c.amount.amount, c.amount.currency, { signed: true });
        const description =
          c.counterparty && c.description && !same(c.description, c.counterparty) ? c.description : null;
        const category = c.categoryId ? categories.get(c.categoryId) : undefined;
        return (
          <div key={c.transactionId} className="pairs-choice">
            <label className="pair-candidate">
              <input
                type="radio"
                name={group}
                checked={c.transactionId === chosenId}
                onChange={() => onChoose(c.transactionId)}
              />
              <span className="pair-candidate-text">
                <span className="ws-muted">
                  {account} · {date}
                </span>
                {i === 0 ? (
                  <span>
                    <Badge label={t("pairs.choice.likely")} tone="neutral" />
                  </span>
                ) : null}
                <span className="pairs-side-name">
                  {c.counterparty || c.description || t("accountCard.tx.noCounterparty")}
                </span>
                {description ? <span className="ws-muted">{description}</span> : null}
                {category ? (
                  <span>
                    <Badge label={category} tone="neutral" />
                  </span>
                ) : null}
              </span>
              <span className="pair-candidate-amount ws-tabular" aria-label={spoken}>
                {formatMoney(locale, c.amount.amount, c.amount.currency, { signed: true })}
              </span>
            </label>
            <a
              className="pairs-side-open"
              href={hrefFor(transactionPath(c.transactionId))}
              aria-label={t("pairs.side.openLabel", {
                side: t("pairs.side.purchase"),
                account,
                date,
                amount: spoken,
              })}
            >
              {t("pairs.side.open")}
            </a>
          </div>
        );
      })}
    </fieldset>
  );
}

/** The same text but for case and spacing: not worth a second line. */
const same = (a: string, b: string) =>
  a.replace(/\s+/g, " ").trim().toLocaleLowerCase() === b.replace(/\s+/g, " ").trim().toLocaleLowerCase();

/**
 * One operation of a pair. With `details` (the cards of «Пропозиції» and «Підтверджені», IMP-03 FR 35) it says which
 * operation it is — the counterparty, a description that differs, the category — and links to it; `name` tells the link of
 * one side from the other's. Without it (one-sided transfers, doubtful pairs) one line of text, as before.
 */
export function Side({
  side: s,
  names,
  label,
  details,
}: {
  side: { accountId: string; date: string; amount: { amount: string; currency: string } } & {
    transactionId: string;
    description?: string | null;
    counterparty?: string | null;
    categoryId?: string | null;
  };
  names: ReadonlyMap<string, string>;
  label?: MessageKey | undefined;
  details?: { categories: ReadonlyMap<string, string>; name: MessageKey } | undefined;
}) {
  const { t, locale } = useI18n();
  const account = names.get(s.accountId) ?? "—";
  const date = formatDate(locale, s.date);
  const spoken = speakMoney(locale, s.amount.amount, s.amount.currency, { signed: true });
  const text = details
    ? s.counterparty || s.description || t("accountCard.tx.noCounterparty")
    : (s.description ?? s.counterparty ?? null);
  const description =
    details && s.counterparty && s.description && !same(s.description, s.counterparty) ? s.description : null;
  const category = details && s.categoryId ? details.categories.get(s.categoryId) : undefined;
  return (
    <div className={details ? "pairs-side pairs-side-detailed" : "pairs-side"}>
      {label ? <p className="pairs-side-label ws-text-caption">{t(label)}</p> : null}
      <p className="pairs-side-where">
        {account} · {date}
      </p>
      {text ? <p className={details ? "pairs-side-name" : "pairs-side-text"}>{text}</p> : null}
      <p className="pairs-side-amount ws-tabular">
        <span aria-label={spoken}>
          {formatMoney(locale, s.amount.amount, s.amount.currency, { signed: true })}
        </span>
      </p>
      {description ? <p className="pairs-side-text pairs-side-description">{description}</p> : null}
      {category ? (
        <p className="pairs-side-category">
          <Badge label={category} tone="neutral" />
        </p>
      ) : null}
      {details ? (
        <p className="pairs-side-link">
          <a
            className="pairs-side-open"
            href={hrefFor(transactionPath(s.transactionId))}
            aria-label={t("pairs.side.openLabel", { side: t(details.name), account, date, amount: spoken })}
          >
            {t("pairs.side.open")}
          </a>
        </p>
      ) : null}
    </div>
  );
}

/** «Підтверджені» (FR 18): the confirmed pairs of every kind, each with «Роз'єднати» that switches on `pairKind`. */
function ConfirmedPart({
  confirmed: { state, reload },
  onChanged,
}: {
  confirmed: ReturnType<typeof useConfirmed>;
  onChanged: () => void;
}) {
  const { t } = useI18n();
  if (state.kind === "loading")
    return (
      <div aria-busy="true" aria-label={t("pairs.loading")}>
        <Skeleton variant="block" lines={3} height={168} />
      </div>
    );
  if (state.kind === "error" || state.kind === "off")
    return (
      <ErrorState
        text={t("pairs.confirmed.error")}
        code={state.kind === "error" ? state.supportId : undefined}
        onRetry={reload}
      />
    );
  if (state.data.pairs.items.length === 0)
    return (
      <EmptyState
        placement="block"
        title={t("pairs.confirmed.empty.title")}
        text={t("pairs.confirmed.empty.text")}
      />
    );
  return (
    <ul className="pairs-list">
      {state.data.pairs.items.map((p) => (
        <li key={`${p.pairKind}:${p.id}`}>
          <ConfirmedCard
            pair={p}
            names={state.data.names}
            categories={state.data.categories}
            onDone={onChanged}
          />
        </li>
      ))}
    </ul>
  );
}

function ConfirmedCard({
  pair: p,
  names,
  categories,
  onDone,
}: {
  pair: ConfirmedPair;
  names: ReadonlyMap<string, string>;
  categories: ReadonlyMap<string, string>;
  onDone: () => void;
}) {
  const { t, locale } = useI18n();
  const api = useAuthApi();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<ReturnType<typeof pairFailure> | null>(null);
  const run = async () => {
    if (busy) return;
    setBusy(true);
    setFailure(null);
    const o = await unpair(api, p);
    setBusy(false);
    if (o.ok) onDone();
    else setFailure(pairFailure(o));
  };
  const kind = t(KIND[p.pairKind]);
  const difference = p.currencyDifference;
  const loss = difference?.amount.startsWith("-") ?? false;
  const nonZero = (a: string) => !/^[-+]?0*(\.0*)?$/.test(a);
  return (
    <article
      className="ws-card pairs-card"
      aria-label={`${kind}: ${p.outflow.amount.currency} → ${p.inflow.amount.currency}`}
    >
      <header className="pairs-head">
        <h3 className="ws-text-heading-3">{kind}</h3>
        {p.joinedBySystem ? <Badge label={t("pairs.confirmed.bySystem")} tone="info" /> : null}
      </header>
      <div className="pairs-sides">
        <Side
          side={p.outflow}
          names={names}
          label={SIDES[p.pairKind]?.[0]}
          details={{ categories, name: SIDES[p.pairKind]?.[0] ?? DIRECTIONS[0] }}
        />
        <span className="pairs-arrow" aria-hidden="true">
          →
        </span>
        <Side
          side={p.inflow}
          names={names}
          label={SIDES[p.pairKind]?.[1]}
          details={{ categories, name: SIDES[p.pairKind]?.[1] ?? DIRECTIONS[1] }}
        />
      </div>
      {p.fee ? (
        <p className="pairs-fee">
          <span aria-hidden="true">! </span>
          {t("pairs.confirmed.fee", { amount: formatMoney(locale, p.fee.amount, p.fee.currency) })}
        </p>
      ) : difference && nonZero(difference.amount) ? (
        <p className="pairs-fee">
          <span aria-hidden="true">! </span>
          {t(loss ? "pairs.confirmed.loss" : "pairs.confirmed.gain", {
            amount: formatMoney(locale, difference.amount.replace(/^-/, ""), difference.currency),
          })}
        </p>
      ) : null}
      {failure ? (
        <p className="pairs-error" role="alert">
          {t(failure.key)}
          {failure.code ? ` ${t("state.error.code", { code: failure.code })}` : ""}
        </p>
      ) : null}
      <div className="pairs-actions">
        <Button label={t("pairs.unpair")} loading={busy} onClick={() => void run()} />
      </div>
    </article>
  );
}

const ONE_WAY_EVIDENCE: Readonly<Record<string, MessageKey>> = {
  "card-payment": "pairs.oneWay.evidence.cardPayment",
  "transfer-words": "pairs.oneWay.evidence.transferWords",
  "own-account-words": "pairs.oneWay.evidence.ownAccountWords",
  "own-account-number": "pairs.oneWay.evidence.ownAccountNumber",
};

/** «Односторонні» (FR 14, FR 15, FR 18, FR 22): the flagged and the marked one-sided transfers with «Це переказ» / «Це не переказ». */
type Pick = (item: OneSidedTransfer, kind: string) => ReactNode;

function OneSidedPart(props: { oneSided: ReturnType<typeof useOneSided>; onRescan: () => void; pick: Pick }) {
  const { t } = useI18n();
  return (
    <>
      <p className="ws-muted" role="status">
        {t("pairs.oneWay.hint")}
      </p>
      <OneSidedBody {...props} />
    </>
  );
}

function OneSidedBody({
  oneSided,
  onRescan,
  pick,
}: {
  oneSided: ReturnType<typeof useOneSided>;
  onRescan: () => void;
  pick: Pick;
}) {
  const { t } = useI18n();
  const { state, reload } = oneSided;
  if (state.kind === "loading")
    return (
      <div aria-busy="true" aria-label={t("pairs.loading")}>
        <Skeleton variant="block" lines={3} height={168} />
      </div>
    );
  if (state.kind === "error" || state.kind === "off")
    return (
      <ErrorState
        text={t("pairs.oneWay.error")}
        code={state.kind === "error" ? state.supportId : undefined}
        onRetry={reload}
      />
    );
  if (state.data.list.items.length === 0)
    return (
      <EmptyState
        placement="block"
        title={t("pairs.oneWay.empty.title")}
        text={t("pairs.oneWay.empty.text")}
        primary={{ label: t("pairs.rescan"), onClick: onRescan }}
      />
    );
  return (
    <ul className="pairs-list">
      {state.data.list.items.map((item) => (
        <li key={item.transactionId}>
          <OneSidedCard
            pick={pick(item, t("pairs.oneWay.kind"))}
            item={item}
            names={state.data.names}
            onDone={reload}
          />
        </li>
      ))}
    </ul>
  );
}

function OneSidedCard({
  pick,
  item,
  names,
  onDone,
}: {
  pick: ReactNode;
  item: OneSidedTransfer;
  names: ReadonlyMap<string, string>;
  onDone: () => void;
}) {
  const { t } = useI18n();
  const api = useAuthApi();
  const [busy, setBusy] = useState<boolean | null>(null);
  const [failure, setFailure] = useState<ReturnType<typeof pairFailure> | null>(null);
  const run = async (isTransfer: boolean) => {
    if (busy !== null) return;
    setBusy(isTransfer);
    setFailure(null);
    const o = await setOneSided(api, item.transactionId, isTransfer);
    setBusy(null);
    if (o.ok) onDone();
    else setFailure(pairFailure(o));
  };
  const marked = item.state === "marked";
  // «платіж на картку» is the badge above; the other evidence is the list «Чому ці операції».
  const why = item.evidence.filter((e) => e !== "card-payment" && ONE_WAY_EVIDENCE[e]);
  return (
    <article className="ws-card pairs-card" aria-label={`${t("pairs.oneWay.kind")}: ${item.amount.currency}`}>
      <header className="pairs-head">
        {pick}
        <h3 className="ws-text-heading-3">{t("pairs.oneWay.kind")}</h3>
        <Badge
          label={t(marked ? "pairs.oneWay.state.marked" : "pairs.oneWay.state.flagged")}
          tone={marked ? "positive" : "attention"}
        />
        {item.evidence.includes("card-payment") ? (
          <Badge label={t("pairs.oneWay.evidence.cardPayment")} tone="neutral" />
        ) : null}
      </header>
      <div className="pairs-sides">
        <Side side={item} names={names} />
      </div>
      <p className="pairs-fee">{t(marked ? "pairs.oneWay.note.marked" : "pairs.oneWay.note.flagged")}</p>
      {why.length > 0 ? (
        <section aria-label={t("pairs.why")}>
          <p className="pairs-why ws-muted">{t("pairs.why")}</p>
          <ul className="pairs-evidence">
            {why.map((e) => (
              <li key={e}>{t(ONE_WAY_EVIDENCE[e]!)}</li>
            ))}
          </ul>
        </section>
      ) : null}
      {failure ? (
        <p className="pairs-error" role="alert">
          {t(failure.key)}
          {failure.code ? ` ${t("state.error.code", { code: failure.code })}` : ""}
        </p>
      ) : null}
      <div className="pairs-actions">
        <Button
          label={t("pairs.oneWay.isNotTransfer")}
          loading={busy === false}
          onClick={() => void run(false)}
        />
        {marked ? null : (
          <Button
            label={t("pairs.oneWay.isTransfer")}
            variant="primary"
            loading={busy === true}
            onClick={() => void run(true)}
          />
        )}
      </div>
      {marked ? null : <p className="pairs-why ws-muted">{t("pairs.oneWay.explain")}</p>}
    </article>
  );
}
