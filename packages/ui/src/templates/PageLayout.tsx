import { useEffect, useState, type CSSProperties, type ReactNode } from "react";
import { useT } from "@willowsum/i18n";
import { motion } from "../tokens/motion.ts";
import { DelayedShapes, SkeletonShapes } from "../skeleton/Skeleton.tsx";

/** What an area of the page holds: the skeleton draws the form of it (CMP-22 «Вміст»). */
export type LayoutShape =
  | { kind: "table"; rows?: number; columns?: number }
  | { kind: "list"; rows?: number }
  | { kind: "calendar"; weeks?: number }
  | { kind: "text"; lines?: number }
  | { kind: "block"; height?: number };

export interface LayoutArea {
  id: string;
  /** CSS grid line of the area: «1 / span 8». */
  column: string;
  /** CSS grid row: «1», «1 / span 2»; by default the next free row. */
  row?: string;
  shape: LayoutShape;
}

/** The description of a page's layout: the one source of both the page and its skeleton (DS-24@ui-base FR 6). */
export interface PageLayoutDescription {
  /** The number of equal columns of the grid (12 at 1280 px). */
  columns: number;
  areas: readonly LayoutArea[];
}

const DEFAULTS = { table: 8, list: 8, calendar: 5, text: 3, block: 1 } as const;
const TABLE_COLUMNS = 5;

/** How many rows, weeks or bars an area has: the content and the skeleton are built from the same number. */
export function shapeCount(shape: LayoutShape): number {
  const n =
    shape.kind === "table"
      ? shape.rows
      : shape.kind === "list"
        ? shape.rows
        : shape.kind === "calendar"
          ? shape.weeks
          : shape.kind === "text"
            ? shape.lines
            : undefined;
  return Math.max(1, Math.floor(n ?? DEFAULTS[shape.kind]));
}

/** The grid, the places and the sizes of an area, written once and used by the content and by the skeleton alike. */
function areaProps(area: LayoutArea) {
  const style = {
    gridColumn: area.column,
    ...(area.row ? { gridRow: area.row } : {}),
    "--ws-layout-count": shapeCount(area.shape),
    ...(area.shape.kind === "block" && area.shape.height !== undefined
      ? { "--ws-layout-height": `${area.shape.height}px` }
      : {}),
  } as CSSProperties;
  return { "data-area": area.id, "data-shape": area.shape.kind, style };
}

function Grid({
  layout,
  render,
  className,
  busy,
}: {
  layout: PageLayoutDescription;
  render: (area: LayoutArea) => ReactNode;
  className?: string | undefined;
  busy?: boolean;
}) {
  return (
    <div
      className={["ws-layout", className].filter(Boolean).join(" ")}
      style={{ "--ws-layout-columns": layout.columns } as CSSProperties}
      aria-busy={busy || undefined}
    >
      {layout.areas.map((area) => (
        <div key={area.id} className="ws-layout-area" {...areaProps(area)}>
          {render(area)}
        </div>
      ))}
    </div>
  );
}

/**
 * DS-24@ui-base FR 6: the page places its blocks by the layout description: `slots` holds what each area shows.
 * `PageLayoutSkeleton` draws the same grid from the same description, so the places, widths and heights of the areas
 * are the same while it loads and after.
 */
export function PageLayoutGrid({
  layout,
  slots,
  className,
}: {
  layout: PageLayoutDescription;
  slots: Readonly<Record<string, ReactNode>>;
  className?: string | undefined;
}) {
  return <Grid layout={layout} className={className} render={(area) => slots[area.id] ?? null} />;
}

function AreaShape({ shape }: { shape: LayoutShape }) {
  const count = shapeCount(shape);
  switch (shape.kind) {
    case "table": {
      const cols = Array.from({ length: shape.columns ?? TABLE_COLUMNS }, (_, i) => i);
      return (
        <DelayedShapes className="ws-skeleton-table">
          {Array.from({ length: count + 1 }, (_, r) => (
            <span key={r} className="ws-skeleton-table__row" data-head={r === 0 || undefined}>
              {cols.map((c) => (
                <span key={c} className="ws-skeleton" data-width={c === 0 ? "60" : "40"} />
              ))}
            </span>
          ))}
        </DelayedShapes>
      );
    }
    case "calendar":
      return (
        <DelayedShapes className="ws-skeleton-calendar">
          {Array.from({ length: count * 7 }, (_, i) => (
            <span key={i} className="ws-skeleton" />
          ))}
        </DelayedShapes>
      );
    case "list":
      return <SkeletonShapes variant="row" count={count} leading="tile" />;
    case "text":
      return <SkeletonShapes variant="text" count={count} />;
    case "block":
      return <SkeletonShapes variant="block" count={1} height={shape.height} />;
  }
}

/**
 * CMP-22@PoC AC5 / DS-24@ui-base FR 6: the skeleton of a page. The same grid as `PageLayoutGrid`, then inside each
 * area the form of its content (table rows, calendar cells, list rows). One busy region and one «Завантаження» for
 * the whole page, the shapes hidden from screen readers; «Ще завантажується…» after 3 s, out of flow.
 */
export function PageLayoutSkeleton({
  layout,
  slow,
  className,
}: {
  layout: PageLayoutDescription;
  slow?: boolean | undefined;
  className?: string | undefined;
}) {
  const t = useT();
  const [announce, setAnnounce] = useState(false);
  const [late, setLate] = useState(false);
  useEffect(() => {
    const frame = requestAnimationFrame(() => setAnnounce(true));
    const timer = setTimeout(() => setLate(true), motion["duration-skeleton-slow"]);
    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(timer);
    };
  }, []);
  return (
    <div className="ws-layout-skeleton">
      <span role="status" className="ws-visually-hidden">
        {announce ? t("skeleton.loading") : ""}
      </span>
      <Grid layout={layout} className={className} busy render={(area) => <AreaShape shape={area.shape} />} />
      {(slow ?? late) && <p className="ws-skeleton-slow ws-text-body-sm ws-muted">{t("skeleton.slow")}</p>}
    </div>
  );
}
