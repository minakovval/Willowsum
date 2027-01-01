import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import {
  formatMoneyWhole,
  formatPercent,
  useI18n,
  type Locale,
  type MessageKey,
  type Translate,
} from "@willowsum/i18n";
import { Banner, Button, PeriodPicker, Skeleton, SkeletonShapes, StatusMark, useDesign } from "@willowsum/ui";
import { hrefFor } from "../routing/useHashPath.ts";
import { AppLayout } from "../pages/AppLayout.tsx";
import { PlanEmpty } from "./PlanEmpty.tsx";
import { BudgetShell } from "./BudgetShell.tsx";
import { BUDGET, childPath } from "../routing/routes.ts";
import { useDocumentTitle } from "../useDocumentTitle.ts";
import { BudgetError } from "./budget/BudgetError.tsx";
import { useLoad } from "../recurring/data.ts";
import "./budget/budget.css";
import { PlanGrid, PlanRegion } from "./PlanGrid.tsx";
import { SpendableCard } from "./spendable/SpendableCard.tsx";
import { PeriodSummary } from "./period/PeriodSummary.tsx";
import { CategoriesCard, type LimitToast } from "./budget/CategoriesCard.tsx";
import { RecurringCard } from "./budget/RecurringCard.tsx";
import { NameButton, useCategoryActions } from "./budget/CategoryActions.tsx";
import { Decimal } from "@willowsum/domain-kernel";
import {
  loadBudget,
  loadDeficit,
  monthOf,
  periodFromHash,
  shiftMonth,
  type BudgetView,
  type Money,
} from "./budget/model.ts";
import { pageFrame, WithSpaceToday } from "../space/today.tsx";
import { AppToast } from "../toast/AppToast.tsx";

const subscribe = (onChange: () => void) => {
  window.addEventListener("hashchange", onChange);
  return () => window.removeEventListener("hashchange", onChange);
};
const readHash = () => window.location.hash;

/** The month of a period in the words of the catalogue (so that a pseudo-locale shows it too): «Листопад». */
const monthName = (t: Translate, period: string): string =>
  t(`planning.budget.month.${period.slice(5, 7)}` as MessageKey);
/** «Листопад 2026» (S-121 title of the period). */
const monthYear = (t: Translate, period: string): string => `${monthName(t, period)} ${period.slice(0, 4)}`;

/**
 * GRID-04@PoC FR 1, BUD-02@PoC d) FR 9, FR 16, S-121 / S-289 «Бюджет» (template Dashboard): the header with the
 * budget period «‹ Листопад 2026 ›», then the categories on columns 1–8 and «Можна витратити», «Дохід» and
 * «Регулярні платежі» one under another on columns 9–12 (owner, 2026-12-31). The current month shows the fact, a past one the plan against
 * the fact, a future one only the plan under the banner «Це план на <місяць> — витрат ще немає». Without a budget the
 * page shows its own empty state (#541, GRID-04 EC1). «Можна витратити» is the card of BUD-03 (row 126, only in the current month) and «Регулярні платежі» the slot of
 * BUD-07 (row 130); the tabs are the next rows.
 */
export function BudgetPage({ today }: { today?: string }) {
  return (
    <WithSpaceToday today={today} frame={pageFrame(BUDGET.sectionId, BUDGET.id, BUDGET.label)}>
      {(day) => <BudgetPageBody today={day} />}
    </WithSpaceToday>
  );
}

