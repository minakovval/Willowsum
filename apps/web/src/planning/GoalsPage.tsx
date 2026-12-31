import { useCallback, useState, useSyncExternalStore } from "react";
import { formatMoney, useI18n, type MessageKey } from "@willowsum/i18n";
import { Button, ChoiceCard, ChoiceGroup, Icon, Skeleton, SkeletonShapes } from "@willowsum/ui";
import { AppLayout } from "../pages/AppLayout.tsx";
import { PlanEmpty } from "./PlanEmpty.tsx";
import { childPath, GOALS } from "../routing/routes.ts";
import { hrefFor } from "../routing/useHashPath.ts";
import { leave, replaceRoute } from "../routing/origin.ts";
import { useDocumentTitle } from "../useDocumentTitle.ts";
import { failureOf } from "../auth/failure.ts";
import { useLoad } from "../recurring/data.ts";
import "./goals/goals.css";
import { PlanGrid, PlanRegion } from "./PlanGrid.tsx";
import { GoalCard } from "./goals/GoalCard.tsx";
import { GoalDialog } from "./goals/GoalDialog.tsx";
import { GoalLinks } from "./goals/GoalLinks.tsx";
import { GoalProjection } from "./goals/GoalProjection.tsx";
import { canProject } from "./goals/projection.ts";
import { GoalList } from "./goals/GoalList.tsx";
import { TEMPLATES } from "./goals/newGoal.ts";
import { collectedTotal, goalFromHash, loadGoals, TEMPLATE_ICON, type Goal } from "./goals/model.ts";
import { pageFrame, WithSpaceToday } from "../space/today.tsx";
import { AppToast } from "../toast/AppToast.tsx";

const subscribe = (onChange: () => void) => {
  window.addEventListener("hashchange", onChange);
  return () => window.removeEventListener("hashchange", onChange);
};
const readHash = () => window.location.hash;

/**
 * GRID-04@PoC FR 3, FR 7, BUD-05@PoC c) FR 1, FR 4, FR 6, FR 13, S-136 «Цілі» (master-detail) and the card S-137: the
 * header «N активних цілей · зібрано …», the list of goals on 4 columns and on 8 the card of the chosen goal, the
 * projection (BUD-05@PoC AC 8; an empty slot is hidden) and the links («Де лежать гроші», the history). Without goals the page
 * shows its own empty state (#541, GRID-04 EC2) with the templates. «Нова ціль» and «Змінити ціль» (S-138, FR 2) open
 * the form dialog; «Витратити» (S-139) is row 129; there is no pause, archive, «Відстає» or auto-contribution in the PoC.
 * `creating` is the address of «+ Додати → Ціль» (UX-09@PoC FR 14): the same form, open over the page.
 */
export function GoalsPage({ today, creating = false }: { today?: string; creating?: boolean }) {
  return (
    <WithSpaceToday today={today} frame={pageFrame(GOALS.sectionId, GOALS.id, GOALS.label)}>
      {(day) => <GoalsPageBody today={day} atNewGoal={creating} />}
    </WithSpaceToday>
  );
}

/**
 * GRID-04@PoC EC2, BUD-05@PoC FR 1 (Е-5 № 47): without goals there is no grid of regions — one empty state on the whole
 * width of the page (the icon, the title, the explanation), the four templates in one row of one height and
 * «Нова ціль» under them with a gap.
 */
function GoalsEmpty({ onPick }: { onPick: (template?: Goal["template"]) => void }) {
  const { t } = useI18n();
  return (
    <PlanEmpty icon={GOALS.icon} page="goals" wide>
      <ChoiceGroup mode="action" label={t("planning.goals.new.templates")}>
        <ul className="goal-templates">
          {TEMPLATES.map((x) => (
            <li key={x}>
              <ChoiceCard className="goal-template" onChoose={() => onPick(x)}>
                <span className="goal-row-icon" aria-hidden="true">
                  <Icon name={TEMPLATE_ICON[x]} size={20} />
                </span>
                <b>{t(`planning.goals.template.${x}` as MessageKey)}</b>
                <span className="ws-muted">{t(`planning.goals.new.template.${x}` as MessageKey)}</span>
              </ChoiceCard>
            </li>
          ))}
        </ul>
      </ChoiceGroup>
      <div className="goal-empty-new">
        <Button variant="primary" label={t("planning.goals.new.open")} onClick={() => onPick()} />
      </div>
    </PlanEmpty>
  );
}

/**
 * CMP-22@PoC, BUD-05@PoC (Е-5 № 53, rule 5): the loading page shows the card of the goal only (the title, the sum,
 * the bar, the facts), in the same grid region as the loaded card; the chart region below stays empty until the data arrives.
 */
function GoalsDetailSkeleton() {
  return (
    <PlanRegion name="goal" span={12}>
      <section className="ws-card goal-card" aria-hidden="true">
        <SkeletonShapes variant="row" count={1} />
        <SkeletonShapes variant="block" count={1} height={40} />
        <SkeletonShapes variant="text" count={3} />
      </section>
    </PlanRegion>
  );
}

const newGoalForm = { own: (path: string) => path === childPath("newGoal") };

