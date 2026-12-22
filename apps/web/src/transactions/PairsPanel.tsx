import { useEffect, useState } from "react";
import { formatDate, formatMoney, formatNumber, speakMoney, useI18n, type MessageKey } from "@willowsum/i18n";
import { Badge, Button, EmptyState, ErrorState, Segmented, Skeleton } from "@willowsum/ui";
import { useAuthApi } from "../auth/api.ts";
import {
  confirmPair,
  dismissProposal,
  pairFailure,
  searchPairs,
  setOneSided,
  unpair,
  useOneSided,
  useConfirmed,
  usePairs,
  type ConfirmedPair,
  type OneSidedTransfer,
  type Proposal,
} from "./pairs.ts";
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
  "other-account-iban": "pairs.evidence.otherAccountIban",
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
const CONFIDENCE: Readonly<Record<Proposal["confidence"], MessageKey>> = {
  high: "pairs.confidence.high",
  medium: "pairs.confidence.medium",
  low: "pairs.confidence.low",
};

export function PairsPanel({ onCount }: { onCount: (count: number) => void }) {
  const { t } = useI18n();
  const api = useAuthApi();
  const { state, reload, reloading } = usePairs();
  const oneSided = useOneSided();
  const confirmed = useConfirmed();
  const [part, setPart] = useState<Part>("proposals");
  const [searching, setSearching] = useState(false);
  const count = state.kind === "ready" ? state.data.proposals.count : null;
  const oneWayCount = oneSided.state.kind === "ready" ? oneSided.state.data.list.count : null;
  const confirmedCount = confirmed.state.kind === "ready" ? confirmed.state.data.pairs.count : null;
  /**
   * After an action every part is read again: a pair takes an operation out of «Односторонні» (AC 11), a confirmed or
   * unpaired one moves between «Пропозиції» and «Підтверджені» (GRID-02@PoC FR 20: each count in the switch is live).
   */
  const reloadBoth = () => {
    reload();
    oneSided.reload();
    confirmed.reload();
  };
  /** «Шукати пари знову» (FR 18, FR 23): the server searches over every free operation, then both lists are read again. */
  const rescan = async () => {
    if (searching) return;
    setSearching(true);
    await searchPairs(api);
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
      {part === "confirmed" ? (
        <ConfirmedPart confirmed={confirmed} onChanged={reloadBoth} />
      ) : part === "oneWay" ? (
        <OneSidedPart oneSided={oneSided} onRescan={() => void rescan()} />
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
            <li key={`${p.outflow.transactionId}:${p.inflow.transactionId}`}>
              <ProposalCard proposal={p} names={state.data.names} onDone={reloadBoth} />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function ProposalCard({
  proposal: p,
  names,
  onDone,
}: {
  proposal: Proposal;
  names: ReadonlyMap<string, string>;
  onDone: () => void;
}) {
  const { t, locale } = useI18n();
  const api = useAuthApi();
  const [busy, setBusy] = useState<"confirm" | "dismiss" | null>(null);
  const [failure, setFailure] = useState<ReturnType<typeof pairFailure> | null>(null);
  const run = async (kind: "confirm" | "dismiss") => {
    if (busy) return;
    setBusy(kind);
    setFailure(null);
    const o = await (kind === "confirm" ? confirmPair(api, p) : dismissProposal(api, p));
    setBusy(null);
    if (o.ok) onDone();
    else setFailure(pairFailure(o));
  };
  const kind = t(KIND[p.pairKind]);
  const out = p.outflow.amount;
  const inn = p.inflow.amount;
  const difference = p.difference;
  const loss = difference?.amount.startsWith("-") ?? false;
  return (
    <article className="ws-card pairs-card" aria-label={`${kind}: ${out.currency} → ${inn.currency}`}>
      <header className="pairs-head">
        <h3 className="ws-text-heading-3">{kind}</h3>
        <Badge
          label={t(CONFIDENCE[p.confidence], { score: p.score })}
          tone={p.confidence === "high" ? "positive" : "attention"}
        />
        {p.ambiguousWith.length > 0 ? (
          <Badge label={t("pairs.ambiguous", { count: p.ambiguousWith.length })} tone="neutral" />
        ) : null}
      </header>
      <div className="pairs-sides">
        <Side side={p.outflow} names={names} label={SIDES[p.pairKind]?.[0]} />
        <span className="pairs-arrow" aria-hidden="true">
          →
        </span>
        <Side side={p.inflow} names={names} label={SIDES[p.pairKind]?.[1]} />
      </div>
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
          {p.evidence.map((e) => (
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

export function Side({
  side: s,
  names,
  label,
}: {
  side: { accountId: string; date: string; amount: { amount: string; currency: string } } & {
    description?: string | null;
    counterparty?: string | null;
  };
  names: ReadonlyMap<string, string>;
  label?: MessageKey | undefined;
}) {
  const { t, locale } = useI18n();
  const text = s.description ?? s.counterparty ?? null;
  return (
    <div className="pairs-side">
      {label ? <p className="pairs-side-label ws-text-caption">{t(label)}</p> : null}
      <p className="pairs-side-where">
        {names.get(s.accountId) ?? "—"} · {formatDate(locale, s.date)}
      </p>
      {text ? <p className="pairs-side-text">{text}</p> : null}
      <p className="pairs-side-amount ws-tabular">
        <span aria-label={speakMoney(locale, s.amount.amount, s.amount.currency, { signed: true })}>
          {formatMoney(locale, s.amount.amount, s.amount.currency, { signed: true })}
        </span>
      </p>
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
          <ConfirmedCard pair={p} names={state.data.names} onDone={onChanged} />
        </li>
      ))}
    </ul>
  );
}

function ConfirmedCard({
  pair: p,
  names,
  onDone,
}: {
  pair: ConfirmedPair;
  names: ReadonlyMap<string, string>;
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
      </header>
      <div className="pairs-sides">
        <Side side={p.outflow} names={names} label={SIDES[p.pairKind]?.[0]} />
        <span className="pairs-arrow" aria-hidden="true">
          →
        </span>
        <Side side={p.inflow} names={names} label={SIDES[p.pairKind]?.[1]} />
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
  "other-account-iban": "pairs.evidence.otherAccountIban",
};

/** «Односторонні» (FR 14, FR 15, FR 18, FR 22): the flagged and the marked one-sided transfers with «Це переказ» / «Це не переказ». */
function OneSidedPart(props: { oneSided: ReturnType<typeof useOneSided>; onRescan: () => void }) {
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
}: {
  oneSided: ReturnType<typeof useOneSided>;
  onRescan: () => void;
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
          <OneSidedCard item={item} names={state.data.names} onDone={reload} />
        </li>
      ))}
    </ul>
  );
}

function OneSidedCard({
  item,
  names,
  onDone,
}: {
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
