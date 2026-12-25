import { useT, type MessageKey } from "@willowsum/i18n";
import { Delta, FitAmount, GoalProgress, RingProgress, type GoalProgressProps } from "@willowsum/ui";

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
 * CMP-09@ds FR 1–5, AC 1–7 in the gallery, design v2 only: the goal bar — in progress, reached, exceeded, behind the
 * plan, paused, 0 %, a debt repaid; then the list rows with the icon plate: a link row, a name of 40 characters in a
 * narrow widget (cut, FR 5) and the loading skeleton. Every text comes from the messages (uk, en).
 */
export function GoalProgressDemo() {
  const t = useT();
  const sums = (key: string) => t(`gallery.goalProgress.sums.${key}` as MessageKey);
  const bar = (key: string, percent: number, extra: Partial<GoalProgressProps> = {}) => (
    <GoalProgress
      label={t(`gallery.goalProgress.${key}` as MessageKey)}
      percent={percent}
      summary={sums(key)}
      summaryText={sums(key)}
      {...extra}
    />
  );
  return (
    <div className="gallery-data-v2" data-case="goal-progress">
      <p className="ws-muted">{t("gallery.goalProgress.intro")}</p>
      <div className="gallery-goal-progress">
        {bar("goal", 62)}
        {bar("reached", 106.7, { over: t("gallery.goalProgress.over") })}
        {bar("behind", 50, { behind: { amount: t("gallery.goalProgress.behindAmount"), planPercent: 60 } })}
        {bar("paused", 40, { paused: true })}
        {bar("empty", 0)}
        <GoalProgress
          label={t("gallery.goalProgress.debt")}
          percent={34}
          summary={t("gallery.goalProgress.debtSummary")}
          summaryText={t("gallery.goalProgress.debtSummary")}
        />
      </div>
      <div className="gallery-goal-progress" data-case="goal-rows">
        {bar("goal", 62, { row: { icon: "plane", href: "#/gallery/tokens#g-progress" } })}
        <div className="gallery-goal-narrow">{bar("long", 75, { row: { icon: "plane" } })}</div>
        {bar("goal", 62, { row: { icon: "plane" }, loading: true })}
        {bar("goal", 62, {
          row: { icon: "plane", href: "#/gallery/tokens#g-progress", selected: true, home: true },
        })}
      </div>
    </div>
  );
}

/** CMP-49@ds FR 1–5, AC 1–5 in the gallery: the goal ring at 0, 53, 62, 100 and 130 %, not a goal, a link, a long name and loading. */
export function RingProgressDemo() {
  const t = useT();
  const name = (key: string) => t(`gallery.ring.${key}` as MessageKey);
  return (
    <div data-case="goal-ring">
      <p className="ws-muted">{t("gallery.ring.intro")}</p>
      <div className="gallery-ring">
        <RingProgress label={name("empty")} percent={0} goal />
        <RingProgress label={name("middle")} percent={53} goal />
        <RingProgress label={name("goal")} percent={62} goal />
        <RingProgress label={name("reached")} percent={100} goal />
        <RingProgress label={name("exceeded")} percent={130} goal />
        <RingProgress label={name("plain")} percent={70} />
        <RingProgress label={name("goal")} percent={62} goal href="#/gallery/tokens#g-ring" />
        <RingProgress label={name("long")} percent={75} goal />
        <RingProgress label={name("goal")} percent={62} goal loading />
      </div>
    </div>
  );
}
