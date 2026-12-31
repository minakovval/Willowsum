import { useEffect, useRef, useState, type ReactNode } from "react";
import { formatNumber, useI18n, type MessageKey } from "@willowsum/i18n";
import { AmountField, Button, IconButton, Skeleton } from "@willowsum/ui";
import { useAuthApi } from "../../auth/api.ts";
import { GoalDialog } from "../goals/GoalDialog.tsx";
import {
  loadDistribution,
  previewAllocation,
  PLAN,
  SRC,
  type Allocation,
  type AllocationRows,
  type Distribution,
  type PlanArgs,
} from "./distribution.ts";
import { createBody, type Money } from "./wizard.ts";

export { PLAN, SRC };

/** What the server said about the plan not saved yet; `pending` while a newer request is on its way. */
export interface AllocationState {
  readonly allocation: Allocation | null;
  readonly pending: boolean;
  readonly failed: boolean;
  /**
   * The server refused the typed rows (`400 VALIDATION_FAILED` on `allocation…`): `over` — more than N or than a goal's
   * contribution (a deficit left uncovered is no refusal, AC17). The step stays open; no figure of
   * the refused rows is shown.
   */
  readonly refused: "over" | null;
  readonly retry: () => void;
}

/**
 * The server's calculation for the plan on screen (BUD-02@PoC FR 3, FR 15, AC6, AC7): runs again on every change of the
 * limits, the income plan or the typed rows; an answer to an older request is dropped.
 */
