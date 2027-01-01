import { useEffect, useRef, useState } from "react";
import { newIdempotencyKey } from "@willowsum/api-contract";
import { useI18n, type MessageKey } from "@willowsum/i18n";
import {
  AccountName,
  Button,
  ConfirmDialog,
  Icon,
  RowActions,
  StatusMark,
  type MenuItem,
  EmptyState,
} from "@willowsum/ui";
import { outcome, useAuthApi, type Outcome } from "../auth/api.ts";
import { failureOf } from "../auth/failure.ts";
import { AppLayout } from "../pages/AppLayout.tsx";
import { childPath, RECURRING, recurringEditPath } from "../routing/routes.ts";
import { hrefFor } from "../routing/useHashPath.ts";
import { useDocumentTitle } from "../useDocumentTitle.ts";
import {
  loadRecurring,
  useLoad,
  type Payment,
  type Proposal,
  type RecurringData,
  type Charge,
  type Status,
} from "./data.ts";
import { PlanGrid, PlanRegion } from "../planning/PlanGrid.tsx";
import { RecurringCalendar } from "./Calendar.tsx";
import { RecurringSkeleton } from "./RecurringSkeleton.tsx";
import { LoadError } from "./LoadError.tsx";
import { takeNotice } from "./notice.ts";
import { Nearest, Summary } from "./Summary.tsx";
import { AmountChange, ChargeStatus } from "./status.tsx";
import { counted, dayWithYear, expectedText, FREQUENCY_KEYS, monthTitle, shortDate } from "./format.ts";
import { pageFrame, WithSpaceToday } from "../space/today.tsx";

/**
 * BUD-07@PoC c), S-141 «Регулярні платежі» (boards PocPlanRecurring, PocPlanRecurringEmpty): the proposals found in
 * the transactions with «Не регулярний» and «Підтвердити» (FR 4), the payments by group (FR 7: «Підписки», other
 * payments, income) with their next date, account and amount, «Додати вручну» (FR 6) and the states of the view.
 * The statuses of charges (FR 8–10, 21) with «Залишити» and «Позначити пропущеним», the change of an amount, the
 * calendar of the month with «Пропущено» (GRID-04 AC 4), the legend and the nearest charges come from the statuses and
 * charges of the API. What the API lacks (the totals for a month and a year, payments in other currencies, the
 * occurrences of a week ahead, pause and «Позначити скасованим», the payment details) is the next slice.
 */
export function RecurringPage({ today }: { today?: string }) {
  return (
    <WithSpaceToday today={today} frame={pageFrame(RECURRING.sectionId, RECURRING.id, RECURRING.label)}>
      {(day) => <RecurringPageBody today={day} />}
    </WithSpaceToday>
  );
}

