import { useId, useState, type ReactNode } from "react";
import { formatDate, formatMoney, formatNumber, speakMoney, useI18n, type MessageKey } from "@willowsum/i18n";
import { Badge, Button, EmptyState, ErrorState } from "@willowsum/ui";
import { useAuthApi } from "../auth/api.ts";
import { transactionPath } from "../routing/routes.ts";
import { hrefFor } from "../routing/useHashPath.ts";
import {
  confirmPair,
  dismissProposal,
  dismissPurchases,
  pairFailure,
  type Proposal,
  type Purchase,
  type usePairs,
} from "./pairs.ts";
import {
  DIRECTIONS,
  ErrorRow,
  KIND,
  PairAmount,
  PairsLoading,
  PairsTable,
  same,
  sameSum,
  Side,
  SIDES,
  useRowFocus,
  useRowName,
} from "./pairsTable.tsx";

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
const CONFIDENCE: Readonly<Record<Proposal["confidence"], MessageKey>> = {
  high: "pairs.confidence.high",
  medium: "pairs.confidence.medium",
  low: "pairs.confidence.low",
};
/** IMP-03 п. 3: from this score the word is «висока» unless the server holds it lower. */
const HIGH_SCORE = 80;
/**
 * The word without the score: a row with a list, and a word the server held below what its score says (FR 30) — «Середня ·
 * 100» would contradict itself. «Висока» is never held below.
 */
const CONFIDENCE_WORD: Readonly<Partial<Record<Proposal["confidence"], MessageKey>>> = {
  medium: "pairs.confidence.medium.word",
  low: "pairs.confidence.low.word",
};

// A refund keeps its row while the purchases offered for it change (FR 31).
const keyOf = (p: Proposal) =>
  p.pairKind === "refund" ? p.inflow.transactionId : `${p.outflow.transactionId}:${p.inflow.transactionId}`;

/** «Пропозиції» (FR 10, FR 11, FR 18): the open proposals, a row each. */
export function ProposalsPart({
  pairs: { state, reload, reloading },
  pick,
  onRescan,
  onChanged,
}: {
  pairs: ReturnType<typeof usePairs>;
  /** The checkbox of a row; null — no bulk actions, no column. */
  pick: ((item: Proposal, kind: string) => ReactNode) | null;
  onRescan: () => void;
  onChanged: () => void;
}) {
  const { t } = useI18n();
  const focus = useRowFocus(state.kind === "ready" ? state.data : null);
  if (state.kind === "loading") return <PairsLoading />;
  if (state.kind === "error" || state.kind === "off")
    return (
      <ErrorState
        text={t("pairs.error.title")}
        code={state.kind === "error" ? state.supportId : undefined}
        onRetry={reload}
        retrying={reloading}
      />
    );
  if (state.data.proposals.items.length === 0)
    return (
      <EmptyState
        placement="block"
        title={t("pairs.empty.title")}
        text={t("pairs.empty.text")}
        primary={{ label: t("pairs.rescan"), onClick: onRescan }}
      />
    );
  return (
    <PairsTable
      nameKey="pairs.part.proposals"
      body={focus.body}
      columns={[
        pick ? { heading: "pairs.column.pick", className: "pairs-col-pick", hidden: true } : null,
        { heading: "pairs.column.first", className: "pairs-col-side" },
        { heading: "pairs.column.second", className: "pairs-col-side" },
        { heading: "pairs.column.amount", className: "pairs-col-amount" },
        { heading: "pairs.column.why", className: "pairs-col-why" },
        { heading: "pairs.column.actions", className: "pairs-col-actions", hidden: true },
      ]}
    >
      {state.data.proposals.items.map((p, index) => (
        <ProposalRow
          key={keyOf(p)}
          rowKey={keyOf(p)}
          pick={pick ? pick(p, t(KIND[p.pairKind])) : null}
          proposal={p}
          names={state.data.names}
          categories={state.data.categories}
          onDone={() => {
            focus.remember(index, keyOf(p));
            onChanged();
          }}
        />
      ))}
    </PairsTable>
  );
}