export function useAllocation(args: PlanArgs | null, rows: AllocationRows): AllocationState {
  const api = useAuthApi();
  // The last answer and the request (its key) it answers; `pending` is derived: the key of the screen moved on.
  const [done, setDone] = useState<{
    key: string;
    allocation: Allocation | null;
    failed: boolean;
    refused: "over" | null;
  }>({ key: "", allocation: null, failed: false, refused: null });
  const [attempt, setAttempt] = useState(0);
  const key = args ? `${attempt}${JSON.stringify(createBody({ ...args, rows }))}` : "";
  const latest = useRef(key);
  useEffect(() => {
    latest.current = key;
    if (!args) return;
    void previewAllocation(api, args, rows).then((o) => {
      if (latest.current !== key) return;
      const refused = o.ok ? null : refusal(o);
      setDone((s) =>
        refused
          ? { key, allocation: s.allocation && { ...s.allocation, choice: null }, failed: false, refused }
          : { key, allocation: o.ok ? o.data : s.allocation, failed: !o.ok, refused: null },
      );
    });
    // The arguments are rebuilt on every render; the key stands for their content.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, key]);
  return {
    allocation: done.allocation,
    pending: args !== null && done.key !== key,
    failed: args !== null && done.key === key && done.failed,
    refused: args !== null && done.key === key ? done.refused : null,
    retry: () => setAttempt((n) => n + 1),
  };
}

/** `400 VALIDATION_FAILED` whose every error is on `allocation…`: the rows typed on the step, not a failure. */
function refusal(o: {
  kind: string;
  problem?: { code: string; errors?: readonly { path?: string; issue?: string }[] };
}) {
  const errors =
    o.kind === "problem" && o.problem?.code === "VALIDATION_FAILED" ? (o.problem.errors ?? []) : [];
  if (errors.length === 0 || !errors.every((e) => e.path?.startsWith("allocation"))) return null;
  return "over" as const;
}

/**
 * BUD-03@PoC FR 2 (BUD-02@PoC FR 3, AC6): «Можна витратити в <місяць> ≈ M» as the server calculated it for the plan on
 * screen. Without a figure (`amount` null) the reason is said and no amount is shown: never a partial one.
 */
export function SpendableLine({
  spendable,
  hint,
  money,
}: {
  spendable: Spendable;
  /** Null where the formula stands elsewhere (the action bar of the limits step). */
  hint: string | null;
  money: (m: Money) => string;
}) {
  const { t } = useI18n();
  const month = t(`planning.budget.month.${spendable.period.slice(5, 7)}.loc` as MessageKey);
  const missing = spendable.missing[0];
  return (
    <span className="bud-wiz-spend">
      <span className="bud-wiz-spend-title">
        <strong>
          {spendable.amount
            ? t("planning.budget.wizard.spendable", { month, amount: money(spendable.amount) })
            : t("planning.budget.wizard.spendable.unknown", { month })}
        </strong>
        {/* DS-01 AC21: «i» only explains — a tooltip with text, no buttons or fields (FR 24, FR 29). */}
        <IconButton
          icon="info"
          className="bud-wiz-info"
          label={t("planning.budget.wizard.spendable.info")}
          tooltip={t("planning.budget.wizard.spendable.info.text")}
        />
      </span>
      {spendable.amount && hint === null ? null : (
        <span className="ws-muted">
          {spendable.amount
            ? hint
            : t(
                missing === "rates"
                  ? "planning.budget.wizard.spendable.rates"
                  : "planning.budget.wizard.spendable.obligations",
              )}
        </span>
      )}
    </span>
  );
}
type Spendable = Allocation["spendable"];

/**
 * AC6: the totals of the limits step, in its action bar. Nothing while the server cannot tell (`balance: null`), has not answered,
 * has a newer calculation on its way or failed: a figure that does not match the limits on screen is never shown. The
 * live region is always mounted and filled, so a screen reader announces the change. «Можна витратити» is under the
 * difference (FR 3) and shown whenever the answer is current, also when the difference is unknown. The formulas of both are
 * `LimitsFormulas`, after the list, so the bar stays low.
 */
export function LimitsStrip({ state, money }: { state: AllocationState; money: (m: Money) => string }) {
  const { t } = useI18n();
  const a = state.allocation;
  const b = a?.balance;
  const current = a !== null && !state.pending && !state.failed;
  return (
    <div className="bud-wiz-strip" role="status" data-empty={!current}>
      {current && b ? (
        <span className="bud-wiz-strip-diff">
          <strong>{t("planning.budget.wizard.strip.unallocated", { amount: money(b.unallocated) })}</strong>
        </span>
      ) : null}
      {current ? <SpendableLine spendable={a.spendable} hint={null} money={money} /> : null}
    </div>
  );
}

/** How the two totals of the bar come about, each ending in its figure; shown only while the figures are current. */
export function LimitsFormulas({ state, money }: { state: AllocationState; money: (m: Money) => string }) {
  const { t } = useI18n();
  const a = state.allocation;
  if (a === null || state.pending || state.failed) return null;
  const b = a.balance;
  return (
    <div className="ws-muted bud-wiz-formulas">
      {b ? (
        <p>
          {t("planning.budget.wizard.strip.formula", {
            income: money(a.incomePlan),
            limits: money(a.limits),
            recurring: money(b.recurringOutsideLimits),
          })}{" "}
          = {money(b.unallocated)}
        </p>
      ) : null}
      {a.spendable.amount ? (
        <p>
          {t("planning.budget.wizard.spendable.hint.limits")} ≈ {money(a.spendable.amount)}
        </p>
      ) : null}
    </div>
  );
}

type Row = {
  readonly key: string;
  readonly title: string;
  readonly hint: string | null;
  /** «Із заощаджень», «У борг»: not saved in PoC (owner Q3 а), shown with the reason, no amount can be typed. */
  readonly notSaved?: boolean;
};

export function DistributionStep({
  currency,
  today,
  load,
  reload,
  alloc,
  chosen,
  onChosen,
  onCutLimits,
  money,
}: {
  currency: string;
  today: string;
  load: { state: "loading" } | { state: "error" } | { state: "ready"; data: Distribution };
  reload: () => void;
  alloc: AllocationState;
  chosen: ReadonlyMap<string, string | null>;
  onChosen: (key: string, value: string | null, problem: boolean) => void;
  onCutLimits: () => void;
  money: (m: Money) => string;
}) {
  const { t, locale } = useI18n();
  const [creating, setCreating] = useState(false);
  if (load.state === "error" || alloc.failed) {
    return (
      <section aria-labelledby="bud-wiz-h" role="alert">
        <h2 id="bud-wiz-h" className="ws-text-heading-2">
          {t("planning.budget.wizard.step.distribute")}
        </h2>
        <p className="ws-muted">{t("planning.budget.wizard.dist.error")}</p>
        <Button
          variant="secondary"
          onClick={() => {
            reload();
            alloc.retry();
          }}
          label={t("planning.budget.error.retry")}
        />
      </section>
    );
  }
  if (load.state === "loading" || alloc.allocation === null) return <Skeleton variant="row" lines={4} />;
  const d = load.data;
  const a = alloc.allocation;
  const b = a.balance;
  const field = (row: Row) => (
    <div className="bud-wiz-row" key={row.key}>
      <span>
        <strong>{row.title}</strong>
        {row.hint || row.notSaved ? (
          <span className="ws-muted">
            {[row.hint, row.notSaved ? t("planning.budget.wizard.dist.notSaved") : null]
              .filter((p) => p !== null)
              .join(" · ")}
          </span>
        ) : null}
      </span>
      <AmountField
        label={t("planning.budget.wizard.dist.amountOf", { name: row.title })}
        labelHidden
        currency={currency}
        value={row.notSaved ? null : (chosen.get(row.key) ?? null)}
        disabled={row.notSaved === true}
        onChange={(v, problem) => onChosen(row.key, v, problem !== null)}
      />
    </div>
  );
  const group = (title: string, hint: string | null, rows: readonly ReactNode[], action?: ReactNode) =>
    rows.length === 0 && !action ? null : (
      <div className="bud-wiz-group">
        <h3 className="ws-text-eyebrow">{title}</h3>
        {hint ? <p className="ws-muted ws-measure">{hint}</p> : null}
        {rows}
        {action}
      </div>
    );
  const rate = (r: string | null) =>
    r === null ? null : t("planning.budget.wizard.dist.debt.rate", { rate: `${formatNumber(locale, r)} %` });
  // The uncovered part is the plan's deficit (FR 15, AC17): the banner of «Бюджет» names it.
  const planText = (kind: "surplus" | "deficit") => (
    <p className="ws-muted ws-measure">
      {t(`planning.budget.wizard.dist.${d.planOn ? "planOnly" : "planOff"}.${kind}` as MessageKey, {
        amount: money(a.choice?.rest ?? b?.amount ?? a.limits),
      })}
    </p>
  );
  const choice = a.choice;
  const over = choice?.status === "over" || alloc.refused === "over";
  const overNote = over ? (
    <p role="alert" className="bud-wiz-error">
      {t("planning.budget.wizard.dist.over", { amount: money(b?.amount ?? a.limits) })}
    </p>
  ) : null;

  if (b === null) {
    return (
      <section aria-labelledby="bud-wiz-h">
        <h2 id="bud-wiz-h" className="ws-text-heading-2">
          {t("planning.budget.wizard.step.distribute")}
        </h2>
        <p>{t("planning.budget.wizard.dist.unknown")}</p>
      </section>
    );
  }
  if (b.kind === "balanced") {
    return (
      <section aria-labelledby="bud-wiz-h">
        <h2 id="bud-wiz-h" className="ws-text-heading-2">
          {t("planning.budget.wizard.step.distribute")}
        </h2>
        <p>{t("planning.budget.wizard.dist.balanced")}</p>
      </section>
    );
  }
  const tile = (label: string, value: string, warn = false) => (
    <div className="bud-wiz-tile" data-warn={warn}>
      <dt className="ws-muted">{label}</dt>
      <dd>{value}</dd>
    </div>
  );

  if (b.kind === "surplus") {
    const goalRows = d.goals.map((g) =>
      field({
        key: `${PLAN}goal:${g.id}`,
        title: g.name,
        hint: g.requiredMonthly
          ? t("planning.budget.wizard.dist.goal.need", {
              collected: money(g.collected),
              target: money(g.target),
              need: money(g.requiredMonthly),
            })
          : t("planning.budget.wizard.dist.goal.noDate", {
              collected: money(g.collected),
              target: money(g.target),
            }),
      }),
    );
    const debtRows = d.debts.map((x) =>
      field({
        key: `${PLAN}debt:${x.id}`,
        title: x.name,
        hint: [
          t("planning.budget.wizard.dist.debt.balance", { balance: money(x.balance) }),
          rate(x.annualRate),
          x.minimum ? t("planning.budget.wizard.dist.debt.minimum", { minimum: money(x.minimum) }) : null,
        ]
          .filter((p) => p !== null)
          .join(" · "),
      }),
    );
    return (
      <section aria-labelledby="bud-wiz-h" className="bud-wiz-dist">
        <h2 id="bud-wiz-h" className="ws-text-heading-2">
          {t("planning.budget.wizard.dist.surplus.title")}
        </h2>
        <p className="ws-muted ws-measure">
          {t("planning.budget.wizard.dist.surplus.lead", { amount: money(b.amount) })}
        </p>
        <dl className="bud-wiz-tiles">
          {tile(t("planning.budget.wizard.dist.surplusTile"), money(b.amount))}
          {tile(
            t("planning.budget.wizard.dist.allocated"),
            choice ? money(choice.chosen) : money({ amount: "0", currency }),
          )}
          {tile(t("planning.budget.wizard.dist.rest"), choice ? money(choice.rest) : money(b.amount))}
        </dl>
        {group(
          t("planning.budget.wizard.dist.goals"),
          t("planning.budget.wizard.dist.goals.hint"),
          goalRows,
          <Button
            variant="secondary"
            onClick={() => setCreating(true)}
            label={`+ ${t("planning.budget.wizard.dist.newGoal")}`}
          />,
        )}
        {group(t("planning.budget.wizard.dist.debts"), t("planning.budget.wizard.dist.debts.hint"), debtRows)}
        {group(t("planning.budget.wizard.dist.savings"), t("planning.budget.wizard.dist.savings.hint"), [
          field({ key: `${PLAN}save`, title: t("planning.budget.wizard.dist.savings.row"), hint: null }),
        ])}
        <div className="bud-wiz-row">
          <span>
            <strong>{t("planning.budget.wizard.dist.leave")}</strong>
            <span className="ws-muted">{t("planning.budget.wizard.dist.leave.hint")}</span>
          </span>
          <output className="bud-num">{choice ? money(choice.rest) : money(b.amount)}</output>
        </div>
        {overNote}
        {planText("surplus")}
        {creating ? (
          <GoalDialog
            goals={d.goals}
            today={today}
            fallbackCurrency={currency}
            onClose={() => setCreating(false)}
            onSaved={() => {
              setCreating(false);
              reload();
            }}
          />
        ) : null}
      </section>
    );
  }

  // A deficit: the question and the sources; «Зменшити ліміти» goes back to the limits (the server takes it as lower limits).
  return (
    <section aria-labelledby="bud-wiz-h" className="bud-wiz-dist">
      <h2 id="bud-wiz-h" className="ws-text-heading-2">
        {t("planning.budget.wizard.dist.deficit.title", { amount: money(b.amount) })}
      </h2>
      <p className="ws-muted ws-measure">{t("planning.budget.wizard.dist.deficit.lead")}</p>
      <dl className="bud-wiz-tiles">
        {tile(t("planning.budget.wizard.dist.income"), money(a.incomePlan))}
        {tile(t("planning.budget.wizard.dist.limits"), money(a.limits))}
        {tile(t("planning.budget.wizard.dist.deficitTile"), `−${money(b.amount)}`, true)}
      </dl>
      {group(t("planning.budget.wizard.dist.sources"), null, [
        ...d.goals.map((g) =>
          field({
            key: `${SRC}goal:${g.id}`,
            title: t("planning.budget.wizard.dist.fromGoal", { name: g.name }),
            hint: t("planning.budget.wizard.dist.fromGoal.hint"),
          }),
        ),
        ...d.savings.map((s) =>
          field({
            key: `${SRC}save:${s.id}`,
            title: t("planning.budget.wizard.dist.fromSavings", { account: accountName(s) }),
            hint: s.amount ? money(s.amount) : null,
            notSaved: true,
          }),
        ),
        ...d.cards.map((c) =>
          field({
            key: `${SRC}card:${c.id}`,
            title: t("planning.budget.wizard.dist.toDebt", { account: accountName(c) }),
            hint: c.amount
              ? t("planning.budget.wizard.dist.toDebt.hint", { available: money(c.amount) })
              : null,
            notSaved: true,
          }),
        ),
        <div className="bud-wiz-row" key="leave">
          <span>
            <strong>{t("planning.budget.wizard.dist.leaveDeficit")}</strong>
            <span className="ws-muted">{t("planning.budget.wizard.dist.leaveDeficit.hint")}</span>
          </span>
          <output className="bud-num">{t("planning.budget.wizard.dist.leaveDeficit.rest")}</output>
        </div>,
        <div className="bud-wiz-row" key="cut">
          <span>
            <strong>{t("planning.budget.wizard.dist.cutLimits")}</strong>
            <span className="ws-muted">{t("planning.budget.wizard.dist.cutLimits.hint")}</span>
          </span>
          <Button
            variant="secondary"
            onClick={onCutLimits}
            label={t("planning.budget.wizard.dist.cutLimits")}
          />
        </div>,
      ])}
      {/* Refused rows (`over`): no «Покрито» figure of them; the reason is at «Створити бюджет». */}
      <div className="bud-wiz-covered" role="status" hidden={alloc.refused !== null}>
        <strong>
          {t("planning.budget.wizard.dist.covered", {
            covered: money(choice?.chosen ?? { amount: "0", currency }),
            total: money(b.amount),
          })}
        </strong>
        <span className="ws-muted">
          {money(choice?.rest ?? b.amount)} {t("planning.budget.wizard.dist.left")}
        </span>
      </div>
      {overNote}
      {planText("deficit")}
    </section>
  );
}

const accountName = (s: { name: string; mask: string | null }) => (s.mask ? `${s.name} ${s.mask}` : s.name);

/** The lists of the rows, read when the step opens; `reload` after a new goal. */
export function useDistribution(currency: string, enabled: boolean) {
  const api = useAuthApi();
  const [load, setLoad] = useState<
    { state: "loading" } | { state: "error" } | { state: "ready"; data: Distribution }
  >({
    state: "loading",
  });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    void loadDistribution(api, currency).then((r) => {
      if (live) setLoad(r.ok ? { state: "ready", data: r.data } : { state: "error" });
    });
    return () => {
      live = false;
    };
  }, [api, currency, enabled, attempt]);
  return { load, reload: () => setAttempt((n) => n + 1) };
}