function BudgetPageBody({ today }: { today: string }) {
  const { t } = useI18n();
  const title = t(BUDGET.label);
  useDocumentTitle(title);
  const hash = useSyncExternalStore(subscribe, readHash, () => "");
  const current = monthOf(today);
  const period = periodFromHash(hash) ?? current;
  const load = useCallback(
    (api: Parameters<typeof loadBudget>[0]) => loadBudget(api, period, today),
    [period, today],
  );
  const { result, reload } = useLoad(load);
  const data = result.state === "ready" ? result.data : null;
  /** BUD-02 FR 7: the toast of a saved limit lives here, the card under it is replaced while the page is read again. */
  const [toast, setToast] = useState<LimitToast | null>(null);
  const [openLimit, setOpenLimit] = useState<string | null>(null);
  const version = useRef(0);
  const readVersion = data?.kind === "ready" ? data.version : null;
  useEffect(() => {
    if (readVersion !== null) version.current = readVersion;
  }, [readVersion]);
  const settled = data !== null && (data.kind !== "ready" || data.period.period === period);
  // DS-01 FR 7: the cards of the top row show a skeleton in their shape until the budget is read.
  const loading = result.state === "loading" || (data !== null && !settled);

  // GRID-04 FR 1 (owner, 2026-12-31): the current and the future month have the column of cards beside the
  // categories; a past month, a page without a budget and a failed read have the categories on 12.
  const side = loading || (data?.kind === "ready" && data.period.mode !== "past");
  const past = data?.kind === "ready" && settled && data.period.mode === "past";
  // Notes of the period stand above both columns, so that the tops of the columns stay on one line.
  const notes =
    side && !loading && data?.kind === "ready" && hasNotes(data) ? (
      <PeriodNotes view={data} month={monthYear(t, data.period.period)} />
    ) : null;

  const go = (month: string) => {
    window.location.hash = `${BUDGET.path}?period=${month}`;
  };
  const monthLabel = monthYear(t, period);
  const atStart = data?.kind === "ready" && period <= data.firstPeriod;
  // The list of the period button (CMP-72@PoC budget mode): from the first period of the budget to the next month, newest first.
  const periodChoices: { id: string; label: string }[] = [];
  const first = data?.kind === "ready" ? data.firstPeriod : period;
  for (let m = shiftMonth(current, 1); m >= first && periodChoices.length < 120; m = shiftMonth(m, -1))
    periodChoices.push({ id: m, label: monthYear(t, m) });

  return (
    <AppLayout sectionId={BUDGET.sectionId} pageId={BUDGET.id}>
      <BudgetShell selected="budget" settings={data?.kind !== "none"}>
        <div className="bud-controls">
          <PeriodPicker
            mode="budget"
            typeLabel={t("planning.budget.period.group")}
            periods={periodChoices}
            period={period}
            periodLabel={monthLabel}
            periodListLabel={t("planning.budget.period.list")}
            prevLabel={t("planning.budget.period.prev")}
            nextLabel={t("planning.budget.period.next")}
            prevDisabled={atStart}
            nextDisabled={period >= shiftMonth(current, 1)}
            onPrev={() => go(shiftMonth(period, -1))}
            onNext={() => go(shiftMonth(period, 1))}
            onPeriodChange={go}
            announce={(p) => t("planning.budget.period.shown", { period: p })}
          />
        </div>
        <PlanGrid page="budget">
          {data?.kind === "ready" && settled && data.period.mode !== "past" ? (
            <DeficitBanner period={data.period.period} version={data.version} />
          ) : null}
          {past ? <PeriodSummary key={data.period.period} period={data.period.period} /> : null}
          {notes ? (
            <PlanRegion name="notes" span={12}>
              {notes}
            </PlanRegion>
          ) : null}
          {
            // UX-09@PoC FR 14: without a budget or after a failed read there are no cards to fill, so no empty ones.
            side ? (
              <PlanRegion name="side" span={4} stack>
                {loading ? (
                  <>
                    {period > current ? (
                      <PlanRegion name="spendable" span={4} />
                    ) : (
                      <PlanRegion name="spendable" span={4} card>
                        <CardSkeleton title={t("planning.spend.title")} />
                      </PlanRegion>
                    )}
                    <PlanRegion name="income" span={4} card>
                      <CardSkeleton title={t("planning.budget.income.title")} />
                    </PlanRegion>
                    <PlanRegion name="recurring" span={4} card>
                      <CardSkeleton title={t("shell.nav.recurring")} />
                    </PlanRegion>
                  </>
                ) : data?.kind === "ready" ? (
                  <>
                    {data.period.mode === "current" ? (
                      <SpendableCard period={data.period.period} />
                    ) : (
                      <PlanRegion name="spendable" span={4} />
                    )}
                    <PlanRegion name="income" span={4} card>
                      <IncomeCard view={data} onChanged={reload} />
                    </PlanRegion>
                    <PlanRegion name="recurring" span={4} card>
                      <RecurringCard view={data} />
                    </PlanRegion>
                  </>
                ) : null}
              </PlanRegion>
            ) : null
          }
          <PlanRegion name="categories" span={side ? 8 : 12}>
            {result.state === "error" ? (
              <BudgetError failure={result.failure} onRetry={reload} />
            ) : !data || !settled ? (
              <section
                className="ws-card bud-card"
                aria-label={t("planning.budget.categories.title")}
                aria-busy="true"
              >
                <div className="bud-card-head">
                  <Skeleton variant="text" lines={1} />
                </div>
                <TableSkeleton future={period > current} />
              </section>
            ) : data.kind === "none" ? (
              <PlanEmpty
                icon={BUDGET.icon}
                page="budget"
                primary={{
                  label: t("planning.budget.wizard.method.spending"),
                  href: hrefFor(childPath("budgetNew")),
                }}
                secondary={{
                  label: t("planning.budget.wizard.method.zero"),
                  href: `${hrefFor(childPath("budgetNew"))}?method=zero`,
                }}
              />
            ) : data.kind === "before" ? (
              <section className="ws-card bud-card">
                <p role="status">{t("planning.budget.beforeStart")}</p>
              </section>
            ) : (
              <>
                {side ? null : <PeriodNotes view={data} month={monthYear(t, data.period.period)} />}
                <CategoriesCard
                  key={data.period.period}
                  view={data}
                  plan={data.period.mode === "future"}
                  onChanged={reload}
                  onToast={setToast}
                  openLimit={openLimit}
                  onOpenLimit={setOpenLimit}
                />
              </>
            )}
          </PlanRegion>
        </PlanGrid>
      </BudgetShell>
      {toast ? (
        <AppToast
          key={toast.key}
          text={toast.text}
          tone={toast.tone}
          action={
            toast.undo
              ? {
                  label: t("planning.budget.limit.undo"),
                  onAction: () => {
                    setToast(null);
                    toast.undo?.(version.current);
                  },
                }
              : undefined
          }
          closeLabel={t("shell.close")}
          onDismiss={() => setToast(null)}
        />
      ) : null}
    </AppLayout>
  );
}

