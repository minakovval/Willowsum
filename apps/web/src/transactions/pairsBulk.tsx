import { useEffect, useId, useState } from "react";
import { formatDate, formatMoney, useI18n } from "@willowsum/i18n";
import { Button, Checkbox, SelectionBar, type SelectionSum } from "@willowsum/ui";
import { outcome, useAuthApi } from "../auth/api.ts";
import { BulkBanner } from "./BulkBanner.tsx";
import { BulkRunDialog, SummaryBox } from "./BulkDialog.tsx";
import {
  issueReasonsText,
  PAIR_ACTIONS,
  pairActionOf,
  skippedCount,
  useBulkProgress,
  type BulkSelection,
  type PairAction,
} from "./bulk.ts";
import type { OneSidedTransfer, PairTotals, Proposal } from "./pairs.ts";

/**
 * IMP-03@PoC FR 32–34: the selection of «Пропозиції» and «Односторонні», its sum and its bulk actions, on the parts of
 * the panel of «Транзакції» (CMP-73, S-036). Behind `data.bulk_actions`.
 */
export type Pickable =
  | { readonly part: "proposals"; readonly items: readonly Proposal[] }
  | { readonly part: "oneWay"; readonly items: readonly OneSidedTransfer[] };

export const pickId = (item: Proposal | OneSidedTransfer) =>
  "pairKind" in item ? item.id : item.transactionId;

/** A failed read counts as off. */
export function useBulkEnabled(): boolean {
  const api = useAuthApi();
  const [on, setOn] = useState(false);
  useEffect(() => {
    let live = true;
    void outcome(api.GET("/v1/me/features")).then((o) => {
      if (live) setOn(o.ok && o.data.features.includes("data.bulk_actions"));
    });
    return () => {
      live = false;
    };
  }, [api]);
  return on;
}

/** The ticked cards of the shown list. A card that has left the list leaves the selection; `clear` — a new part. */
export function usePairSelection(shown: Pickable | null) {
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  if (shown && selected.size > 0) {
    const ids = new Set(shown.items.map(pickId));
    const kept = [...selected].filter((id) => ids.has(id));
    if (kept.length < selected.size) setSelected(new Set(kept));
  }
  return {
    selected,
    toggle: (id: string) => {
      const next = new Set(selected);
      if (!next.delete(id)) next.add(id);
      setSelected(next);
    },
    set: (ids: readonly string[]) => setSelected(new Set(ids)),
    clear: () => setSelected(new Set()),
  };
}

/** The checkbox of one card, named after its operation. */
export function PickBox({
  item,
  kind,
  checked,
  onToggle,
}: {
  item: Proposal | OneSidedTransfer;
  kind: string;
  checked: boolean;
  onToggle: (id: string) => void;
}) {
  const { t, locale } = useI18n();
  const side = "pairKind" in item ? item.outflow : item;
  const name = [
    kind,
    side.counterparty || side.description,
    formatMoney(locale, side.amount.amount, side.amount.currency),
    formatDate(locale, side.date),
  ]
    .filter(Boolean)
    .join(", ");
  return (
    <label className="pairs-pick">
      <input
        type="checkbox"
        className="ws-row-check"
        aria-label={t("pairs.bulk.select", { name })}
        checked={checked}
        onChange={() => onToggle(pickId(item))}
      />
    </label>
  );
}

/** «Сума» of the ticked cards, read from the server; the previous one stays, muted, while the new one is on its way. */
function usePairSelectionSum(shown: Pickable | null, selected: ReadonlySet<string>): SelectionSum[] {
  const { t } = useI18n();
  const api = useAuthApi();
  const picked = shown?.items.filter((i) => selected.has(pickId(i))) ?? [];
  const body =
    picked.length === 0
      ? null
      : shown!.part === "proposals"
        ? {
            part: "proposals" as const,
            proposals: (picked as Proposal[]).map((p) => ({
              pairKind: p.pairKind,
              inflowTransactionId: p.inflow.transactionId,
            })),
          }
        : { part: "one-sided" as const, ids: picked.map(pickId) };
  const key = body ? JSON.stringify(body) : "";
  const [answer, setAnswer] = useState<{ key: string; totals: PairTotals | null }>({
    key: "",
    totals: null,
  });
  useEffect(() => {
    if (key === "") return;
    let live = true;
    void outcome(api.POST("/v1/pair-totals/selection", { body: body! })).then((o) => {
      if (live) setAnswer({ key, totals: o.ok ? o.data : null });
    });
    return () => {
      live = false;
    };
    // `key` carries the body.
  }, [api, key]); // eslint-disable-line react-hooks/exhaustive-deps
  if (key === "") return [];
  const updating = answer.key !== key;
  return (answer.totals?.directions ?? [])
    .filter((d) => d.count > 0)
    .map((d) => ({
      label: t(
        d.direction === "out"
          ? "pairs.total.out"
          : d.direction === "in"
            ? "pairs.total.in"
            : "pairs.bulk.sum",
      ),
      amount: d.amount ? { value: d.amount.amount, currency: d.amount.currency } : null,
      approximate: d.approximate,
      note: d.withoutRateCount > 0 ? t("pairs.total.withoutRate", { count: d.withoutRateCount }) : undefined,
      updating,
    }));
}

