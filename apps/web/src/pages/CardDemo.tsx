import { Card } from "@willowsum/ui";
import { useI18n } from "@willowsum/i18n";

/**
 * CMP-53@PoC Card in the design-system gallery: a card with a short title, one with a 60-character title (two lines,
 * then the ellipsis and the tooltip), and the state card with the 12 px radius.
 */
export function CardDemo() {
  const { t } = useI18n();
  return (
    <div className="gallery-card">
      <p className="ws-muted">{t("gallery.card.intro")}</p>
      <div className="gallery-card__grid">
        <figure className="gallery-card__case" data-case="card-short">
          <figcaption className="ws-text-label ws-muted">{t("gallery.card.short")}</figcaption>
          <Card title={t("gallery.card.shortTitle")}>
            <p className="ws-muted">{t("gallery.card.body")}</p>
          </Card>
        </figure>
        <figure className="gallery-card__case" data-case="card-long">
          <figcaption className="ws-text-label ws-muted">{t("gallery.card.long")}</figcaption>
          <Card title={t("gallery.card.longTitle")}>
            <p className="ws-muted">{t("gallery.card.body")}</p>
          </Card>
        </figure>
        <figure className="gallery-card__case" data-case="card-state">
          <figcaption className="ws-text-label ws-muted">{t("gallery.card.state")}</figcaption>
          <Card title={t("gallery.card.stateTitle")} kind="state" tone="sunken">
            <p className="ws-muted">{t("gallery.card.body")}</p>
          </Card>
        </figure>
      </div>
    </div>
  );
}
