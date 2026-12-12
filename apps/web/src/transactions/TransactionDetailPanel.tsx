import { useEffect, useId, useRef } from "react";
import { useT } from "@willowsum/i18n";
import { IconButton, Skeleton } from "@willowsum/ui";
import { Card, counterpartyOf, LoadError } from "./TransactionDetailPage.tsx";
import { loadDetail, useLoaded } from "./detail.ts";

/**
 * DS-01@PoC AC20 (S-047, canvas PocMoneyTxDetail): the details of a transaction opened from a row of the list as a panel
 * on the right, with «×» and its own scrolling; the list stays on the left. Focus goes into the panel when it opens
 * and Esc or «×» close it (a window, a menu or a tooltip open inside takes its own Esc first); the list then puts the
 * focus back on the row.
 */
export function TransactionDetailPanel({
  transactionId,
  onClose,
  onChanged,
}: {
  transactionId: string;
  onClose: () => void;
  /** A change made in the panel (a split, a category, a tag…): the list reads its rows again. */
  onChanged: () => void;
}) {
  const t = useT();
  const { state, retry, update } = useLoaded(transactionId, loadDetail);
  const ref = useRef<HTMLElement>(null);
  const titleId = useId();
  // Another row is another panel: the focus moves in again.
  useEffect(() => ref.current?.focus({ preventScroll: true }), [transactionId]);
  const title = state.kind === "ready" ? counterpartyOf(t, state.data) : t("page.transaction");
  return (
    <aside
      ref={ref}
      className="txd-panel"
      aria-labelledby={state.kind === "ready" ? undefined : titleId}
      aria-label={state.kind === "ready" ? title : undefined}
      tabIndex={-1}
      onKeyDown={(e) => {
        if (e.key !== "Escape" || e.defaultPrevented) return;
        // A dialog, a menu or a tooltip inside the panel took this Esc already.
        const inner = (e.target as HTMLElement).closest(
          "dialog, [role='menu'], [role='listbox'], [role='tooltip']",
        );
        if (inner) return;
        e.stopPropagation();
        onClose();
      }}
    >
      {state.kind === "ready" ? (
        <Card
          data={state.data}
          reload={() => {
            retry();
            onChanged();
          }}
          replace={(transaction) => {
            update((d) => ({ ...d, transaction }));
            onChanged();
          }}
          panel={{ onClose }}
        />
      ) : (
        <section className="ws-card txd">
          <div className="txd-head">
            <div className="txd-head-row">
              <h2 id={titleId} className="ws-text-heading-2 txd-name txd-title">
                {title}
              </h2>
              <IconButton icon="close" label={t("shell.close")} onClick={onClose} />
            </div>
          </div>
          {state.kind === "loading" ? (
            <Skeleton variant="row" lines={4} />
          ) : state.kind === "missing" ? (
            <p role="alert">{t("txDetail.panel.missing")}</p>
          ) : (
            <LoadError body={t("txDetail.error.body")} supportId={state.supportId} retry={retry} />
          )}
        </section>
      )}
    </aside>
  );
}
