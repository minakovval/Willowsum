import { useT } from "@willowsum/i18n";
import { SkeletonShapes } from "@willowsum/ui";

/** The loaded list shows at most this many rows of a page in the skeleton (the default page is 25). */
const MAX_ROWS = 25;

/**
 * FIN-03@PoC (loading), CMP-22@PoC and Е-5 rule 5: while the list is read the page shows the layout it will have
 * under the toolbar — the strip of totals («Надходження», «Списання», «Різниця»), the header of the table and the
 * rows of the page — so nothing moves when the transactions arrive. One announcement («Завантаження») for the
 * list; the shapes are hidden from screen readers.
 */
export function TransactionsSkeleton({ rows }: { rows: number }) {
  const t = useT();
  return (
    <div className="tx-table tx-skeleton" aria-busy="true">
      <span role="status" className="ws-visually-hidden">
        {t("skeleton.loading")}
      </span>
      <div className="tx-totals tx-skeleton-totals" aria-hidden="true">
        {[0, 1, 2].map((i) => (
          <span key={i} className="ws-skeleton tx-skeleton-total" />
        ))}
      </div>
      <span className="ws-skeleton tx-skeleton-head" aria-hidden="true" />
      <SkeletonShapes variant="row" count={Math.min(Math.max(rows, 1), MAX_ROWS)} />
    </div>
  );
}