/** DS-01 FR 7, CMP-22: a card of the top row while the budget is read — its title and rows in their shape. */
function CardSkeleton({ title }: { title: string }) {
  return (
    <section className="bud-card" aria-label={title} aria-busy="true">
      <div className="bud-card-head">
        <Skeleton variant="text" lines={1} />
      </div>
      <div className="bud-skel-amount">
        <SkeletonShapes variant="block" count={1} />
      </div>
      <div className="bud-skel-figures" aria-hidden="true">
        {[0, 1, 2].map((row) => (
          <div key={row}>
            <SkeletonShapes variant="text" count={1} />
            <SkeletonShapes variant="text" count={1} />
          </div>
        ))}
      </div>
    </section>
  );
}

/** DS-01 FR 7, CMP-22: «Категорії» while the budget is read — totals, toolbar and rows; a future month has only rows. */
function TableSkeleton({ future }: { future: boolean }) {
  return (
    <>
      {future ? null : (
        <>
          <Skeleton variant="block" field />
          <dl className="bud-skel-summary" aria-hidden="true">
            {[0, 1].map((total) => (
              <div key={total}>
                <dt>
                  <SkeletonShapes variant="text" count={1} />
                </dt>
                <dd>
                  <SkeletonShapes variant="block" count={1} />
                </dd>
              </div>
            ))}
          </dl>
        </>
      )}
      <table className="bud-skel-table" aria-hidden="true">
        <tbody>
          {[0, 1, 2, 3, 4, 5].map((row) => (
            <tr key={row}>
              {(future ? [0, 1] : [0, 1, 2, 3]).map((cell) => (
                <td key={cell}>
                  <SkeletonShapes variant="text" count={1} />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}

const hasNotes = ({ period }: BudgetView) =>
  period.mode !== "current" ||
  period.approximate.nearestRateCount > 0 ||
  period.approximate.unavailableCount > 0;

/** The future month's banner (S-289), the note of a past month and the approximate-rate marks (BUD-02 AC3, AC8). */
function PeriodNotes({ view, month }: { view: BudgetView; month: string }) {
  const { t, locale } = useI18n();
  const { mode, approximate, period } = view.period;
  const name = monthName(t, period);
  // «Це план на грудень»: the month in the sentence is lower case in Ukrainian.
  const inSentence = locale === "uk" ? name.toLocaleLowerCase("uk-UA") : name;
  const rule = new Intl.PluralRules(locale === "uk" ? "uk-UA" : "en").select(approximate.nearestRateCount);
  const form = rule === "one" || rule === "few" || rule === "many" ? rule : "other";
  return (
    <>
      {mode === "future" ? (
        <Banner
          tone="info"
          title={t("status.g.futureMonth", { month: inSentence })}
          text={t("planning.budget.future.hint", {
            date: t("planning.budget.firstDay", {
              month: t(`planning.budget.monthOf.${period.slice(5, 7)}` as MessageKey),
            }),
          })}
        />
      ) : null}
      {mode === "past" ? <p className="bud-note">{t("planning.budget.past.note", { month })}</p> : null}
      {approximate.nearestRateCount > 0 ? (
        <p className="bud-note">
          <StatusMark id="g.approximate" />{" "}
          {t(`planning.budget.approx.${form}` as "planning.budget.approx.one", {
            count: approximate.nearestRateCount,
          })}
        </p>
      ) : null}
      {approximate.unavailableCount > 0 ? (
        <p className="bud-note">
          {t("planning.budget.rate.unavailable", { count: approximate.unavailableCount })}
        </p>
      ) : null}
    </>
  );
}

/**
 * BUD-02@PoC FR 9, AC17 (owner, 2026-11-21): «План з дефіцитом N €» — a plan whose limits and planned contributions are
 * above the income plan. N is the server's «Дефіцит» of «План» for this month; the banner leads to «План» when it is on.
 */
function DeficitBanner({ period, version }: { period: string; version: number }) {
  const { t, locale } = useI18n();
  // The deficit moves with the plan: a new budget version (a row action) reads it again.
  const load = useCallback(
    (api: Parameters<typeof loadDeficit>[0]) => loadDeficit(api, period),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `version` only triggers the new read
    [period, version],
  );
  const { result } = useLoad(load);
  if (result.state !== "ready" || result.data === null) return null;
  return (
    <div className="plan-region plan-span-12" data-kind="deficit">
      <Banner
        tone="warning"
        title={t("planning.budget.deficit.title", {
          amount: formatMoneyWhole(locale, result.data.amount, result.data.currency),
        })}
        text={t("planning.budget.deficit.body")}
        action={{ label: t("planning.budget.deficit.open"), href: hrefFor(childPath("budgetPlan")) }}
      />
    </div>
  );
}

/** Rows of the card «Дохід» that fit the height of the top row of cards, the row «Інші · N» included (DS-01 AC15). */
const INCOME_ROWS = 6;
/** Sources the tooltip of «Інші · N» lists; the rest is «…ще N» (DS-01 FR 23). */
const OTHERS_TIP_ROWS = 8;

type IncomeCategory = BudgetView["period"]["incomeCategories"][number];

/**
 * DS-01 FR 23, AC15: the figure of a row that the shares and «Усього» add up, in the budget's currency (BUD-02 FR 24):
 * the fact of the month, or the plan of a future month that has no fact. `null` — not known (no rate).
 */
function figureOf(c: IncomeCategory, future: boolean): Decimal | null {
  const m = future
    ? (c.inBudgetCurrency?.plan ?? c.plan)
    : c.inBudgetCurrency
      ? c.inBudgetCurrency.actual
      : c.actual;
  return m ? new Decimal(m.amount) : null;
}

/** «49 %», «<1 %» for a share above 0 that rounds to 0, nothing without a total. */
function shareText(t: Translate, locale: Locale, part: Decimal | null, total: Decimal | null): string | null {
  if (part === null || total === null || total.lte(0)) return null;
  const share = part.div(total).times(100);
  if (share.gt(0) && share.lt("0.5"))
    return t("planning.budget.income.share.below", { value: formatPercent(locale, "1", { digits: 0 }) });
  return formatPercent(locale, share.toFixed(4), { digits: 0 });
}

const sumOf = (figures: readonly (Decimal | null)[]): Decimal | null =>
  figures.reduce<Decimal | null>((a, f) => (a === null || f === null ? null : a.plus(f)), new Decimal("0"));

/**
 * «Дохід» (BUD-02 FR 9, AC18): the plan and the fact of the month as the API gives them, and under them the plan and the
 * fact of each income category (`incomeCategories`: the ones below their plan first, the server's order). «План
 * виконано в N з M категорій» counts the categories that have a plan. DS-01 FR 23, AC15: up to six rows, the sixth
 * «Інші · N» when more do not fit; each row has its sum and share, and «Усього» is the exact sum of the rows shown.
 */
function IncomeCard({ view, onChanged }: { view: BudgetView; onChanged: () => void }) {
  const { t, locale } = useI18n();
  // Design v2 puts «…» beside the name, so the sums and shares keep one right edge (DS-01 alignment).
  const [design, designRef] = useDesign();
  // FR 21: «Перейменувати» of an income category row, the rename of «Налаштування → Категорії».
  const actions = useCategoryActions({ tree: view.tree, onChanged, onCreated: () => onChanged() });
  const categories = new Map(view.tree.groups.flatMap((g) => g.categories).map((c) => [c.id, c]));
  const { incomePlan, incomeActual, incomeCategories, mode, currency } = view.period;
  const future = mode === "future";
  const money = (m: Money) => formatMoneyWhole(locale, m.amount, m.currency);
  const sumText = (d: Decimal | null) =>
    d === null ? t("planning.budget.recurring.unknown") : formatMoneyWhole(locale, d.toFixed(2), currency);
  const names = new Map(view.tree.groups.flatMap((g) => g.categories).map((c) => [c.id, c.name]));
  const planned = incomeCategories.filter((c) => new Decimal(c.plan.amount).gt(0));
  const reached = (c: IncomeCategory) => c.actual !== null && new Decimal(c.actual.amount).gte(c.plan.amount);
  const done = planned.filter(reached).length;
  // The card has the height of its row of cards: when the categories do not fit, the last row is «Інші · N» (FR 9).
  const fits = incomeCategories.length <= INCOME_ROWS;
  const shown = fits ? incomeCategories : incomeCategories.slice(0, INCOME_ROWS - 1);
  const others = fits ? [] : incomeCategories.slice(INCOME_ROWS - 1);
  const othersFigure = sumOf(others.map((c) => figureOf(c, future)));
  // «Усього»: the rows shown, «Інші · N» as one row — the same figures the rows print.
  const total = sumOf([
    ...shown.map((c) => figureOf(c, future)),
    ...(others.length > 0 ? [othersFigure] : []),
  ]);
  const othersShare = shareText(t, locale, othersFigure, total);
  // Design v2 (BUD-02 FR 9): with a fact, the plan and the fact are the card's one bottom line.
  const received = design === "v2" && !future ? incomeActual : null;
  const rule = new Intl.PluralRules(locale === "uk" ? "uk-UA" : "en").select(planned.length);
  const othersTip = [
    ...others
      .slice(0, OTHERS_TIP_ROWS)
      .map((c) => `${names.get(c.categoryId) ?? ""}: ${sumText(figureOf(c, future))}`),
    ...(others.length > OTHERS_TIP_ROWS
      ? [t("planning.budget.income.othersMore", { count: others.length - OTHERS_TIP_ROWS })]
      : []),
  ].join("; ");
  return (
    <section ref={designRef} className="bud-card" aria-labelledby="bud-income-title">
      <div className="bud-card-head">
        <h2 id="bud-income-title" className="ws-text-heading-3 bud-card-title">
          {t("planning.budget.income.title")}
        </h2>
      </div>
      {received ? null : (
        <dl className="bud-figures">
          <div>
            <dt>{t("planning.budget.income.plan")}</dt>
            <dd>{money(incomePlan)}</dd>
          </div>
          {!future && incomeActual ? (
            <div>
              <dt>{t("planning.budget.income.actual")}</dt>
              <dd>{money(incomeActual)}</dd>
            </div>
          ) : null}
        </dl>
      )}
      {!future && planned.length > 0 ? (
        <p className="ws-muted">
          {t(rule === "one" ? "planning.budget.income.done.one" : "planning.budget.income.done.other", {
            done,
            count: planned.length,
          })}
        </p>
      ) : null}
      {incomeCategories.length > 0 ? (
        <>
          {total?.gt(0) ? (
            <p className="ws-muted bud-sub bud-income-about">{t("planning.budget.income.share.about")}</p>
          ) : null}
          <ul className="bud-income-list">
            {shown.map((c) => {
              const category = categories.get(c.categoryId);
              const mark = c.actual === null ? null : reached(c) ? "reached" : "expected";
              const label =
                mark === "reached"
                  ? t("planning.budget.income.reached")
                  : t("planning.budget.income.expected");
              const share = shareText(t, locale, figureOf(c, future), total);
              const name = names.get(c.categoryId) ?? "";
              const of = (
                <span className="ws-muted bud-income-plan">
                  {new Decimal(c.plan.amount).isZero()
                    ? t("planning.budget.income.noPlan")
                    : t("planning.budget.income.of", { amount: money(c.plan) })}
                </span>
              );
              return (
                <li key={c.categoryId} data-state={mark ?? undefined}>
                  <span className="bud-name">
                    {category ? <NameButton name={name} onRename={() => actions.rename(category)} /> : name}
                  </span>
                  <span className="bud-income-figures">
                    {c.actual ? <strong className="bud-income-sum">{money(c.actual)}</strong> : null}{" "}
                    {design === "v2" ? (
                      // Owner 2026-12-29: design v2 says the state with a word after «з N», not with an icon alone.
                      <span className="bud-income-of">
                        {of}
                        {mark ? <StatusMark id={mark === "reached" ? "e1.received" : "e1.expected"} /> : null}
                      </span>
                    ) : (
                      of
                    )}
                    <span className="bud-income-tail">
                      {share ? <span className="ws-muted bud-income-share">{share}</span> : null}
                      {mark && design !== "v2" ? (
                        <span role="img" aria-label={label} title={label} className="bud-income-mark">
                          {mark === "reached" ? "✓" : "…"}
                        </span>
                      ) : null}
                    </span>
                  </span>
                </li>
              );
            })}
            {others.length > 0 ? (
              <li className="bud-income-others">
                <Button
                  variant="quiet"
                  size="sm"
                  label={t("status.e1.others", { count: others.length })}
                  tooltip={othersTip}
                />
                <span className="bud-income-figures">
                  <strong className="bud-income-sum">{sumText(othersFigure)}</strong>
                  {othersShare ? (
                    <span className="bud-income-tail">
                      <span className="ws-muted bud-income-share">{othersShare}</span>
                    </span>
                  ) : null}
                </span>
              </li>
            ) : null}
          </ul>
        </>
      ) : null}
      {/* «Отримано з <план>»: the same exact sum of the rows as «Усього»; without rows, the API's figure. */}
      {incomeCategories.length > 0 || received ? (
        <p className={received ? "bud-income-total bud-card-total" : "bud-income-total"}>
          <span>
            {received
              ? t("planning.budget.income.receivedOf", { amount: money(incomePlan) })
              : t("planning.budget.income.total")}
          </span>
          <strong className="bud-income-sum">
            {incomeCategories.length > 0 ? sumText(total) : money(received!)}
          </strong>
        </p>
      ) : null}
      {actions.dialogs}
    </section>
  );
}
