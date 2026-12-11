import { useT } from "@willowsum/i18n";
import { SkeletonShapes } from "@willowsum/ui";
import { PlanGrid, PlanRegion } from "../planning/PlanGrid.tsx";

/** The days of the calendar's month grid: seven columns, five weeks. */
const DAYS = Array.from({ length: 35 }, (_, i) => i);

/**
 * BUD-07@PoC (loading), CMP-22@PoC, Е-5 № 53 and rule 5: while the data loads the page shows the layout it will have —
 * the calendar on 8 columns (a grid of days), «Підсумок» and «Найближчі» on 4 (text lines and list rows), the table of
 * payments on 12 (a header and rows) — in the same regions, so nothing moves when the data arrives. One announcement
 * («Завантаження») for the page; the shapes are hidden from screen readers.
 */
export function RecurringSkeleton() {
  const t = useT();
  return (
    <div aria-busy="true">
      <span role="status" className="ws-visually-hidden">
        {t("skeleton.loading")}
      </span>
      <PlanGrid page="recurring">
        <PlanRegion name="calendar" span={8}>
          <section className="ws-card rec-card rec-skeleton" aria-hidden="true">
            <SkeletonShapes variant="text" count={1} />
            <div className="rec-skeleton-days">
              {DAYS.map((d) => (
                <span key={d} className="ws-skeleton ws-skeleton--block" />
              ))}
            </div>
          </section>
        </PlanRegion>
        <div className="plan-region plan-span-4 plan-stack" data-plan-region="side">
          <PlanRegion name="summary" span={12}>
            <section className="ws-card rec-card rec-skeleton" aria-hidden="true">
              <SkeletonShapes variant="text" count={3} />
            </section>
          </PlanRegion>
          <PlanRegion name="upcoming" span={12}>
            <section className="ws-card rec-card rec-skeleton" aria-hidden="true">
              <SkeletonShapes variant="row" count={3} />
            </section>
          </PlanRegion>
        </div>
        <PlanRegion name="details" span={12}>
          <section className="ws-card rec-card rec-skeleton" aria-hidden="true">
            <SkeletonShapes variant="text" count={1} />
            <SkeletonShapes variant="row" count={5} />
          </section>
        </PlanRegion>
      </PlanGrid>
    </div>
  );
}