function RecurringPageBody({ today }: { today: string }) {
  const { t } = useI18n();
  const title = t(RECURRING.label);
  useDocumentTitle(title);
  const { result, reload } = useLoad(loadRecurring);
  const [notice, setNotice] = useState<string | null>(null);
  // Said after mount, so a screen reader hears it: what «Змінити платіж» saved (FR 23).
  useEffect(() => {
    const message = takeNotice();
    if (message !== null) queueMicrotask(() => setNotice(message));
  }, []);
  // Kept here: a decision reads the page again, and the list the user opened stays open.
  const [allHistory, setAllHistory] = useState(false);
  const showAll = () => setAllHistory(true);

  const decided = (message: string) => {
    setNotice(message);
    reload();
  };

  return (
    <AppLayout sectionId={RECURRING.sectionId} pageId={RECURRING.id}>
      <Header title={title} today={today} data={result.state === "ready" ? result.data : null} />
      <p className="rec-notice" role="status" id="rec-notice">
        {notice}
      </p>
      {result.state === "loading" ? (
        <RecurringSkeleton />
      ) : result.state === "error" ? (
        <LoadError failure={result.failure} onRetry={reload} />
      ) : result.data.payments.length === 0 ? (
        <div className="ws-card rec-card">
          <EmptyState
            icon="recurring"
            title={t("recurring.empty.title")}
            text={t(emptyBody(result.data))}
            primary={{
              label: t("recurring.add"),
              // eslint-disable-next-line no-restricted-syntax -- «plus» is the icon name, not a plan
              icon: "plus",
              href: hrefFor(childPath("newRecurring")),
            }}
          />
          <Proposals data={result.data} allHistory={allHistory} onShowAll={showAll} onDecided={decided} />
        </div>
      ) : (
        <>
          {result.data.proposals.length > 0 ? (
            <section
              className="ws-card rec-card"
              aria-labelledby={
                result.data.proposals.some((p) => p.origin === "current")
                  ? "rec-proposals-title"
                  : "rec-history-title"
              }
            >
              <Proposals data={result.data} allHistory={allHistory} onShowAll={showAll} onDecided={decided} />
            </section>
          ) : null}
          {/* GRID-04@PoC FR 5: the calendar 8 and the totals with the nearest charges 4, the details on 12. */}
          <PlanGrid page="recurring">
            <PlanRegion name="calendar" span={8}>
              <RecurringCalendar data={result.data} today={today} />
            </PlanRegion>
            <div className="plan-region plan-span-4 plan-stack" data-plan-region="side">
              <PlanRegion name="summary" span={12}>
                <Summary data={result.data} />
              </PlanRegion>
              <PlanRegion name="upcoming" span={12}>
                <Nearest data={result.data} today={today} />
              </PlanRegion>
            </div>
            <PlanRegion name="details" span={12}>
              <PaymentsTable data={result.data} onDecided={decided} />
            </PlanRegion>
          </PlanGrid>
        </>
      )}
    </AppLayout>
  );
}

function Header({ title, today, data }: { title: string; today: string; data: RecurringData | null }) {
  const { t, locale } = useI18n();
  const month = monthTitle(locale, today);
  const subtitle =
    data && data.payments.length > 0
      ? t("recurring.subtitle", { count: counted(t, locale, "recurring.count", data.payments.length), month })
      : t("recurring.subtitle.month", { month });
  return (
    <div className="app-page-head rec-head">
      <div className="rec-head-text">
        <h1>{title}</h1>
        <p className="ws-muted">{subtitle}</p>
      </div>
      {data && data.payments.length > 0 ? (
        <div className="app-page-actions">
          <AddLink header />
        </div>
      ) : null}
    </div>
  );
}

/** UX-09 (ux-guide 7.2): light at the top of the page, primary where it is the empty state's one action. */
function AddLink({ header = false }: { header?: boolean }) {
  const { t } = useI18n();
  return (
    <a
      className={header ? "ws-button ws-button-tonal" : "ws-button ws-button-primary"}
      href={hrefFor(childPath("newRecurring"))}
    >
      <Icon name="plus" size={16} />
      <span>{t("recurring.add")}</span>
    </a>
  );
}

const initials = (name: string): string =>
  name
    .split(/[\s·]+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => [...w][0]?.toLocaleUpperCase() ?? "")
    .join("");

function Tile({ name }: { name: string }) {
  return (
    <span className="rec-tile" aria-hidden="true">
      {initials(name)}
    </span>
  );
}

/** «Стани інтерфейсу»: the empty state never contradicts what was found, or why nothing can be. */
const emptyBody = (data: RecurringData): MessageKey =>
  data.proposals.length > 0
    ? "recurring.empty.body.found"
    : data.noCounterparty
      ? "recurring.empty.body.noCounterparty"
      : "recurring.empty.body";

/** EC6: how many of the series found in history show before «Показати всі». */
const HISTORY_SHOWN = 10;

type Decision = "confirm" | "reject";

/**
 * FR 4: a proposal shows its frequency, expected amount and date; «Підтвердити» or «Не регулярний». A series found in
 * history (EC6) is in a list of its own: the latest charge instead of a forecast date; «Ще діє» or «Вже ні».
 */
