import { useT } from "@willowsum/i18n";
import { Delta, FitAmount } from "@willowsum/ui";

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
