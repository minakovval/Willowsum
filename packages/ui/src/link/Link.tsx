import type { HTMLAttributes, MouseEvent, ReactNode, Ref } from "react";
import { Icon, type IconName } from "../icons/Icon.tsx";

export type LinkTone = "default" | "muted";

/** `aria-*` and `data-*` attributes (`aria-expanded`, `aria-controls`, a test id) go to the element unchanged. */
type PassThrough = { [K in `aria-${string}` | `data-${string}`]?: string | boolean | undefined };

export type LinkProps = PassThrough & {
  /** The visible text; the place of use gives it (the component holds no strings). */
  children?: ReactNode;
  /** With a real address the element is `<a>`; without one (empty or `#` too) it is `<button type="button">`. */
  href?: string | undefined;
  /** A link to another site: opens with `rel="noopener noreferrer"` (CMP-75 AC3). */
  external?: boolean | undefined;
  /** `default` is the link colour; `muted` is the quiet link (`ink-muted`, `ink` on hover). */
  tone?: LinkTone | undefined;
  /** An optional 16 px icon before the text («+ Додати»). Icon only: pass `aria-label`. */
  icon?: IconName | undefined;
  /** Stretches to the width of the container («Показати ще»). */
  fullWidth?: boolean | undefined;
  /** In a line of running text: exempt from the 44 px touch target (no `::after` hit area). */
  inline?: boolean | undefined;
  /** An action that is not available: always a `<button disabled>` (out of the tab order), `disabled-ink`. */
  disabled?: boolean | undefined;
  onClick?: ((e: MouseEvent<HTMLElement>) => void) | undefined;
  className?: string | undefined;
  ref?: Ref<HTMLElement> | undefined;
};

/** An address that leads somewhere: not empty and not `#` (CMP-75 EC3). */
export const isRealHref = (href: string | undefined): href is string =>
  href !== undefined && href.trim() !== "" && href.trim() !== "#";

/**
 * CMP-75@ui-base Link: a text link to a page or an action styled as a link. `<a href>` with an address,
 * `<button type="button">` without; the look is the same. A standalone link has a 44 px hit area on `::after`
 * that takes no room in the layout; `inline` links in running text are exempt. The page sets the spacing.
 */
export function Link({
  children,
  href,
  external = false,
  tone = "default",
  icon,
  fullWidth = false,
  inline = false,
  disabled = false,
  onClick,
  className,
  ref,
  ...rest
}: LinkProps) {
  const classes = [
    "ws-text-link",
    tone === "muted" && "ws-text-link-muted",
    fullWidth && "ws-text-link-full",
    inline && "ws-text-link-inline",
    className,
  ]
    .filter(Boolean)
    .join(" ");
  const hasText = children !== undefined && children !== null && children !== false && children !== "";
  if ((import.meta as { env?: { DEV?: boolean } }).env?.DEV && !hasText && rest["aria-label"] === undefined) {
    console.warn("Link: no text and no aria-label (CMP-75 EC1)");
  }
  const content = (
    <>
      {icon ? <Icon name={icon} size={16} /> : null}
      {children}
    </>
  );
  const attrs = rest as HTMLAttributes<HTMLElement>;

  if (isRealHref(href) && !disabled) {
    return (
      <a
        {...attrs}
        ref={ref as Ref<HTMLAnchorElement>}
        href={href}
        className={classes}
        onClick={onClick}
        {...(external ? { target: "_blank", rel: "noopener noreferrer" } : {})}
      >
        {content}
      </a>
    );
  }
  return (
    <button
      {...attrs}
      ref={ref as Ref<HTMLButtonElement>}
      type="button"
      className={classes}
      disabled={disabled}
      onClick={onClick}
    >
      {content}
    </button>
  );
}