function Proposals({
  data,
  allHistory,
  onShowAll,
  onDecided,
}: {
  data: RecurringData;
  allHistory: boolean;
  onShowAll: () => void;
  onDecided: (message: string) => void;
}) {
  const { t, locale } = useI18n();
  const api = useAuthApi();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<{ key: MessageKey; code?: string | undefined } | null>(null);
  // The focus goes to the first row «Показати всі» revealed: the button itself is gone.
  const focusRevealed = useRef(false);
  if (data.proposals.length === 0) return null;
  const current = data.proposals.filter((p) => p.origin === "current");
  const history = data.proposals.filter((p) => p.origin === "history");
  const ends = history
    .map((p) => p.dataEndsOn)
    .filter((d): d is string => d !== null)
    .sort()
    .at(-1);

  const decide = async (p: Proposal, decision: Decision) => {
    if (busy) return;
    setBusy(p.key);
    setError(null);
    const init = { params: { header: { "Idempotency-Key": newIdempotencyKey() } }, body: { key: p.key } };
    const o: Outcome<unknown> =
      decision === "confirm"
        ? await outcome(api.POST("/v1/recurring/proposals/confirm", init))
        : await outcome(api.POST("/v1/recurring/proposals/reject", init));
    setBusy(null);
    const name = p.merchant.name;
    if (o.ok) {
      onDecided(
        t(decision === "confirm" ? "recurring.proposal.confirmed" : "recurring.proposal.rejected", { name }),
      );
    } else if (o.kind === "problem" && o.problem.code === "RECURRING_PROPOSAL_GONE") {
      onDecided(t("recurring.proposal.gone"));
    } else {
      setError({ key: failureOf(o).key, code: failureOf(o).code });
    }
  };

  const row = (p: Proposal, index: number) => {
    const past = p.origin === "history";
    const meta = [
      t(FREQUENCY_KEYS[p.frequency]),
      p.variable ? t("recurring.variable") : null,
      past
        ? t("recurring.history.last", { date: dayWithYear(locale, p.lastDate) })
        : t("recurring.proposal.next", { date: shortDate(locale, p.nextDate) }),
      data.accounts.get(p.accountId)?.label ?? null,
      counted(t, locale, "recurring.proposal.charges", p.transactionIds.length),
    ].filter((x): x is string => x !== null);
    const name = p.merchant.name;
    return (
      <li
        key={p.key}
        className="rec-proposal"
        ref={
          past && index === HISTORY_SHOWN
            ? (el) => {
                if (!el || !focusRevealed.current) return;
                focusRevealed.current = false;
                el.querySelector("button")?.focus();
              }
            : undefined
        }
      >
        <Tile name={name} />
        <span className="rec-proposal-text">
          <b>{name}</b>
          <span className="ws-muted rec-meta">{meta.join(" · ")}</span>
        </span>
        <span className="rec-amount">{expectedText(t, locale, p.expectedAmount, p.type, p.variable)}</span>
        <Button
          label={t(past ? "recurring.history.stop" : "recurring.reject")}
          onClick={() => void decide(p, "reject")}
          ariaLabel={t(past ? "recurring.history.stop.named" : "recurring.reject.named", { name })}
          disabled={busy !== null}
        />
        <Button
          icon="check"
          label={t(past ? "recurring.history.keep" : "recurring.confirm")}
          ariaLabel={t(past ? "recurring.history.keep.named" : "recurring.confirm.named", { name })}
          onClick={() => void decide(p, "confirm")}
          disabled={busy !== null}
          loading={busy === p.key}
        />
      </li>
    );
  };

  return (
    <div className="rec-proposals">
      {error ? (
        <p className="rec-action-error" role="alert">
          <Icon name="warning" size={16} />
          <span>
            {t("recurring.action.error")} {t(error.key)}
            {error.code ? ` ${t("recurring.error.code", { code: error.code })}` : ""}
          </span>
        </p>
      ) : null}
      {current.length > 0 ? (
        <>
          <div className="rec-section-head">
            <h2 id="rec-proposals-title" className="ws-text-heading-3">
              {t("recurring.proposals.title")}
            </h2>
            <p className="ws-muted rec-hint">
              {t("recurring.proposals.hint", {
                count: counted(t, locale, "recurring.proposals.count", current.length),
              })}
            </p>
          </div>
          <ul className="rec-proposal-list" aria-labelledby="rec-proposals-title">
            {current.map(row)}
          </ul>
        </>
      ) : null}
      {history.length > 0 ? (
        <>
          <div className="rec-section-head">
            <h2 id="rec-history-title" className="ws-text-heading-3">
              {t("recurring.history.title")}
            </h2>
            {ends ? (
              <p className="ws-muted rec-hint">
                {t("recurring.history.hint", {
                  month: t(`planning.budget.month.${ends.slice(5, 7)}.loc` as MessageKey),
                  year: ends.slice(0, 4),
                })}
              </p>
            ) : null}
          </div>
          <ul className="rec-proposal-list" aria-labelledby="rec-history-title">
            {(allHistory ? history : history.slice(0, HISTORY_SHOWN)).map(row)}
          </ul>
          {!allHistory && history.length > HISTORY_SHOWN ? (
            <div className="rec-proposal rec-show-all">
              <Button
                label={t("recurring.history.showAll")}
                onClick={() => {
                  focusRevealed.current = true;
                  onShowAll();
                }}
              />
            </div>
          ) : null}
        </>
      ) : null}
      {data.more ? <p className="ws-muted rec-hint">{t("recurring.proposals.more")}</p> : null}
    </div>
  );
}

