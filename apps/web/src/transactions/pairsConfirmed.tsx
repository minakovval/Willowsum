import { useState } from "react";
import { formatMoney, formatNumber, useI18n } from "@willowsum/i18n";
import { Badge, Button, EmptyState, ErrorState } from "@willowsum/ui";
import { Decimal } from "@willowsum/domain-kernel";
import { useAuthApi } from "../auth/api.ts";
import { pairFailure, unpair, type ConfirmedPair, type useConfirmed } from "./pairs.ts";
import {
  DIRECTIONS,
  ErrorRow,
  KIND,
  PairAmount,
  PairsLoading,
  PairsTable,
  sameSum,
  Side,
  SIDES,
  useRowFocus,
  useRowName,
} from "./pairsTable.tsx";

const keyOf = (p: ConfirmedPair) => `${p.pairKind}:${p.id}`;

/** «Підтверджені» (FR 18): the confirmed pairs of every kind, each with «Роз'єднати» that switches on `pairKind`. */
export function ConfirmedPart({
  confirmed: { state, reload },
  onChanged,
}: {
  confirmed: ReturnType<typeof useConfirmed>;
  onChanged: () => void;
}) {
  const { t } = useI18n();
  const focus = useRowFocus(state.kind === "ready" ? state.data : null);
  if (state.kind === "loading") return <PairsLoading />;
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
    <PairsTable
      nameKey="pairs.part.confirmed"
      body={focus.body}
      columns={[
        { heading: "pairs.column.first", className: "pairs-col-side" },
        { heading: "pairs.column.second", className: "pairs-col-side" },
        { heading: "pairs.column.amount", className: "pairs-col-amount" },
        { heading: "pairs.column.why", className: "pairs-col-why" },
        { heading: "pairs.column.actions", className: "pairs-col-actions", hidden: true },
      ]}
    >
      {state.data.pairs.items.map((p, index) => (
        <ConfirmedRow
          key={keyOf(p)}
          pair={p}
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

function ConfirmedRow({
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
  const rowName = useRowName();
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
    <>
      <tr
        role="row"
        data-key={keyOf(p)}
        aria-label={`${kind}: ${p.outflow.amount.currency} → ${p.inflow.amount.currency}`}
      >
        {(["outflow", "inflow"] as const).map((direction, i) => (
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
              hiddenAmount={sameSum(p.outflow.amount, p.inflow.amount)}
            />
          </td>
        ))}
        <td role="cell" className="pairs-cell-amount ws-tabular" data-label={t("pairs.column.amount")}>
          <div>
            <PairAmount out={p.outflow.amount} inn={p.inflow.amount} />
          </div>
        </td>
        <td role="cell" data-label={t("pairs.column.why")}>
          <div className="pairs-why-cell">
            <div className="pairs-head">
              <h3 className="pairs-kind">{kind}</h3>
              {p.joinedBySystem ? <Badge label={t("pairs.confirmed.bySystem")} tone="info" /> : null}
            </div>
            {p.fee || (difference && nonZero(difference.amount)) || p.rate ? (
              <div className="pairs-difference">
                {p.fee ? (
                  <p>
                    <span aria-hidden="true">! </span>
                    {t("pairs.confirmed.fee", { amount: formatMoney(locale, p.fee.amount, p.fee.currency) })}
                  </p>
                ) : difference && nonZero(difference.amount) ? (
                  <p>
                    <span aria-hidden="true">! </span>
                    {t(loss ? "pairs.confirmed.loss" : "pairs.confirmed.gain", {
                      amount: formatMoney(locale, difference.amount.replace(/^-/, ""), difference.currency),
                    })}
                  </p>
                ) : null}
                {p.rate ? (
                  <p>
                    {/* This list's rate is 1 unit of the inflow's currency in the outflow's: both are named. */}
                    {t("pairs.confirmed.rate", {
                      from: p.inflow.amount.currency,
                      to: p.outflow.amount.currency,
                      rate: formatNumber(locale, new Decimal(p.rate.rate).toSignificantDigits(5).toFixed()),
                    })}
                  </p>
                ) : null}
              </div>
            ) : null}
          </div>
        </td>
        <td role="cell" className="pairs-cell-actions">
          <div className="pairs-actions">
            <Button
              label={t("pairs.unpair")}
              ariaLabel={t("pairs.actionFor", { action: t("pairs.unpair"), row: rowName(kind, p.outflow) })}
              loading={busy}
              onClick={() => void run()}
            />
          </div>
        </td>
      </tr>
      <ErrorRow failure={failure} columns={5} />
    </>
  );
}
