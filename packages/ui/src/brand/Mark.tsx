import { useT } from "@willowsum/i18n";
import { MARK } from "./mark.generated.ts";

/**
 * The product mark — DS-02: the shapes of `brand/` (generated into `mark.generated.ts`), back to front. Each shape takes
 * its fill from the theme token `--ws-mark-N`, so one file draws the light and the dark colours. Never mirrored in
 * right-to-left languages.
 */
export function BrandMark({ size = 24, decorative = false }: { size?: number; decorative?: boolean }) {
  const t = useT();
  const a11y = decorative
    ? ({ "aria-hidden": true } as const)
    : ({ role: "img", "aria-label": t("brand.markLabel") } as const);
  return (
    <svg
      className="ws-mark"
      width={Math.max(size, 16)}
      height={Math.max(size, 16)}
      viewBox={MARK.viewBox}
      focusable="false"
      {...a11y}
    >
      {MARK.shapes.map((shape, i) => (
        <path key={i} className={`ws-mark-${i + 1}`} d={shape.d} transform={shape.transform} />
      ))}
    </svg>
  );
}

/** Mark + live-text wordmark (DS-02 item 7: Inter Tight 600, −2 % tracking, colour ink). */
export function Wordmark({ markSize = 24 }: { markSize?: number }) {
  const t = useT();
  return (
    <span className="ws-wordmark">
      <BrandMark size={markSize} decorative />
      <span className="ws-wordmark-name">{t("brand.name")}</span>
    </span>
  );
}
