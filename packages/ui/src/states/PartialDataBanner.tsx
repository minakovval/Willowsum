import { useT } from "@willowsum/i18n";
import { Banner } from "../banner/Banner.tsx";

export interface PartialDataBannerProps {
  /** The link to the result of the last import (DAT-05@PoC FR 5). */
  importHref: string;
  /** What exactly is not updated, one sentence; optional. */
  text?: string;
}

/**
 * DAT-05@PoC FR 5 «Часткові дані»: one of the sources is unavailable, so the page shows what it has under this
 * banner «Частина даних не оновлена» with a link to the last import's result. The CMP-19 `warning` banner: the «!»
 * marker and the words carry the meaning (colour is not the only sign); a polite status, not an alert.
 */
export function PartialDataBanner({ importHref, text }: PartialDataBannerProps) {
  const t = useT();
  return (
    <Banner tone="warning" title={t("state.partial.title")} text={text}>
      <a className="ws-link" href={importHref}>
        {t("state.partial.link")}
      </a>
    </Banner>
  );
}
