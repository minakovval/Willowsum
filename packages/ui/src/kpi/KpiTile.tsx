import { useId, useState, type ReactNode } from "react";
import { useT, type DeltaInput } from "@willowsum/i18n";
import { Delta } from "../amount/Delta.tsx";
import { FitAmount } from "../amount/FitAmount.tsx";
import { Icon, type IconName } from "../icons/Icon.tsx";
import { IconButton } from "../icons/IconButton.tsx";
import { TruncatedText } from "../tooltip/Tooltip.tsx";

export type KpiTileState = "ready" | "loading" | "empty" | "error";

export interface KpiTileProps {
  /** The name of the figure («Net worth»), 13/18 px, with the icon before it. */
  label: string;
  icon?: IconName | undefined;
  /** The full value («845 100 €»); the tile never wraps it: it shrinks, then uses `compact` (CMP-07). */
  value: string;
  /** The abbreviated value («12,45 млн €») for when the full one does not fit; `null` when there is none. */
  compact?: string | null | undefined;
  /** The change over the period; left out, the tile shows «—». */
  delta?: DeltaInput | undefined;
  /** A decrease is good (spending, liabilities): the change is then `gain`, not `loss`. */
  lowerIsBetter?: boolean | undefined;
  /** The accessible name: «Net worth: 845 100 €, зростання на 26 200 €, 3,2 % за місяць». */
  name: string;
  state?: KpiTileState | undefined;
  /** `empty`: the short hint instead of the change («Додайте рахунок»). */
  emptyText?: string | undefined;
  /** `error`: what to do again; the tile shows «✕ Помилка» and this button. */
  onRetry?: (() => void) | undefined;
  /** `error`: what happened, in place of the word «Помилка» («Не вдалося прочитати»). */
  errorText?: string | undefined;
  /** An estimate that is out of date: «≈» before the value and this text («Оновлено 12 днів тому») under the label. */
  staleText?: string | undefined;
  /** A link tile: the whole tile is one link. */
  href?: string | undefined;
  /**
   * A short caption in the place of the change, for a tile of a count («5 — без залишку»); a `delta` wins. Plain text,
   * muted, never a colour sign (IMP-08@main-flows FR 14).
   */
  note?: string | undefined;
}

interface Toggle {
  expanded: boolean;
  controls?: string | undefined;
  onToggle: () => void;
}

/**
 * CMP-70@main-flows: one figure with its change (XS widget, 132 px high whatever the data). The label sits top left,
 * the value and the change bottom right. A ready tile is a `section` named `name`; `href` makes it one link; a tile
 * with a `toggle` is one button with `aria-expanded` (see `KpiTileRow`). Loading, empty and error tiles are never
 * interactive: the retry button must not sit inside a link.
 */
export function KpiTile(props: KpiTileProps & { toggle?: Toggle | undefined }) {
  const t = useT();
  const {
    label,
    icon,
    value,
    compact = null,
    delta,
    lowerIsBetter,
    name,
    state = "ready",
    href,
    toggle,
  } = props;
  const inner = (
    <>
      <span className="ws-kpi-label">
        {icon ? <Icon name={icon} size={16} /> : null}
        <TruncatedText text={label} maxLines={2} />
      </span>
      {props.staleText && state === "ready" ? <span className="ws-kpi-stale">{props.staleText}</span> : null}
      <span className="ws-kpi-figure">{renderFigure()}</span>
    </>
  );

  function renderFigure(): ReactNode {
    if (state === "loading")
      return (
        <span className="ws-kpi-skeleton" aria-hidden="true">
          <span className="ws-skeleton ws-kpi-skeleton-bar" data-bar="label" />
          <span className="ws-skeleton ws-kpi-skeleton-bar" data-bar="value" />
          <span className="ws-skeleton ws-kpi-skeleton-bar" data-bar="change" />
        </span>
      );
    if (state === "error")
      return (
        <span className="ws-kpi-error">
          <span className="ws-kpi-error-title" role="alert">
            <span aria-hidden="true">{t("state.error.title").split(" ")[0]} </span>
            {props.errorText ?? t("state.error.title").split(" ").slice(1).join(" ")}
          </span>
          <IconButton icon="play" label={t("state.error.retry")} compact onClick={props.onRetry} />
        </span>
      );
    if (state === "empty")
      return (
        <>
          <span className="ws-kpi-value ws-text-amount-l ws-tabular">–</span>
          {props.emptyText ? <span className="ws-kpi-change ws-muted">{props.emptyText}</span> : null}
        </>
      );
    return (
      <>
        <span className="ws-kpi-value">
          {props.staleText ? <span aria-hidden="true">≈ </span> : null}
          <FitAmount value={value} compact={compact} size="amount-l" />
        </span>
        <span className="ws-kpi-change">
          {delta ? (
            <Delta {...delta} better={lowerIsBetter ? "down" : "up"} />
          ) : (
            <span className="ws-muted">{props.note ?? "—"}</span>
          )}
        </span>
      </>
    );
  }

  const common = {
    className: "ws-kpi",
    "data-state": state,
    "data-lower-better": lowerIsBetter ? "" : undefined,
  };
  const interactive = state === "ready";
  if (interactive && toggle)
    return (
      <button
        type="button"
        {...common}
        data-toggle=""
        data-open={toggle.expanded ? "" : undefined}
        aria-label={name}
        aria-expanded={toggle.expanded}
        aria-controls={toggle.expanded ? toggle.controls : undefined}
        onClick={toggle.onToggle}
      >
        {inner}
        <span className="ws-kpi-handle" aria-hidden="true" />
      </button>
    );
  if (interactive && href)
    return (
      <a {...common} href={href} aria-label={name}>
        {inner}
      </a>
    );
  return (
    <section {...common} aria-label={name} aria-busy={state === "loading" || undefined}>
      {inner}
    </section>
  );
}

export interface KpiRowItem extends KpiTileProps {
  id: string;
  /** The detail that opens under the row (a table, a list); without it the tile is not pressable. */
  detail?: ReactNode;
}

/**
 * CMP-70@main-flows «Плитка-перемикач»: a row of tiles (3 columns of 12 each, four to a row at 1280 px) where a tile
 * with a `detail` opens it under the row at full width. One tile is open at a time: opening another closes the first.
 * The open tile joins its panel (no bottom border, same `ink` border) and is taller than 132 px by the gap — the
 * only exception to the equal height.
 */
export function KpiTileRow({ label, tiles }: { label: string; tiles: readonly KpiRowItem[] }) {
  const base = useId();
  const [openId, setOpenId] = useState<string | null>(null);
  const open = tiles.find((x) => x.id === openId && x.detail !== undefined);
  const panelId = `${base}-panel`;
  return (
    <div className="ws-kpi-row-wrap">
      <ul className="ws-kpi-row" aria-label={label}>
        {tiles.map(({ id, detail, ...tile }) => (
          <li key={id}>
            <KpiTile
              {...tile}
              toggle={
                detail === undefined
                  ? undefined
                  : {
                      expanded: open?.id === id,
                      controls: panelId,
                      onToggle: () => setOpenId(open?.id === id ? null : id),
                    }
              }
            />
          </li>
        ))}
      </ul>
      {open ? (
        <div id={panelId} className="ws-kpi-panel" role="region" aria-label={open.label}>
          {open.detail}
        </div>
      ) : null}
    </div>
  );
}
