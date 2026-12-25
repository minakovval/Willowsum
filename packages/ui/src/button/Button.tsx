import type { MouseEvent, ReactNode, Ref } from "react";
import { useT } from "@willowsum/i18n";
import { Icon, type IconName } from "../icons/Icon.tsx";
import { useTooltip } from "../tooltip/Tooltip.tsx";

export type ButtonVariant = "primary" | "tonal" | "secondary" | "quiet" | "danger";
export type ButtonSize = "lg" | "md" | "sm";

interface ButtonBase {
  /** The action: a verb in sentence case, up to about 24 characters («Додати рахунок», «Видалити рахунок»). */
  label: string;
  /** `primary`: one per screen or area; `secondary`: an alternative; `quiet`: a light action; `danger`: deletes data. */
  variant?: ButtonVariant | undefined;
  /** `md` (36 px, the default, also in dialog action bars) or `sm` (32 px, table rows and banners). */
  size?: ButtonSize | undefined;
  /** An optional 16 px icon before the label (required with `iconOnly`). */
  icon?: IconName | undefined;
  /** Shows only the icon: the label becomes the accessible name and the tooltip (CMP-01 AC7). */
  iconOnly?: boolean | undefined;
  /**
   * The action is running: a spinner beside the label, the width unchanged, presses ignored, `aria-busy`, and
   * «Виконується» announced once. Pass `false` (not nothing) on a button that can be busy, so its live region
   * exists before the first announcement.
   */
  loading?: boolean | undefined;
  /** A link that looks like a button (CMP-01 «Клавіатура і екранний читач»: a link when it leads to a page). */
  href?: string | undefined;
  type?: "button" | "submit" | undefined;
  onClick?: ((e: MouseEvent<HTMLElement>) => void) | undefined;
  className?: string | undefined;
  /**
   * The accessible name when it must say more than the visible label («Відхилити» → «Відхилити платіж Netflix»).
   * It starts with the visible label (WCAG 2.5.3). An icon-only button's name is its `label`.
   */
  ariaLabel?: string | undefined;
  /** The button (or link) element, e.g. to return the focus to it when a dialog closes. */
  ref?: Ref<HTMLElement> | undefined;
  /** The id of an element that explains the button (`aria-describedby`), e.g. why a submit is not available. */
  describedBy?: string | undefined;
  /** A tooltip on hover and keyboard focus for a text button whose label needs more («+3 інших» → the list). */
  tooltip?: string | undefined;
  /** A disclosure or menu trigger's state (`aria-expanded`); leave out for a plain action. */
  expanded?: boolean | undefined;
  /** The button is the current item of a set of steps (`aria-current="step"`), e.g. a step of a wizard page. */
  current?: "step" | undefined;
  /** Called when a disabled (not busy) button is pressed, e.g. to show what is missing in a form. */
  onDisabledClick?: (() => void) | undefined;
}

/** `data-*` attributes (a test id, a case name) go to the element unchanged. */
type DataAttributes = { [K in `data-${string}`]?: string | undefined };

/**
 * CMP-01 «Вимкнено»: the same button at 35 % opacity, `aria-disabled` (it keeps its place in the focus order),
 * no text beside it. `disabledReason` is for a reason that is not obvious: it is the tooltip on hover and on
 * keyboard focus (AC6) and the button's description; leave it out when the reason is obvious (AC5).
 */
interface Availability {
  disabled?: boolean | undefined;
  disabledReason?: string | undefined;
}

export type ButtonProps = ButtonBase & Availability & DataAttributes;

/**
 * CMP-01@PoC Button: starts an action. Five variants and three sizes on the `.ws-button` styles; the visible
 * height is 36 (or 32) px, the hit area at least 44 × 44 px. A disabled button keeps its place in the focus order
 * (`aria-disabled`, not `disabled`); a non-obvious reason is its tooltip. Text comes from the caller.
 */
