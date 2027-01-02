import { useCallback, useEffect, useId, useState } from "react";
import { useI18n } from "@willowsum/i18n";
import { Button, Segmented } from "@willowsum/ui";
import { useAuthApi } from "../auth/api.ts";
import { searchPairs, useOneSided, useConfirmed, usePairs } from "./pairs.ts";
import { PairsBulk, PickBox, useBulkEnabled, usePairSelection, type Pickable } from "./pairsBulk.tsx";
import { ConfirmedPart } from "./pairsConfirmed.tsx";
import { OneSidedNotes, OneSidedPart } from "./pairsOneSided.tsx";
import { ProposalsPart } from "./pairsProposals.tsx";
import { TotalLine } from "./pairsTotal.tsx";
import "./pairs.css";

/**
 * S-059 «Пари» (IMP-03@PoC FR 10, FR 11, FR 17, FR 18, FR 20, FR 21; canvas PocMoneyPairs, texts PocMoneyPairsTexts): the tab «Пари · N»
 * of «Транзакції» — a segmented switch «Пропозиції · N» · «Односторонні · N» · «Підтверджені · N» (a radio group, not tabs; GRID-02@PoC FR 20) and the
 * table of the open proposals, one row a pair (ux-guide 1.1), (transfers, exchanges, refunds, holds) with «Підтвердити» and «Не пара», and «Підтверджені» with «Роз'єднати». There is no «Поєднати вручну» (FR 24, AC22): a manual pair
 * is «Позначити як переказ» in the details of a transaction. The board's card «Переказ брокеру» and the fee text for
 * USD→EUR are left out (#459 item 1): the currency difference is a loss or a gain (FR 21).
 */
type Part = "proposals" | "oneWay" | "confirmed";

/**
 * The part of the tab is kept on the history entry, so that Back from an operation opened by a side returns to it; a fresh
 * visit of the tab starts at «Пропозиції».
 */
function storedPart(): Part {
  const stored = (window.history.state as { pairsPart?: unknown } | null)?.pairsPart;
  return stored === "oneWay" || stored === "confirmed" ? stored : "proposals";
}
export function PairsPanel({ onCount }: { onCount: (count: number) => void }) {
  const { t } = useI18n();
  const api = useAuthApi();
  const pairs = usePairs();
  const { state, reload, reloading } = pairs;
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
  const noteId = useId();
  const notes = { explain: `${noteId}explain`, flagged: `${noteId}flagged` };
  const pick = (item: Pickable["items"][number], kind: string) => (
    <PickBox
      item={item}
      kind={kind}
      checked={selection.selected.has("pairKind" in item ? item.id : item.transactionId)}
      onToggle={selection.toggle}
    />
  );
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
      {part === "oneWay" && oneSided.state.kind === "ready" ? (
        <OneSidedNotes items={oneSided.state.data.list.items} ids={notes} />
      ) : null}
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
        <OneSidedPart
          oneSided={oneSided}
          notes={notes}
          onRescan={() => void rescan()}
          pick={bulk ? pick : null}
        />
      ) : (
        <ProposalsPart
          pairs={pairs}
          pick={bulk ? pick : null}
          onRescan={() => void rescan()}
          onChanged={reloadBoth}
        />
      )}
    </div>
  );
}
