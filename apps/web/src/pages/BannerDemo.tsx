import { useState } from "react";
import { useI18n, type MessageKey } from "@willowsum/i18n";
import { Banner, BannerStack, type BannerItem, type BannerTone } from "@willowsum/ui";

/**
 * CMP-19@PoC Banner in the design-system gallery, on synthetic texts (the screens that raise a failed payment or a
 * connection that needs action do not exist in the PoC, so the criteria are shown at component level): the four
 * tones, an error with its action, a banner with the action running, one without an action, one that can be closed,
 * three connections merged into one banner with the count, and the inline variant inside a dialog-like card.
 */
const TONES: readonly BannerTone[] = ["info", "success", "warning", "error"];

export function BannerDemo() {
  const { t, locale } = useI18n();
  const [busy, setBusy] = useState(false);
  const [closed, setClosed] = useState(0);
  const rules = new Intl.PluralRules(locale === "uk" ? "uk-UA" : "en");
  const connections: readonly BannerItem[] = ["a", "b", "c"].map((id) => ({
    id,
    tone: "warning",
    title: t("gallery.banner.connection.title"),
    action: { label: t("gallery.banner.connection.action"), onAction: () => undefined },
  }));
  const mergedTitle = (count: number) => {
    const rule = rules.select(count);
    const form =
      locale === "uk" ? (rule === "one" || rule === "few" ? rule : "many") : rule === "one" ? "one" : "many";
    return t(`gallery.banner.merged.${form}` as MessageKey, { count });
  };
  return (
    <div className="gallery-banner" data-case="banner">
      <p className="ws-muted">{t("gallery.banner.intro")}</p>
      <div className="gallery-banner__list" data-case="banner-tones">
        {TONES.map((tone) => (
          <Banner
            key={tone}
            tone={tone}
            title={t(`gallery.banner.tone.${tone}.title` as MessageKey)}
            text={t(`gallery.banner.tone.${tone}.text` as MessageKey)}
            action={
              tone === "error"
                ? { label: t("gallery.banner.payment.action"), onAction: () => undefined }
                : undefined
            }
          />
        ))}
      </div>
      <div className="gallery-banner__list" data-case="banner-running">
        <Banner
          tone="warning"
          title={t("gallery.banner.connection.title")}
          action={{ label: t("gallery.banner.running.action"), loading: busy, onAction: () => setBusy(true) }}
        />
      </div>
      <div className="gallery-banner__list" data-case="banner-no-action">
        <Banner tone="success" title={t("gallery.banner.import.title")} />
      </div>
      <div className="gallery-banner__list" data-case="banner-closable">
        {closed === 0 ? (
          <Banner
            tone="info"
            title={t("gallery.banner.closable.title")}
            text={t("gallery.banner.closable.text")}
            closeLabel={t("gallery.banner.close")}
            onDismiss={() => setClosed(1)}
          />
        ) : (
          <p className="ws-muted">{t("gallery.banner.closable.gone")}</p>
        )}
      </div>
      <div className="gallery-banner__list" data-case="banner-merged">
        <BannerStack banners={connections} mergedTitle={mergedTitle} />
      </div>
      <div className="gallery-banner__list" data-case="banner-long">
        <Banner
          tone="error"
          title={t("gallery.banner.long.title")}
          text={t("gallery.banner.long.text")}
          action={{ label: t("gallery.banner.payment.action"), onAction: () => undefined }}
          closeLabel={t("gallery.banner.close")}
          onDismiss={() => undefined}
        />
      </div>
      <div className="ws-card gallery-banner__dialog" data-case="banner-inline">
        <p className="ws-text-heading-3">{t("gallery.banner.inline.dialog")}</p>
        <Banner
          inline
          tone="info"
          title={t("gallery.banner.inline.title")}
          text={t("gallery.banner.inline.text")}
        />
      </div>
    </div>
  );
}