const byNext = (a: Payment, b: Payment): number => {
  if (a.nextDate !== b.nextDate) {
    if (a.nextDate === null) return 1;
    if (b.nextDate === null) return -1;
    return a.nextDate < b.nextDate ? -1 : 1;
  }
  return a.name.localeCompare(b.name);
};

/** FR 7 (part): «Підписки», the other payments and the income, each by the next date. */
function PaymentsTable({ data, onDecided }: { data: RecurringData; onDecided: (message: string) => void }) {
  const { t } = useI18n();
  const sorted = [...data.payments].sort(byNext);
  const groups: { id: string; key: MessageKey; items: Payment[] }[] = [
    {
      id: "subscriptions",
      key: "recurring.group.subscriptions",
      items: sorted.filter((p) => p.type === "expense" && p.subscription),
    },
    {
      id: "other",
      key: "recurring.group.other",
      items: sorted.filter((p) => p.type === "expense" && !p.subscription),
    },
    { id: "income", key: "recurring.group.income", items: sorted.filter((p) => p.type === "income") },
  ];
  const columns: MessageKey[] = [
    "recurring.column.payment",
    "recurring.column.frequency",
    "recurring.column.next",
    "recurring.column.account",
    "recurring.column.amount",
    "recurring.column.last",
    "recurring.column.actions",
  ];
  return (
    <section className="ws-card rec-card rec-all" aria-labelledby="rec-all-title">
      <div className="rec-section-head">
        <h2 id="rec-all-title" className="ws-text-heading-3">
          {t("recurring.all.title")}
        </h2>
        <p className="ws-muted rec-hint">{t("recurring.all.hint")}</p>
      </div>
      <div className="ws-table-wrap">
        <table className="ws-table rec-table">
          <thead>
            <tr>
              {columns.map((c) => (
                <th key={c} scope="col" className={c === "recurring.column.amount" ? "rec-num" : undefined}>
                  {c === "recurring.column.actions" ? (
                    <span className="ws-visually-hidden">{t(c)}</span>
                  ) : (
                    t(c)
                  )}
                </th>
              ))}
            </tr>
          </thead>
          {groups
            .filter((g) => g.items.length > 0)
            .map((g) => (
              <tbody key={g.id}>
                <tr className="rec-group">
                  <th scope="colgroup" colSpan={columns.length}>
                    {t(g.key, { count: g.items.length })}
                  </th>
                </tr>
                {g.items.map((p) => (
                  <PaymentRow
                    key={p.id}
                    payment={p}
                    data={data}
                    columns={columns.map((c) => t(c))}
                    onDecided={onDecided}
                  />
                ))}
              </tbody>
            ))}
        </table>
      </div>
      {data.payments.some((p) => p.variable) ? (
        <p className="ws-muted rec-hint">{t("recurring.approx.note")}</p>
      ) : null}
    </section>
  );
}

