import type { MouseEvent, Ref } from "react";
import { Tooltip } from "../tooltip/Tooltip.tsx";
import { Icon, type IconName } from "./Icon.tsx";

/** `data-*` attributes (a test id, a case name) go to the button unchanged. */
type DataAttributes = { [K in `data-${string}`]?: string | undefined };

export type IconButtonProps = {
  icon: IconName;
  /** The action as a verb or noun («Фільтр», «Закрити»): the accessible name and the tooltip. */
  label: string;
  /**
   * A longer text for the tooltip when the name alone does not explain («Що це?» → what the figure is); defaults to
   * `label`. `false`: no tooltip now — while the button's own popover is open, the tooltip would cover its text.
   */
  tooltip?: string | false | undefined;
  onClick?: ((e: MouseEvent<HTMLButtonElement>) => void) | undefined;
  /**
   * The pointer went down on the button. For a button that must not take the focus from a field (a password
   * «show» toggle): `preventDefault()` here keeps the focus where it was.
   */
  onMouseDown?: ((e: MouseEvent<HTMLButtonElement>) => void) | undefined;
  /** A toggle's state (`aria-pressed`); leave out for a plain action. */
  pressed?: boolean | undefined;
  className?: string | undefined;
  /** `compact` (28 px, a widget's header) instead of the default 32 px; the glyph is 16 px in both, the hit area 44 px. */
  compact?: boolean | undefined;
  /** A disclosure's state (`aria-expanded`): a row that opens its sub-rows. */
  expanded?: boolean | undefined;
  /** The ids of what the button shows or changes (`aria-controls`); left out while a disclosure is closed (`expanded={false}`). */
  controls?: string | undefined;
  /** Inactive but kept in the focus order (a dialog's «✕» while its action runs). */
  "aria-disabled"?: boolean | undefined;
  /** The button element, e.g. to return the focus to it when a dialog closes. */
  ref?: Ref<HTMLButtonElement> | undefined;
} & DataAttributes;

/**
 * CMP-59@PoC, CMP-33@PoC «Доступність»: a button that shows only an icon. Its name is required: it is the
 * accessible name (`aria-label`) and the same text is shown as the tooltip on hover and keyboard focus (CMP-25@PoC).
 * The icon is decorative and 16 px in a 32 px button (28 px `compact`); the hit area stays 44 × 44 px.
 */
export function IconButton({
  icon,
  label,
  tooltip,
  onClick,
  onMouseDown,
  pressed,
  className,
  compact,
  expanded,
  controls,
  "aria-disabled": ariaDisabled,
  ref,
  ...rest
}: IconButtonProps) {
  // DS-01 FR 35: the «i» of an explanation has one look everywhere and opens by a tap too.
  const info = icon === "info";
  const classes = [
    "ws-icon-button",
    (compact || info) && "ws-icon-button-compact",
    info && "ws-icon-button-info",
    className,
  ]
    .filter(Boolean)
    .join(" ");
  const dataAttributes = Object.fromEntries(Object.entries(rest).filter(([k]) => k.startsWith("data-")));
  return (
    <Tooltip text={tooltip === false ? "" : (tooltip ?? label)} openOnPress={info}>
      <button
        {...dataAttributes}
        ref={ref}
        type="button"
        className={classes}
        aria-label={label}
        aria-pressed={pressed}
        aria-expanded={expanded}
        aria-controls={expanded === false ? undefined : controls}
        aria-disabled={ariaDisabled}
        onClick={onClick}
        onMouseDown={onMouseDown}
      >
        <Icon name={icon} size={16} inButton />
      </button>
    </Tooltip>
  );
}
