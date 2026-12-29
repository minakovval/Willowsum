import { useId, type CSSProperties } from "react";
import { useI18n, type MessageKey } from "@willowsum/i18n";
import { ChartViewButton } from "@willowsum/ui";
import type { Debt, Strategies } from "./api.ts";
import { formatAmount } from "./format.ts";

export type Kind = "avalanche" | "snowball";
export const KINDS: readonly { id: Kind; label: MessageKey; hint: MessageKey }[] = [
  { id: "avalanche", label: "debts.strategy.avalanche", hint: "debts.strategy.avalancheHint" },
  { id: "snowball", label: "debts.strategy.snowball", hint: "debts.strategy.snowballHint" },
];

/** A colour per debt, the same in both strategies; the name beside each bar says which debt it is. */
const TONES = 8;
/** A shorter bar than this part of the scale has no room for its months inside; they stand after it. */
const INSIDE_FROM = 0.2;
const STEPS = [1, 3, 6, 12, 24, 60, 120, 240];

/** «зараз, 3 міс., 6 міс. …»: at most six marks from zero up to the longest debt. */
export function monthTicks(max: number): number[] {
  const step = STEPS.find((s) => max / s < 6) ?? STEPS.at(-1)!;
  return Array.from({ length: Math.floor(max / step) + 1 }, (_, i) => i * step);
}

/**
 * BUD-19@poc FR 6, AC3: «Коли закриється кожен борг» — for each strategy a bar per debt, as long as the months the
 * server gives until it is paid, the earliest first. The lists are the text of the chart (CHT-00 FR 6): the name of
 * the debt and its months stand in words, the bars only repeat them. A strategy that never pays the debts off says so
 * instead of its bars.
 */
export function PayoffChart({
  debts,
  result,
  currency,
  busy,
}: {
  debts: readonly Debt[];
  result: Strategies;
  currency: string;
  busy: boolean;
}) {
  const { t, locale } = useI18n();
  const id = useId();
  const byId = new Map(debts.map((d, i) => [d.accountId, { name: d.name, tone: (i % TONES) + 1 }]));
  const groups = KINDS.map((k) => {
    const r = result[k.id];
    const paid = r.status === "paid" && r.months !== null;
    const rows = paid
      ? r.debts
          .flatMap((row) => {
            const d = byId.get(row.accountId);
            const months = Number.isFinite(row.months) ? row.months : null;
            return d ? [{ ...d, id: row.accountId, months }] : [];
          })
          .sort((a, b) => (a.months ?? Infinity) - (b.months ?? Infinity))
      : [];
    const summary = paid
      ? t("debts.strategy.chart.summary", {
          strategy: t(k.label),
          months: String(r.months),
          interest: r.totalInterest ? formatAmount(locale, r.totalInterest.amount, currency) : "—",
        })
      : t("debts.strategy.chart.failed", {
          strategy: t(k.label),
          reason: r.status === "over-limit" ? t("debts.overLimit") : t("debts.notDecreasing"),
        });
    return { ...k, paid, rows, summary };
  });
  const max = Math.max(0, ...groups.flatMap((g) => g.rows.map((r) => r.months ?? 0)));
  const share = (months: number) => (max > 0 ? months / max : 0);
  const at = (part: number): CSSProperties => ({ insetInlineStart: `${part * 100}%` });
  return (
    <section className="ws-card debts-payoff" aria-labelledby={`${id}-title`} aria-busy={busy}>
      <header className="debts-chart-head">
        <h2 id={`${id}-title`} className="debts-card-title">
          {t("debts.strategy.chart.title")}
        </h2>
        <ChartViewButton view="bars" />
      </header>
      <p className="ws-muted debts-payoff-summary">
        {groups.map((g, i) => (
          <span key={g.id}>
            {i > 0 ? " · " : ""}
            <span>{g.summary}</span>
          </span>
        ))}
      </p>
      {max > 0 ? (
        <div className="debts-payoff-plot">
          <div className="debts-payoff-grid" aria-hidden="true">
            <svg>
              {monthTicks(max).map((m) => (
                <line
                  key={m}
                  className="debts-gridline"
                  x1={`${share(m) * 100}%`}
                  x2={`${share(m) * 100}%`}
                  y1="0"
                  y2="100%"
                />
              ))}
            </svg>
          </div>
          {groups
            .filter((g) => g.rows.length > 0)
            .map((g) => (
              <div key={g.id} className="debts-payoff-group">
                <h3 id={`${id}-${g.id}`} className="debts-payoff-name">
                  {t(g.label)} <span className="ws-muted debts-small">{t(g.hint)}</span>
                </h3>
                <ul aria-labelledby={`${id}-${g.id}`}>
                  {g.rows.map((r) => {
                    const part = share(r.months ?? 0);
                    const inside = r.months !== null && part >= INSIDE_FROM;
                    const text =
                      r.months === null
                        ? "—"
                        : t("debts.strategy.chart.months", { months: String(r.months) });
                    return (
                      <li key={r.id}>
                        <span className="debts-payoff-debt">{r.name}</span>
                        <span className="debts-payoff-track">
                          <span
                            className={`debts-payoff-bar${inside ? " debts-payoff-bar--labelled" : ""}`}
                            style={
                              {
                                inlineSize: `${part * 100}%`,
                                "--debts-tone": `var(--ws-chart-cat-${r.tone})`,
                              } as CSSProperties
                            }
                          >
                            {inside ? text : null}
                          </span>
                          {inside ? null : <span className="debts-payoff-after">{text}</span>}
                        </span>
                      </li>
                    );
                  })}
                </ul>
              </div>
            ))}
          <div className="debts-payoff-axis ws-muted debts-small" aria-hidden="true">
            {monthTicks(max).map((m) => (
              <span
                key={m}
                style={at(share(m))}
                data-edge={m === 0 ? "start" : share(m) > 0.9 ? "end" : undefined}
              >
                {m === 0
                  ? t("debts.strategy.chart.now")
                  : t("debts.strategy.chart.months", { months: String(m) })}
              </span>
            ))}
          </div>
        </div>
      ) : null}
    </section>
  );
}
