import { useState, type ReactNode } from "react";
import { Button } from "../button/Button.tsx";
import { Icon, type IconName } from "../icons/Icon.tsx";
import { useDesign } from "../theme/useDesign.ts";

/** «i» information, «✓» success, «!» warning, «✕» error (CMP-19@PoC «Тони»). */
export type BannerTone = "info" | "success" | "warning" | "error";

export interface BannerAction {
  label: string;
  onAction?: (() => void) | undefined;
  /** The action leads to a page: the small button is a link (CMP-01 «Клавіатура і екранний читач»). */
  href?: string | undefined;
  /** The action is running: the button shows its loading state (CMP-19 «Стани»). */
  loading?: boolean | undefined;
  /** The action is unavailable now: the button is inactive and this reason is shown beside it (CMP-01 «Вимкнено»). */
  disabledReason?: string | undefined;
}

export interface BannerProps {
  tone: BannerTone;
  /** The heading. An `error` banner's heading starts with «Помилка» (the consumer's text). */
  title: string;
  /** The text under the heading; it wraps inside the banner. */
  text?: string | undefined;
  /** At most one action; none is allowed (DS-07@PoC EC2). */
  action?: BannerAction | undefined;
  /** «Вбудований»: inside a dialog, card or form. Smaller, at most one action, never a close button. */
  inline?: boolean | undefined;
  /** Shows «×» when given (page banners only); the banner then stays hidden until the consumer renders a new one. */
  onDismiss?: (() => void) | undefined;
  /** The accessible name of «×» («Закрити повідомлення»); required with `onDismiss`. */
  closeLabel?: string | undefined;
  /** Rendered once per merged group: how many situations it stands for (set by `BannerStack`). */
  count?: number | undefined;
  /** The accessible name of the live region, when the heading alone does not name it (e.g. «Масова дія»). */
  label?: string | undefined;
  /** What the message needs under its text on a screen: a progress bar, a link, an error of the action. */
  children?: ReactNode;
}

const MARKER: Readonly<Record<BannerTone, IconName>> = {
  info: "info",
  success: "check",
  warning: "warning",
  error: "close",
};

/**
 * CMP-19@PoC Banner: a message at the top of a page or section that stays until the situation changes. A 1 px `line`
 * frame, radius 8, `surface-inset`; the tone's marker (18 px, 16 px inline) and the words carry the meaning, no
 * coloured edge. An `error` is announced at once (`role="alert"`), the other tones politely (`role="status"`).
 * Text comes from the caller; the package holds no strings. Design v2 (CMP-19@ds) is in components.css: a tone
 * tint without a frame on a page banner; an error's place of «×» stays empty.
 */
export function Banner({
  tone,
  title,
  text,
  action,
  inline = false,
  onDismiss,
  closeLabel,
  count,
  label,
  children,
}: BannerProps) {
  const [closed, setClosed] = useState(false);
  const [design, designRef] = useDesign();
  // CMP-19@ds FR 3: in design v2 an error carries the warning triangle (the board draws one for both).
  const icon = design === "v2" && tone === "error" ? "warning" : MARKER[tone];
  if (closed) return null;
  const dismissible = !inline && onDismiss !== undefined;
  return (
    <div
      ref={designRef}
      className="ws-banner"
      data-tone={tone}
      data-variant={inline ? "inline" : "page"}
      data-count={count}
      role={tone === "error" ? "alert" : "status"}
      aria-label={label}
    >
      <span className="ws-banner-marker" aria-hidden="true">
        {/* The icon set has no 18 px size: the page marker draws the 20 px glyph and the styles set it to 18 px. */}
        <Icon name={icon} size={inline ? 16 : 20} />
      </span>
      <div className="ws-banner-body">
        <p className="ws-banner-title">{title}</p>
        {text ? <p className="ws-banner-text">{text}</p> : null}
        {children ? <div className="ws-banner-more">{children}</div> : null}
      </div>
      {action ? (
        <span className="ws-banner-action">
          <Button
            label={action.label}
            size="sm"
            variant="secondary"
            loading={action.loading ?? false}
            href={action.href}
            onClick={() => action.onAction?.()}
            {...(action.disabledReason
              ? { disabled: true as const, disabledReason: action.disabledReason }
              : {})}
          />
        </span>
      ) : null}
      {dismissible ? (
        <button
          type="button"
          className="ws-banner-close"
          aria-label={closeLabel}
          onClick={() => {
            setClosed(true);
            onDismiss();
          }}
        >
          <Icon name="close" size={16} inButton />
        </button>
      ) : null}
    </div>
  );
}

export interface BannerItem {
  /** One situation, one banner: the same id is shown once. */
  id: string;
  tone: BannerTone;
  title: string;
  text?: string | undefined;
  action?: BannerAction | undefined;
}

export interface BannerGroup {
  tone: BannerTone;
  items: readonly BannerItem[];
}

/** Several banners of one tone become one group; a situation given twice (same `id`) counts once. Order of first appearance. */
export function groupBanners(items: readonly BannerItem[]): BannerGroup[] {
  const seen = new Set<string>();
  const groups = new Map<BannerTone, BannerItem[]>();
  for (const item of items) {
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    const list = groups.get(item.tone);
    if (list) list.push(item);
    else groups.set(item.tone, [item]);
  }
  return [...groups].map(([tone, list]) => ({ tone, items: list }));
}

export interface BannerStackProps {
  banners: readonly BannerItem[];
  /** The heading of a merged banner for `count` ≥ 2 situations of one tone («3 підключення потребують дії»). */
  mergedTitle: (count: number, tone: BannerTone) => string;
  /** Optional text under a merged heading. */
  mergedText?: ((count: number, tone: BannerTone) => string | undefined) | undefined;
}

/**
 * CMP-19@PoC «Стани»: banners of one tone are merged into one with the count (DS-03@PoC FR 10); a tone with one
 * situation keeps its own heading, text and action. A merged banner has no action of its own (several different
 * actions would be several banners again).
 */
export function BannerStack({ banners, mergedTitle, mergedText }: BannerStackProps): ReactNode {
  return (
    <div className="ws-banner-stack">
      {groupBanners(banners).map(({ tone, items }) => {
        const [only] = items;
        if (items.length === 1 && only) {
          return (
            <Banner key={only.id} tone={tone} title={only.title} text={only.text} action={only.action} />
          );
        }
        return (
          <Banner
            key={`merged-${tone}`}
            tone={tone}
            count={items.length}
            title={mergedTitle(items.length, tone)}
            text={mergedText?.(items.length, tone)}
          />
        );
      })}
    </div>
  );
}