function ProposalRow({
  rowKey,
  pick,
  proposal: p,
  names,
  categories,
  onDone,
}: {
  rowKey: string;
  pick: ReactNode;
  proposal: Proposal;
  names: ReadonlyMap<string, string>;
  categories: ReadonlyMap<string, string>;
  onDone: () => void;
}) {
  const { t, locale } = useI18n();
  const api = useAuthApi();
  const rowName = useRowName();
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
    // A list's «Не пара» may have rejected some of its purchases before failing: the row is read again (FR 31).
    if (o.ok || (kind === "dismiss" && purchases)) onDone();
  };
  const kind = t(KIND[p.pairKind]);
  const out = (chosen ?? p.outflow).amount;
  const inn = p.inflow.amount;
  const once = sameSum(out, inn);
  const difference = p.difference;
  const loss = difference?.amount.startsWith("-") ?? false;
  const named = (action: string) =>
    t("pairs.actionFor", { action, row: rowName(kind, purchases ? p.inflow : p.outflow) });
  return (
    <>
      <tr role="row" data-key={rowKey} aria-label={`${kind}: ${out.currency} → ${inn.currency}`}>
        {pick ? (
          <td role="cell" className="pairs-cell-pick">
            {pick}
          </td>
        ) : null}
        {purchases ? (
          <>
            {/* FR 31: the refund stands first, then the list of the purchases that fit it. */}
            <td role="cell" data-label={t("pairs.column.first")}>
              <Side
                side={p.inflow}
                names={names}
                categories={categories}
                label={SIDES.refund?.[1]}
                name="pairs.side.refund"
                hiddenAmount={once}
              />
            </td>
            <td role="cell" data-label={t("pairs.column.second")}>
              <PurchaseChoice
                purchases={purchases}
                names={names}
                categories={categories}
                chosenId={chosen?.transactionId}
                onChoose={setChosenId}
              />
            </td>
          </>
        ) : (
          (["outflow", "inflow"] as const).map((direction, i) => (
            <td
              key={direction}
              role="cell"
              data-label={t(i === 0 ? "pairs.column.first" : "pairs.column.second")}
            >
              <Side
                side={p[direction]}
                names={names}
                categories={categories}
                label={SIDES[p.pairKind]?.[i]}
                name={SIDES[p.pairKind]?.[i] ?? DIRECTIONS[i]!}
                hiddenAmount={once}
              />
            </td>
          ))
        )}
        <td role="cell" className="pairs-cell-amount ws-tabular" data-label={t("pairs.column.amount")}>
          <div>
            <PairAmount out={out} inn={inn} />
          </div>
        </td>
        <td role="cell" data-label={t("pairs.column.why")}>
          <div className="pairs-why-cell">
            <div className="pairs-head">
              <h3 className="pairs-kind">{kind}</h3>
              <Badge label={badge} tone={confidence === "high" ? "positive" : "attention"} />
              {!purchases && p.ambiguousWith.length > 0 ? (
                <Badge label={t("pairs.ambiguous", { count: p.ambiguousWith.length })} tone="neutral" />
              ) : null}
            </div>
            {p.kind === "same-currency" && p.fee ? (
              <p className="pairs-difference">
                <span aria-hidden="true">! </span>
                {t("pairs.fee", { amount: formatMoney(locale, p.fee.amount, p.fee.currency) })}
              </p>
            ) : null}
            {p.kind === "cross-currency" ? (
              <div className="pairs-difference">
                {difference && !/^[-+]?0*(\.0*)?$/.test(difference.amount) ? (
                  <p>
                    <span aria-hidden="true">! </span>
                    {t(loss ? "pairs.difference.loss" : "pairs.difference.gain", {
                      amount: formatMoney(locale, difference.amount.replace(/^-/, ""), difference.currency),
                    })}
                  </p>
                ) : null}
                <p>
                  {p.bankRate ? t("pairs.rate.bank", { rate: formatNumber(locale, p.bankRate) }) : null}
                  {p.bankRate && p.rate ? " · " : null}
                  {p.rate ? t("pairs.rate.reference", { rate: formatNumber(locale, p.rate.rate) }) : null}
                  {!p.bankRate && !p.rate ? t("pairs.rate.none") : null}
                </p>
              </div>
            ) : null}
            <ul className="pairs-evidence" aria-label={t("pairs.why")}>
              {evidence.map((e) => (
                <li key={e.code}>{t(EVIDENCE[e.code], { days: e.days ?? 0 })}</li>
              ))}
            </ul>
            {p.pairKind === "refund" || p.pairKind === "hold" ? (
              <p className="ws-muted">
                {t(p.pairKind === "refund" ? "pairs.refund.effect" : "pairs.hold.effect")}
              </p>
            ) : null}
          </div>
        </td>
        <td role="cell" className="pairs-cell-actions">
          <div className="pairs-actions">
            <Button
              label={t("pairs.confirm")}
              ariaLabel={named(t("pairs.confirm"))}
              loading={busy === "confirm"}
              onClick={() => void run("confirm")}
            />
            <Button
              label={t("pairs.dismiss")}
              ariaLabel={named(t("pairs.dismiss"))}
              variant="quiet"
              loading={busy === "dismiss"}
              onClick={() => void run("dismiss")}
            />
          </div>
        </td>
      </tr>
      <ErrorRow failure={failure} columns={pick ? 6 : 5} />
    </>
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
                <span className="pairs-side-name">
                  {c.counterparty || c.description || t("accountCard.tx.noCounterparty")}
                </span>
                {i === 0 ? (
                  <span>
                    <Badge label={t("pairs.choice.likely")} tone="neutral" />
                  </span>
                ) : null}
                <span className="ws-muted pairs-side-where">
                  <span>{account}</span> <span className="pairs-date">{date}</span>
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
