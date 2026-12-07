import { useCallback, useEffect, useRef, useState } from "react";
import { useT } from "@willowsum/i18n";
import { WillowsumMark, Wordmark } from "./Mark.tsx";

/** DS-02@PoC item 9: the smallest mark on screen, and the smallest horizontal logo (mark height × width), in px. */
export const MARK_MIN_SIZE = 16;
export const LOGO_MIN_MARK_HEIGHT = 24;
export const LOGO_MIN_WIDTH = 96;

export type LogoVariant = "horizontal" | "mark";

/** DS-02@PoC AC3: below 96 px of width or a mark under 24 px high, only the mark is shown. */
export function logoVariant(availableWidth: number, markSize: number): LogoVariant {
  return availableWidth >= LOGO_MIN_WIDTH && markSize >= LOGO_MIN_MARK_HEIGHT ? "horizontal" : "mark";
}

/**
 * The logo of a header (DS-02@PoC items 6, 7, 9): the horizontal logo — mark first, then the live-text name —
 * where it fits, the mark alone where it does not. The width is the one of the box the logo stands in, measured
 * when `availableWidth` is not given. With `href` the logo is a link named «Willowsum» (the mark inside is
 * decorative); without it the mark alone is an image named «Willowsum», the horizontal logo reads its text.
 */
export function Logo({
  markSize = LOGO_MIN_MARK_HEIGHT,
  availableWidth,
  href,
}: {
  readonly markSize?: number;
  readonly availableWidth?: number;
  readonly href?: string;
}) {
  const t = useT();
  const box = useRef<HTMLSpanElement>(null);
  const [measured, setMeasured] = useState<number>(Number.POSITIVE_INFINITY);
  // The width the horizontal logo needs, learnt while it is shown: the name may be wider than the 96 px minimum.
  const natural = useRef(0);
  const measure = useCallback(() => {
    const el = box.current;
    if (!el) return;
    const logo = el.querySelector<HTMLElement>(".ws-wordmark");
    if (logo) natural.current = logo.getBoundingClientRect().width;
    const width = el.getBoundingClientRect().width;
    setMeasured(width >= natural.current ? width : 0);
  }, []);
  const measuring = availableWidth === undefined && typeof ResizeObserver !== "undefined";
  useEffect(() => {
    const el = box.current;
    if (!measuring || !el) return;
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    // A web font arriving changes the width of the name: show the logo again and measure it anew.
    let live = true;
    void document.fonts?.ready.then(() => {
      if (!live) return;
      natural.current = 0;
      setMeasured(Number.POSITIVE_INFINITY);
    });
    return () => {
      live = false;
      observer.disconnect();
    };
  }, [measuring, measure]);

  const variant = logoVariant(availableWidth ?? measured, markSize);
  // After the logo is drawn again (width unknown, shown), learn its width and decide.
  useEffect(() => {
    if (measuring && measured === Number.POSITIVE_INFINITY) measure();
  }, [measuring, measured, measure]);
  const content =
    variant === "horizontal" ? (
      <Wordmark markSize={markSize} />
    ) : (
      <WillowsumMark size={markSize} decorative={href !== undefined} />
    );
  return (
    <span className="ws-logo" data-variant={variant} ref={box}>
      {href === undefined ? (
        content
      ) : (
        <a className="ws-logo-link" href={href} aria-label={t("brand.name")}>
          {content}
        </a>
      )}
    </span>
  );
}
