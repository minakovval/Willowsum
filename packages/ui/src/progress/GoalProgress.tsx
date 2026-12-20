import { formatPercent, useI18n } from "@willowsum/i18n";
import type { CSSProperties, ReactNode } from "react";
import { Badge } from "../badge/Badge.tsx";
import { goalProgressColour } from "../chart/math.ts";
import type { IconName } from "../icons/Icon.tsx";
import { IconPlate } from "../icons/IconTile.tsx";
import { TruncatedText } from "../tooltip/Tooltip.tsx";

export interface GoalProgressProps {
  /** The accessible name of the bar: the goal or the debt («Відпустка», «Погашено кредит»). */
  label: string;
  /** The share of the goal reached, in percent; over 100 for a goal exceeded. For a debt: the share repaid. */
  percent: number;
  /** The sums line («1 860,00 € з 3 000,00 €»), 12/16 `ink-muted`; spoken with the percent. For a debt the caller names the share. */
  summary: ReactNode;
  /** The same line as plain text for the bar's spoken value. */
  summaryText: string;
  /** «+ 200,00 € понад ціль» (a goal exceeded). */
  over?: string;
  /** Behind the plan: how much less is saved than planned today and where the plan stands on the bar (percent). */
  behind?: { amount: string; planPercent: number };
  paused?: boolean;
  /**
   * A row of the goals list (FR 1): the icon plate (36 px) and the name (`label`, up to 40 characters, FR 5) before the
   * bar. `href` makes the whole row one link: hover `surface-300`, the 3 px focus ring. `selected` marks the chosen
   * row of the list (`aria-current`; design v2: `tint-info` and a 3 px `brand-2` line, FR 2); `home` adds the plate
   * «★ Головна».
   */
  row?: { icon: IconName; href?: string; selected?: boolean; home?: boolean };
  /** Loading: a skeleton of the name and of the bar (FR 4); the bar is not announced as a value. */
  loading?: boolean;
}

/**
 * CMP-09@ds: the progress bar of a savings goal and, as the same component, of a debt being repaid — a 6 px pill on
 * `surface-300`, the fill coloured by the point of the goal scale at the share, the percent in text beside it (the bar
 * never carries the value alone). 100 % and above: a full bar in `goal-100` and «✓ Досягнуто». Behind the plan: a
 * 2 px `ink` mark where the fill should be today and the plate «! Відстає · N €»; the bar keeps its colour. Paused:
 * the grey `goal-paused` fill and the plate «• На паузі». It is not the process bar of CMP-74 (`Progress`).
 */
export function GoalProgress({
  label,
  percent,
  summary,
  summaryText,
  over,
  behind,
  paused = false,
  row,
  loading = false,
}: GoalProgressProps) {
  const { t, locale } = useI18n();
  const shown = Number.isFinite(percent) ? Math.max(0, percent) : 0;
  const fill = Math.min(100, shown);
  const reached = shown >= 100;
  const text = formatPercent(locale, String(Math.round(fill)), { digits: 0 });
  const colour = paused ? "var(--ws-goal-paused)" : goalProgressColour(fill);
  const state = paused ? "paused" : reached ? "reached" : "active";
  if (loading)
    return (
      <div className="ws-goal-progress" data-state="loading" aria-busy="true">
        <span className="ws-skeleton ws-goal-skeleton-name" aria-hidden="true" />
        <span className="ws-skeleton ws-goal-skeleton-bar" aria-hidden="true" />
      </div>
    );
  const body = (
    <div className="ws-goal-body">
      {row ? (
        <span className="ws-goal-name">
          <TruncatedText text={label} maxLines={2} />
          {row.home && (
            <span className="ws-goal-home">
              <span aria-hidden="true">★</span> {t("goal.home")}
            </span>
          )}
        </span>
      ) : null}
      <div className="ws-goal-row">
        <div
          className="ws-goal-track"
          role="progressbar"
          aria-label={label}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(fill)}
          aria-valuetext={`${text}, ${summaryText}`}
        >
          <span
            className="ws-goal-fill"
            style={{ inlineSize: `${fill}%`, backgroundColor: colour } as CSSProperties}
          />
          {behind && !reached && (
            <span
              className="ws-goal-mark"
              aria-hidden="true"
              style={
                { insetInlineStart: `${Math.min(100, Math.max(0, behind.planPercent))}%` } as CSSProperties
              }
            />
          )}
        </div>
        {reached ? (
          <span className="ws-goal-percent ws-goal-reached">
            <span aria-hidden="true">✓ </span>
            {t("goal.reached")}
          </span>
        ) : (
          <span className="ws-goal-percent">{text}</span>
        )}
      </div>
      <div className="ws-goal-caption">
        <span>{summary}</span>
        {over && <span className="ws-goal-over">{over}</span>}
        {behind && !reached && <Badge tone="attention" label={t("goal.behind", { amount: behind.amount })} />}
        {paused && <Badge tone="neutral" label={t("goal.paused")} />}
      </div>
    </div>
  );
  return (
    <div className="ws-goal-progress" data-state={state} data-row={row ? "" : undefined}>
      {row ? (
        <ListRow href={row.href} selected={row.selected}>
          <IconPlate icon={row.icon} />
          {body}
        </ListRow>
      ) : (
        body
      )}
    </div>
  );
}

function ListRow({
  href,
  selected,
  children,
}: {
  href?: string | undefined;
  selected?: boolean | undefined;
  children: ReactNode;
}) {
  const current = selected ? ("true" as const) : undefined;
  return href ? (
    <a className="ws-goal-line" href={href} aria-current={current}>
      {children}
    </a>
  ) : (
    <div className="ws-goal-line" aria-current={current}>
      {children}
    </div>
  );
}