/** The part of «Пари» an action is done in; null — an action of another screen. */
function partOf(action: string): "proposals" | "oneWay" | null {
  const pair = pairActionOf(action);
  if (pair === null) return null;
  return pair.startsWith("proposals.") ? "proposals" : "oneWay";
}

interface Open {
  readonly action: PairAction;
  readonly selection: BulkSelection;
  readonly count: number;
}

export function PairsBulk({
  part,
  shown,
  selection,
  more,
  unambiguousCount,
  onChanged,
}: {
  /** The open part: the report of an action stands only over the list the action was done in. */
  part: "proposals" | "oneWay" | "confirmed";
  /** The list of the open part; null — «Підтверджені» or a list not read yet. */
  shown: Pickable | null;
  selection: ReturnType<typeof usePairSelection>;
  more: boolean;
  unambiguousCount: number;
  onChanged: () => void;
}) {
  const { t } = useI18n();
  const progress = useBulkProgress(onChanged);
  const [open, setOpen] = useState<Open | null>(null);
  const allId = useId();
  const sum = usePairSelectionSum(shown, selection.selected);
  const running = progress.tracked?.report?.status === "running";
  const count = selection.selected.size;
  const total = shown?.items.length ?? 0;
  // Without a report the banner draws nothing but the failed read, which has no list of its own.
  const report = progress.tracked?.report;
  const reportHere = !report || partOf(report.action) === part;
  const run = (action: PairAction) =>
    setOpen({ action, selection: { kind: "ids", ids: [...selection.selected] }, count });
  const actions: readonly PairAction[] =
    shown?.part === "oneWay"
      ? ["transactions.mark-transfer", "transactions.not-a-transfer"]
      : ["proposals.confirm", "proposals.not-pair"];
  const reason = running
    ? t("selection.busy")
    : unambiguousCount === 0
      ? t("pairs.bulk.noneUnambiguous")
      : undefined;
  return (
    <>
      {progress.tracked && reportHere ? (
        <BulkBanner
          tracked={progress.tracked}
          failed={progress.failed}
          reload={progress.reload}
          now={Date.now}
          onChanged={onChanged}
        />
      ) : null}
      {shown && total > 0 ? (
        <div className="pairs-select">
          <Checkbox
            id={allId}
            label={more ? t("pairs.bulk.selectShown", { count: total }) : t("pairs.bulk.selectAll")}
            checked={count === total}
            indeterminate={count > 0 && count < total}
            onChange={() => (count === total ? selection.clear() : selection.set(shown.items.map(pickId)))}
          />
          {/* With a selection the actions of the panel are the ones: «Підтвердити всі» is not beside them. */}
          {shown.part === "proposals" && count === 0 ? (
            <div className="pairs-confirm-all">
              <Button
                label={t("pairs.bulk.confirmAll", { count: unambiguousCount })}
                disabled={reason !== undefined}
                disabledReason={reason}
                reasonInTooltip={running}
                onClick={() =>
                  setOpen({
                    action: "proposals.confirm",
                    selection: { kind: "filter", filter: ["unambiguous.eq:true"], excluded: [] },
                    count: unambiguousCount,
                  })
                }
              />
            </div>
          ) : null}
        </div>
      ) : null}
      {count > 0 ? (
        <div className="pairs-selection">
          <SelectionBar
            count={count}
            sum={sum}
            busy={running}
            actions={actions.map((a) => ({
              id: a,
              label: t(PAIR_ACTIONS[a].label),
              icon: a === "proposals.confirm" || a === "transactions.mark-transfer" ? "check" : "close",
              onSelect: () => run(a),
            }))}
            onClear={() => {
              selection.clear();
              document.getElementById(allId)?.focus();
            }}
          />
        </div>
      ) : null}
      {open ? (
        <PairsDialog
          open={open}
          shown={shown}
          onClose={() => setOpen(null)}
          onStarted={(status) => {
            setOpen(null);
            selection.clear();
            if (status !== "running") onChanged();
          }}
        />
      ) : null}
    </>
  );
}

function PairsDialog({
  open,
  shown,
  onClose,
  onStarted,
}: {
  open: Open;
  shown: Pickable | null;
  onClose: () => void;
  onStarted: (status: string) => void;
}) {
  const { t } = useI18n();
  const keys = PAIR_ACTIONS[open.action];
  const names = new Map(
    (shown?.items ?? []).map((item) => {
      const side = "pairKind" in item ? item.outflow : item;
      return [pickId(item), side.counterparty || side.description || t("accountCard.tx.noCounterparty")];
    }),
  );
  return (
    <BulkRunDialog
      title={t(keys.title, { count: open.count })}
      confirmLabel={t(keys.label)}
      body={{ action: open.action, selection: open.selection, params: {} }}
      limitText={(limit) => t("pairs.bulk.limit", { limit })}
      summary={(preview) => {
        const line = t(keys.summary, { changes: preview.changes });
        const skipped = skippedCount(preview.skipped);
        const invalid = preview.examples.filter((e) => e.reason === "invalid").map((e) => e.issue);
        return (
          <SummaryBox
            preview={preview}
            names={names}
            line={
              skipped > 0
                ? t("pairs.bulk.summary.skipped", {
                    line,
                    skipped,
                    reasons: issueReasonsText(t, preview.skipped, invalid),
                  })
                : line
            }
          />
        );
      }}
      onClose={onClose}
      onStarted={(report) => onStarted(report.status)}
    />
  );
}
