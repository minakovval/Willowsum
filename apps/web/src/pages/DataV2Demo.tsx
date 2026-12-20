import { useT } from "@willowsum/i18n";
import { Delta, FitAmount, GoalProgress } from "@willowsum/ui";

/**
 * CMP-07@ds FR 2, AC 11 in the gallery, design v2 only (v1 screenshots stay as they are): the display amount with the
 * currency sign at 55 % of the digits, after the number («uk-UA») and before it («en-GB»), beside the size `l`.
 */
export function AmountDisplayDemo() {
  const t = useT();
  return (
    <div className="gallery-data-v2" data-case="amount-display">
      <p className="ws-muted">{t("gallery.amountDisplay.intro")}</p>
      <dl className="gallery-amounts">
        <div>
          <dt className="ws-text-label ws-muted">{t("gallery.amountDisplay.uk")}</dt>
          <dd>
            <FitAmount value="412 380 €" compact={null} size="display" />
          </dd>
        </div>
        <div>
          <dt className="ws-text-label ws-muted">{t("gallery.amountDisplay.en")}</dt>
          <dd>
            <FitAmount value="€412,380" compact={null} size="display" />
          </dd>
        </div>
        <div>
          <dt className="ws-text-label ws-muted">{t("gallery.amountDisplay.l")}</dt>
          <dd>
            <FitAmount value="262 000 €" compact={null} size="amount-l" />
          </dd>
        </div>
      </dl>
    </div>
  );
}

/**
 * CMP-08@ds FR 3, AC 1–8 in the gallery, design v2 only: the change in its two steps, better and worse, no change, and
 * a liability that went down (less is better).
 */
export function DeltaV2Demo() {
  const t = useT();
  return (
    <div className="gallery-data-v2" data-case="delta-v2">
      <p className="ws-muted">{t("gallery.deltaV2.intro")}</p>
      <dl className="gallery-amounts">
        <div>
          <dt className="ws-text-label ws-muted">{t("gallery.deltaV2.betterSoft")}</dt>
          <dd>
            <Delta percent="2.4" period="month" />
          </dd>
        </div>
        <div>
          <dt className="ws-text-label ws-muted">{t("gallery.deltaV2.betterStrong")}</dt>
          <dd>
            <Delta percent="12.5" period="month" />
          </dd>
        </div>
        <div>
          <dt className="ws-text-label ws-muted">{t("gallery.deltaV2.worseSoft")}</dt>
          <dd>
            <Delta percent="-1.1" period="month" />
          </dd>
        </div>
        <div>
          <dt className="ws-text-label ws-muted">{t("gallery.deltaV2.worseStrong")}</dt>
          <dd>
            <Delta percent="-14" period="month" />
          </dd>
        </div>
        <div>
          <dt className="ws-text-label ws-muted">{t("gallery.deltaV2.flat")}</dt>
          <dd>
            <Delta percent="0" period="month" />
          </dd>
        </div>
        <div>
          <dt className="ws-text-label ws-muted">{t("gallery.deltaV2.liability")}</dt>
          <dd>
            <Delta
              better="down"
              amount={{ value: "-500", currency: "EUR", digits: 2 }}
              percent="-4.17"
              period="month"
            />
          </dd>
        </div>
      </dl>
    </div>
  );
}

/**
 * CMP-09@ds FR 2–4, AC 1–4, 6 in the gallery, design v2 only: the goal bar — in progress, reached, exceeded, behind the
 * plan, paused, 0 %, and a debt repaid; one case with a long name.
 */
export function GoalProgressDemo() {
  const t = useT();
  const sums = "1 860,00 € з 3 000,00 €";
  return (
    <div className="gallery-data-v2" data-case="goal-progress">
      <p className="ws-muted">{t("gallery.goalProgress.intro")}</p>
      <div className="gallery-goal-progress">
        <GoalProgress label={t("gallery.goalProgress.goal")} percent={62} summary={sums} summaryText={sums} />
        <GoalProgress
          label={t("gallery.goalProgress.reached")}
          percent={106.7}
          summary="3 200,00 € з 3 000,00 €"
          summaryText="3 200,00 € з 3 000,00 €"
          over="+ 200,00 € понад ціль"
        />
        <GoalProgress
          label={t("gallery.goalProgress.behind")}
          percent={50}
          summary="1 500,00 € з 3 000,00 €"
          summaryText="1 500,00 € з 3 000,00 €"
          behind={{ amount: "300,00 €", planPercent: 60 }}
        />
        <GoalProgress
          label={t("gallery.goalProgress.paused")}
          percent={40}
          summary="1 200,00 € з 3 000,00 €"
          summaryText="1 200,00 € з 3 000,00 €"
          paused
        />
        <GoalProgress
          label={t("gallery.goalProgress.empty")}
          percent={0}
          summary="0,00 € з 3 000,00 €"
          summaryText="0,00 € з 3 000,00 €"
        />
        <GoalProgress
          label={t("gallery.goalProgress.debt")}
          percent={34}
          summary={t("gallery.goalProgress.debtSummary")}
          summaryText={t("gallery.goalProgress.debtSummary")}
        />
        <GoalProgress
          label={t("gallery.goalProgress.long")}
          percent={75}
          summary="2 250,00 € з 3 000,00 €"
          summaryText="2 250,00 € з 3 000,00 €"
        />
      </div>
    </div>
  );
}