function PaymentRow({
  payment: p,
  data,
  columns,
  onDecided,
}: {
  payment: Payment;
  data: RecurringData;
  columns: string[];
  onDecided: (message: string) => void;
}) {
  const { t, locale } = useI18n();
  const status = data.statuses.get(p.id);
  const charges = data.charges.get(p.id);
  // FR 9: what is still expected stands beside the next date; the last column holds only what has come to its day.
  const current = status?.lastCharge ?? null;
  const expected = current?.status === "expected" ? current : null;
  const last = current && !expected ? current : latestClosed(charges);
  // «Ще не було» is said only of what was read: a failed read of the history leaves the cell empty.
  const noneYet = charges !== undefined || (status !== undefined && current === null);
  const category = p.categoryId ? data.categories.get(p.categoryId)?.name : undefined;
  const under = [category ?? t("recurring.noCategory"), p.variable ? t("recurring.variableAmount") : null]
    .filter((x): x is string => x !== null)
    .join(" · ");
  const account = p.accountId ? data.accounts.get(p.accountId)?.label : undefined;
  return (
    <tr>
      <th scope="row" data-label={columns[0]}>
        <span className="rec-payment">
          <Tile name={p.name} />
          <span className="rec-payment-text">
            <span className="rec-payment-name">
              {p.name}
              {status?.state === "possibly-cancelled" ? <StatusMark id="f.maybeCancelled" /> : null}
            </span>
            <span className="ws-muted rec-meta">{under}</span>
          </span>
        </span>
      </th>
      <td data-label={columns[1]}>{t(FREQUENCY_KEYS[p.frequency])}</td>
      <td data-label={columns[2]}>
        {p.nextDate ? shortDate(locale, p.nextDate) : t("recurring.ended")}
        {expected ? (
          <>
            {" "}
            <ChargeStatus type={p.type} charge={expected} />
          </>
        ) : null}
      </td>
      <td data-label={columns[3]} className="rec-account">
        {account === undefined ? t("recurring.noAccount") : <AccountName account={account} />}
      </td>
      <td data-label={columns[4]} className="rec-num rec-amount">
        {expectedText(t, locale, p.expectedAmount, p.type, p.variable)}
        {status?.amountChange ? <AmountChange type={p.type} change={status.amountChange} /> : null}
      </td>
      <td data-label={columns[5]}>
        {last ? (
          <ChargeStatus type={p.type} charge={last} />
        ) : noneYet ? (
          <span className="ws-muted">{t("recurring.notYet")}</span>
        ) : null}
      </td>
      <td data-label={columns[6]} className="rec-actions">
        <PaymentActions payment={p} status={status} charges={charges} onDecided={onDecided} />
      </td>
    </tr>
  );
}

/** The latest charge that is no longer only expected. */
function latestClosed(charges: readonly Charge[] | undefined): Charge | null {
  let latest: Charge | null = null;
  for (const c of charges ?? [])
    if (c.status !== "expected" && (latest === null || c.dueOn > latest.dueOn)) latest = c;
  return latest;
}

/**
 * FR 21: «Позначити пропущеним» on each overdue charge of the payment, by its date (the API refuses it for anyone but the Owner); FR 10: «Залишити» on
 * a payment «Можливо, скасований»; «Позначити скасованим» (FR 13, AC 8) opens a modal dialog first. Neither has a body; a refusal is said at the top of the page.
 */