function GoalsPageBody({ today, atNewGoal }: { today: string; atNewGoal: boolean }) {
  const { t, locale } = useI18n();
  const title = t(GOALS.label);
  useDocumentTitle(title);
  const hash = useSyncExternalStore(subscribe, readHash, () => "");
  const load = useCallback((api: Parameters<typeof loadGoals>[0]) => loadGoals(api), []);
  const { result, reload } = useLoad(load);
  const [creating, setCreating] = useState<{ template?: Goal["template"] } | null>(null);
  // DS-03@PoC FR 9, AC7: «Ціль збережено» after a create or an edit; a new save gives a new key, which replaces it.
  const [saved, setSaved] = useState(0);
  const saySaved = useCallback(() => setSaved((n) => n + 1), []);
  // UX-09@PoC FR 9 (№ 52): «Переказ додано» lives here, not in the card: the card is replaced while the goal reloads.
  const [transferred, setTransferred] = useState(0);
  const sayTransferred = useCallback(() => setTransferred((n) => n + 1), []);
  const data = result.state === "ready" ? result.data : null;
  const goals = data?.goals ?? [];
  const wanted = goalFromHash(hash);
  const goal = goals.find((g) => g.id === wanted) ?? goals[0];
  const total = data ? collectedTotal(goals) : null;
  const rule = new Intl.PluralRules(locale === "uk" ? "uk-UA" : "en").select(goals.length);
  const count = t(`planning.goals.summary.${rule}` as "planning.goals.summary.one", { count: goals.length });

  return (
    <AppLayout sectionId={GOALS.sectionId} pageId={GOALS.id}>
      <div className="app-page-head">
        <div>
          <h1>{title}</h1>
          {data && goals.length > 0 ? (
            <p className="ws-muted">
              {total
                ? t("planning.goals.summary.collected", {
                    count,
                    sum: formatMoney(locale, total.amount, total.currency),
                  })
                : count}
            </p>
          ) : null}
        </div>
        {data && goals.length > 0 ? (
          <div className="app-page-actions">
            <Button
              variant="primary"
              // eslint-disable-next-line no-restricted-syntax -- «plus» is the icon name, not a plan
              icon="plus"
              label={t("planning.goals.new.open")}
              onClick={() => setCreating({})}
            />
          </div>
        ) : null}
      </div>
      {data && (creating || atNewGoal) ? (
        <GoalDialog
          goals={goals}
          today={today}
          template={creating?.template}
          fallbackCurrency={goals[0]?.target.currency ?? "UAH"}
          onClose={() => (atNewGoal ? leave(GOALS.path, newGoalForm) : setCreating(null))}
          onSaved={(id) => {
            setCreating(null);
            // The saved goal opens in place of the address of the form, so «Назад» does not open an empty form again.
            const saved = `${GOALS.path}?goal=${id}`;
            if (atNewGoal) replaceRoute(hrefFor(saved));
            else window.location.hash = saved;
            reload();
            saySaved();
          }}
        />
      ) : null}
      {data && goals.length === 0 ? (
        <GoalsEmpty onPick={(template) => setCreating(template ? { template } : {})} />
      ) : (
        <PlanGrid page="goals">
          <PlanRegion name="list" span={4}>
            {result.state === "error" ? (
              <section className="ws-card goal-card" role="alert" aria-labelledby="goals-error-title">
                <h2 id="goals-error-title" className="ws-text-heading-3">
                  <Icon name="close" size={16} /> {t("planning.goals.error.title")}
                </h2>
                <p className="ws-muted">{t("planning.goals.error.body")}</p>
                <p>
                  <Button label={t("planning.goals.error.retry")} onClick={reload} />
                </p>
                {failureOf(result.failure).code ? (
                  <p className="ws-muted">
                    {t("planning.goals.error.code", { code: failureOf(result.failure).code ?? "" })}
                  </p>
                ) : null}
              </section>
            ) : !data ? (
              <section className="ws-card goal-card" aria-label={t("planning.goals.loading")}>
                <Skeleton variant="row" lines={4} />
              </section>
            ) : goal ? (
              <GoalList
                goals={goals}
                selected={goal.id}
                onSelect={(id) => {
                  window.location.hash = `${GOALS.path}?goal=${id}`;
                }}
              />
            ) : null}
          </PlanRegion>
          <div className="plan-region plan-span-8 plan-stack" data-plan-region="detail">
            {data && goal ? (
              <PlanRegion name="goal" span={12}>
                <GoalCard
                  key={goal.id}
                  goal={goal}
                  accounts={data.accounts}
                  today={today}
                  goals={goals}
                  onChanged={reload}
                  onSaved={saySaved}
                  onTransferred={sayTransferred}
                  onGone={reload}
                >
                  <GoalLinks goal={goal} accounts={data.accounts} />
                </GoalCard>
              </PlanRegion>
            ) : !data && result.state !== "error" ? (
              <GoalsDetailSkeleton />
            ) : null}
            <PlanRegion name="projection" span={12} card>
              {data && goal && canProject(goal) ? <GoalProjection goal={goal} today={today} /> : null}
            </PlanRegion>
          </div>
        </PlanGrid>
      )}
      {saved > 0 ? (
        <AppToast
          key={saved}
          text={t("planning.goals.saved")}
          closeLabel={t("planning.goals.dialog.close")}
          onDismiss={() => setSaved(0)}
        />
      ) : null}
      {transferred > 0 ? (
        <AppToast
          key={transferred}
          text={t("planning.goals.transfer.added")}
          closeLabel={t("planning.goals.dialog.close")}
          onDismiss={() => setTransferred(0)}
        />
      ) : null}
    </AppLayout>
  );
}
