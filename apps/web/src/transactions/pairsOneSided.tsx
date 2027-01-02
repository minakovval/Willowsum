import { useState, type ReactNode } from "react";
import { useI18n, type MessageKey } from "@willowsum/i18n";
import { Badge, Button, EmptyState, ErrorState } from "@willowsum/ui";
import { useAuthApi } from "../auth/api.ts";
import { pairFailure, setOneSided, type OneSidedTransfer, type useOneSided } from "./pairs.ts";
import {
  DIRECTIONS,
  ErrorRow,
  PairsLoading,
  PairsTable,
  Side,
  SignedAmount,
  useRowFocus,
  useRowName,
} from "./pairsTable.tsx";

const ONE_WAY_EVIDENCE: Readonly<Record<string, MessageKey>> = {
  "card-payment": "pairs.oneWay.evidence.cardPayment",
  "transfer-words": "pairs.oneWay.evidence.transferWords",
  "own-account-words": "pairs.oneWay.evidence.ownAccountWords",
  "own-account-number": "pairs.oneWay.evidence.ownAccountNumber",
};

/** The ids of what is said once above the list; the buttons of the rows point to it. */
export interface OneSidedNoteIds {
  readonly explain: string;
  readonly flagged: string;
}

/**
 * What is the same for every row, once and above «Вибрати всі»: how a flagged transaction is counted, and the text of
 * FR 22 beside «Це переказ».
 */
export function OneSidedNotes({ items, ids }: { items: readonly OneSidedTransfer[]; ids: OneSidedNoteIds }) {
  const { t } = useI18n();
  if (items.length === 0) return null;
  return (
    <div className="pairs-notes">
      {items.some((i) => i.state !== "marked") ? (
        <p className="ws-muted" id={ids.flagged}>
          {t("pairs.oneWay.note.flagged")}
        </p>
      ) : null}
      <p className="ws-muted">
        {t("pairs.oneWay.isTransfer")}: <span id={ids.explain}>{t("pairs.oneWay.explain")}</span>
      </p>
    </div>
  );
}

/**
 * «Односторонні» (FR 14, FR 15, FR 18, FR 22): the flagged and the marked one-sided transfers with «Це переказ» / «Це не
 * переказ», a row each. What is the same for every row is `OneSidedNotes`.
 */
export function OneSidedPart({
  oneSided: { state, reload },
  pick,
  onRescan,
  notes,
}: {
  oneSided: ReturnType<typeof useOneSided>;
  notes: OneSidedNoteIds;
  pick: ((item: OneSidedTransfer, kind: string) => ReactNode) | null;
  onRescan: () => void;
}) {
  const { t } = useI18n();
  const focus = useRowFocus(state.kind === "ready" ? state.data : null);
  const items = state.kind === "ready" ? state.data.list.items : [];
  return (
    <>
      {state.kind === "loading" ? (
        <PairsLoading />
      ) : state.kind === "error" || state.kind === "off" ? (
        <ErrorState
          text={t("pairs.oneWay.error")}
          code={state.kind === "error" ? state.supportId : undefined}
          onRetry={reload}
        />
      ) : items.length === 0 ? (
        <EmptyState
          placement="block"
          title={t("pairs.oneWay.empty.title")}
          text={t("pairs.oneWay.empty.text")}
          primary={{ label: t("pairs.rescan"), onClick: onRescan }}
        />
      ) : (
        <PairsTable
          nameKey="pairs.part.oneWay"
          body={focus.body}
          columns={[
            pick ? { heading: "pairs.column.pick", className: "pairs-col-pick", hidden: true } : null,
            { heading: "pairs.column.transaction", className: "pairs-col-wide" },
            { heading: "pairs.column.amount", className: "pairs-col-amount" },
            { heading: "pairs.column.whyOne", className: "pairs-col-why" },
            { heading: "pairs.column.actions", className: "pairs-col-actions", hidden: true },
          ]}
        >
          {items.map((item, index) => (
            <OneSidedRow
              key={item.transactionId}
              pick={pick ? pick(item, t("pairs.oneWay.kind")) : null}
              item={item}
              names={state.data.names}
              notes={notes}
              onDone={() => {
                focus.remember(index, item.transactionId);
                reload();
              }}
            />
          ))}
        </PairsTable>
      )}
    </>
  );
}

function OneSidedRow({
  pick,
  item,
  names,
  notes,
  onDone,
}: {
  pick: ReactNode;
  item: OneSidedTransfer;
  names: ReadonlyMap<string, string>;
  notes: OneSidedNoteIds;
  onDone: () => void;
}) {
  const { t } = useI18n();
  const api = useAuthApi();
  const rowName = useRowName();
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
  // «платіж на картку» is a badge; the other evidence is the list «Чому ці операції».
  const why = item.evidence.filter((e) => e !== "card-payment" && ONE_WAY_EVIDENCE[e]);
  const kind = t("pairs.oneWay.kind");
  const named = (action: string) => t("pairs.actionFor", { action, row: rowName(kind, item) });
  return (
    <>
      <tr role="row" data-key={item.transactionId} aria-label={`${kind}: ${item.amount.currency}`}>
        {pick ? (
          <td role="cell" className="pairs-cell-pick">
            {pick}
          </td>
        ) : null}
        <td role="cell" data-label={t("pairs.column.transaction")}>
          <Side side={item} names={names} name={DIRECTIONS[item.amount.amount.startsWith("-") ? 0 : 1]} />
        </td>
        <td role="cell" className="pairs-cell-amount ws-tabular" data-label={t("pairs.column.amount")}>
          <div className="pairs-sum">
            <SignedAmount value={item.amount} />
          </div>
        </td>
        <td role="cell" data-label={t("pairs.column.whyOne")}>
          <div className="pairs-why-cell">
            <div className="pairs-head">
              <h3 className="pairs-kind">{kind}</h3>
              <Badge
                label={t(marked ? "pairs.oneWay.state.marked" : "pairs.oneWay.state.flagged")}
                tone={marked ? "positive" : "attention"}
              />
              {item.evidence.includes("card-payment") ? (
                <Badge label={t("pairs.oneWay.evidence.cardPayment")} tone="neutral" />
              ) : null}
            </div>
            {why.length > 0 ? (
              <ul className="pairs-evidence" aria-label={t("pairs.why")}>
                {why.map((e) => (
                  <li key={e}>{t(ONE_WAY_EVIDENCE[e]!)}</li>
                ))}
              </ul>
            ) : null}
          </div>
        </td>
        <td role="cell" className="pairs-cell-actions">
          <div className="pairs-actions">
            {marked ? null : (
              <Button
                label={t("pairs.oneWay.isTransfer")}
                ariaLabel={named(t("pairs.oneWay.isTransfer"))}
                describedBy={`${notes.explain} ${notes.flagged}`}
                loading={busy === true}
                onClick={() => void run(true)}
              />
            )}
            <Button
              label={t("pairs.oneWay.isNotTransfer")}
              ariaLabel={named(t("pairs.oneWay.isNotTransfer"))}
              describedBy={marked ? notes.explain : undefined}
              variant="quiet"
              loading={busy === false}
              onClick={() => void run(false)}
            />
          </div>
        </td>
      </tr>
      <ErrorRow failure={failure} columns={pick ? 5 : 4} />
    </>
  );
}
