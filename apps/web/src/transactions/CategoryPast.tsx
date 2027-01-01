import { useState } from "react";
import { formatDate, formatMoney, speakMoney, useI18n } from "@willowsum/i18n";
import { Amount, ChangedValue, Disclosure } from "@willowsum/ui";
import { counted } from "./format.ts";

/**
 * «Змінити категорію», below «Змінити й у N уже розібраних» (BUD-01@main-flows FR 3): what these N transactions are —
 * the categories they have now and, under «Показати ці транзакції», the newest of them with «було → стане».
 */

/** More categories than this and only the largest `SHOWN` stand in the summary until «ще K категорій». */
const FOLD_OVER = 5;
const SHOWN = 4;

export interface PastMatches {
  /** The current category of each of the N, null — «Без категорії». */
  readonly categories: readonly { readonly categoryId: string | null; readonly count: number }[];
  /** The newest of the N (at most 100). */
  readonly items: readonly {
    readonly transactionId: string;
    readonly date: string;
    readonly amount: { readonly amount: string; readonly currency: string };
    readonly counterparty: string | null;
    readonly bankDescription?: string | null | undefined;
    readonly categoryId?: string | null | undefined;
  }[];
}

export function CategoryPast({
  past,
  count,
  nameOf,
  next,
}: {
  past: PastMatches;
  /** N: the sum of `past.categories`. */
  count: number;
  nameOf: (categoryId: string | null) => string;
  /** The category the rows would get; null — nothing to compare with yet. */
  next: string | null;
}) {
  const { t, locale } = useI18n();
  const [all, setAll] = useState(false);
  const groups = past.categories
    .map((c) => ({ ...c, name: nameOf(c.categoryId) }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, locale));
  const folded = groups.length > FOLD_OVER;
  // Exactly one, not the plural form «one»: 21 transactions are «у них».
  const nowText = t(count === 1 ? "txDetail.category.past.now.one" : "txDetail.category.past.now.other");
  return (
    <div className="txd-past">
      <p className="ws-muted">{nowText}</p>
      <ul className="txd-past-summary" aria-label={nowText}>
        {(folded && !all ? groups.slice(0, SHOWN) : groups).map((g) => (
          <li key={g.categoryId ?? ""}>
            {g.name} · <span className="ws-tabular">{g.count}</span>
          </li>
        ))}
        {folded ? (
          <li>
            <Disclosure open={all} onToggle={setAll} indicator={false} className="txd-past-more">
              {all
                ? t("txDetail.category.past.less")
                : counted(t, locale, "txDetail.category.past.more", groups.length - SHOWN)}
            </Disclosure>
          </li>
        ) : null}
      </ul>
      <Disclosure
        panel={
          <>
            {count > past.items.length ? (
              <p className="ws-muted">
                {t("txDetail.category.past.newest", { shown: past.items.length, count })}
              </p>
            ) : null}
            {/* A scrolling block takes a Tab stop, so the keyboard can scroll it. */}
            <div
              className="txd-past-scroll"
              role="region"
              aria-label={t("txDetail.category.past.list")}
              tabIndex={0}
            >
              <ul className="txd-past-rows">
                {past.items.map((r) => {
                  const current = r.categoryId ?? null;
                  const { amount, currency } = r.amount;
                  return (
                    <li key={r.transactionId}>
                      <span className="txd-past-name">{r.counterparty ?? "—"}</span>
                      <span className="ws-tabular txd-past-amount">
                        <Amount
                          value={formatMoney(locale, amount, currency, { signed: true })}
                          spoken={speakMoney(locale, amount, currency, { signed: true })}
                        />
                      </span>
                      {r.bankDescription && r.bankDescription !== r.counterparty ? (
                        <span className="ws-muted txd-past-text">{r.bankDescription}</span>
                      ) : null}
                      <span className="txd-past-meta">
                        <span className="ws-muted">{formatDate(locale, r.date)}</span>
                        {next !== null && next !== current ? (
                          <ChangedValue before={nameOf(current)} after={nameOf(next)} />
                        ) : (
                          <span>{nameOf(current)}</span>
                        )}
                      </span>
                    </li>
                  );
                })}
              </ul>
            </div>
          </>
        }
      >
        {t("txDetail.category.past.show")}
      </Disclosure>
    </div>
  );
}