function PaymentActions({
  payment: p,
  status,
  charges,
  onDecided,
}: {
  payment: Payment;
  status: Status | undefined;
  charges: readonly Charge[] | undefined;
  onDecided: (message: string) => void;
}) {
  const { t, locale } = useI18n();
  const api = useAuthApi();
  const items: MenuItem[] = [];
  const [cancelling, setCancelling] = useState(false);
  const [cancelBusy, setCancelBusy] = useState(false);
  const [cancelFailed, setCancelFailed] = useState(false);
  const known = charges ?? (status?.lastCharge ? [status.lastCharge] : []);
  const overdue = known.filter((c) => c.status === "overdue");
  const run = async (call: Promise<Outcome<unknown>>, done: string) => {
    const o = await call;
    onDecided(o.ok ? done : `${t("recurring.action.error")} ${t(failureOf(o).key)}`);
  };
  // FR 23: offered on every payment, a paused or cancelled one too, and first.
  items.push({
    id: "edit",
    label: t("recurring.action.edit"),
    ariaLabel: t("recurring.action.edit.named", { name: p.name }),
    icon: "edit",
    onSelect: () => window.location.assign(hrefFor(recurringEditPath(p.id))),
  });
  for (const charge of overdue)
    items.push({
      id: `skip-${charge.dueOn}`,
      label:
        overdue.length > 1
          ? t("recurring.action.skip.dated", { date: shortDate(locale, charge.dueOn) })
          : t("recurring.action.skip"),
      icon: "minus",
      onSelect: () =>
        void run(
          outcome(
            api.POST("/v1/recurring/payments/{paymentId}/charges/{dueOn}/skip", {
              params: { path: { paymentId: p.id, dueOn: charge.dueOn } },
            }),
          ),
          t("recurring.notice.skipped", { name: p.name, date: shortDate(locale, charge.dueOn) }),
        ),
    });
  if (status?.state === "possibly-cancelled")
    items.push({
      id: "cancel",
      label: t("recurring.action.cancel"),
      icon: "close",
      onSelect: () => {
        setCancelFailed(false);
        setCancelling(true);
      },
    });
  if (status?.state === "possibly-cancelled")
    items.push({
      id: "keep",
      label: t("recurring.action.keep"),
      icon: "recurring",
      onSelect: () =>
        void run(
          outcome(
            api.POST("/v1/recurring/payments/{paymentId}/keep", { params: { path: { paymentId: p.id } } }),
          ),
          t("recurring.notice.kept", { name: p.name }),
        ),
    });
  const markCancelled = async () => {
    setCancelBusy(true);
    setCancelFailed(false);
    const o = await outcome(
      api.POST("/v1/recurring/payments/{paymentId}/cancel", { params: { path: { paymentId: p.id } } }),
    );
    setCancelBusy(false);
    if (!o.ok) return setCancelFailed(true);
    setCancelling(false);
    onDecided(t("recurring.notice.cancelled", { name: p.name }));
  };
  return (
    <>
      <RowActions items={items} alwaysVisible />
      <ConfirmDialog
        open={cancelling}
        onClose={() => setCancelling(false)}
        title={t("recurring.cancel.title", { name: p.name })}
        text={
          <>
            <span className="rec-cancel-part">{t("recurring.cancel.text")}</span>
            <span className="rec-cancel-part">{t("recurring.cancel.effect")}</span>
          </>
        }
        tone="warning"
        icon="warning"
        closeLabel={t("recurring.cancel.close")}
        cancelLabel={t("recurring.cancel.cancel")}
        confirmLabel={t("recurring.action.cancel")}
        busyLabel={t("recurring.cancel.busy")}
        busy={cancelBusy}
        error={cancelFailed ? t("recurring.cancel.error") : undefined}
        onConfirm={() => void markCancelled()}
      />
    </>
  );
}