export function Button({
  label,
  variant = "secondary",
  size = "md",
  icon,
  iconOnly = false,
  loading,
  href,
  type = "button",
  onClick,
  className,
  ariaLabel,
  ref,
  disabled = false,
  disabledReason,
  describedBy,
  expanded,
  current,
  tooltip: tooltipText,
  onDisabledClick,
  ...rest
}: ButtonProps) {
  const t = useT();
  const inert = disabled || loading === true;
  // The tooltip: an icon-only button's name (AC9), with the reason after it when disabled; a text button shows
  // one for a disabled reason (AC6) or, when its label needs more, the `tooltip` prop (not in AC6; follow-up for CMP-01).
  const reason = disabled && disabledReason ? disabledReason : undefined;
  const tip = iconOnly ? (reason ? `${label} · ${reason}` : label) : (reason ?? tooltipText);
  const { triggerProps, tooltip } = useTooltip(tip ?? "", tip !== undefined);
  const classes = [
    "ws-button",
    variant !== "secondary" && `ws-button-${variant}`,
    size === "sm" && "ws-button-sm",
    size === "lg" && "ws-button-lg",
    icon && "ws-button-with-icon",
    iconOnly && "ws-button-icon-only",
    className,
  ]
    .filter(Boolean)
    .join(" ");

  const handleClick = (e: MouseEvent<HTMLElement>) => {
    if (inert) {
      // AC4 and AC5: neither a second press while busy nor a press on a disabled button starts the action
      // (and a submit button does not submit).
      e.preventDefault();
      if (disabled && loading !== true) onDisabledClick?.();
      return;
    }
    onClick?.(e);
  };

  const content = (
    <>
      {(icon || loading) && (
        <span className="ws-button-slot" aria-hidden="true">
          {loading ? (
            <span className="ws-spinner ws-button-spinner" />
          ) : (
            icon && <Icon name={icon} size={16} inButton />
          )}
        </span>
      )}
      {iconOnly ? null : <span className="ws-button-label">{label}</span>}
    </>
  );

  const dataAttributes = Object.fromEntries(Object.entries(rest).filter(([k]) => k.startsWith("data-")));
  const shared = {
    ...dataAttributes,
    ...triggerProps,
    "aria-describedby":
      [triggerProps?.["aria-describedby"], describedBy].filter(Boolean).join(" ") || undefined,
    ref: (el: HTMLElement | null) => {
      triggerProps?.ref(el);
      if (typeof ref === "function") ref(el);
      else if (ref) ref.current = el;
    },
    className: classes,
    "aria-label": iconOnly ? label : ariaLabel,
    "aria-disabled": disabled || undefined,
    "aria-busy": loading || undefined,
    "aria-expanded": expanded,
    "aria-current": current,
    onClick: handleClick,
  };

  const element = href ? (
    <a {...shared} href={href}>
      {content}
    </a>
  ) : (
    <button {...shared} type={type}>
      {content}
    </button>
  );
  return (
    <>
      {element}
      {tooltip}
      {loading !== undefined && (
        // One polite status: «Виконується» when the action starts, emptied when it ends (announced once).
        <span role="status" className="ws-visually-hidden ws-button-status">
          {loading ? t("button.busy") : ""}
        </span>
      )}
    </>
  );
}

/**
 * CMP-01 «Адаптивність»: buttons in a row wrap to the next line 16 px apart and never shrink; the main action
 * stands last (on the right).
 */
export function ButtonRow({ children, className }: { children: ReactNode; className?: string | undefined }) {
  return <div className={className ? `ws-button-row ${className}` : "ws-button-row"}>{children}</div>;
}

const AREA = 'main, section, form, dialog, [role="dialog"], [role="region"], header, aside';

/**
 * CMP-01 AC1: the `primary` buttons that share an area (the nearest section, form, dialog or landmark) with
 * another one. Empty when every area has at most one.
 */
export function primaryButtonViolations(root: ParentNode): Element[] {
  const byArea = new Map<Element | ParentNode, Element[]>();
  for (const el of root.querySelectorAll(".ws-button-primary")) {
    const area = el.parentElement?.closest(AREA) ?? root;
    byArea.set(area, [...(byArea.get(area) ?? []), el]);
  }
  return [...byArea.values()].filter((list) => list.length > 1).flat();
}
