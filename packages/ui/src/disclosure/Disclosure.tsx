import { useId, useState, type ReactNode } from "react";
import { Icon } from "../icons/Icon.tsx";

export type DisclosureVariant = "row" | "inline" | "toggle";

/** `aria-*` (the accessible name when the text is not enough) and `data-*` go to the button unchanged. */
type PassThrough = { [K in `aria-label` | `data-${string}`]?: string | undefined };

export type DisclosureProps = PassThrough & {
  /** The heading: any content (a text, a row of columns). The page sets the column layout; the component adds none. */
  children?: ReactNode;
  /** `row` full width, `inline` text with an indicator, `toggle` the «show all / less» button without an indicator. */
  variant?: DisclosureVariant | undefined;
  /** Controlled state; with `onToggle`. Without it the component keeps the state itself (`defaultOpen`). */
  open?: boolean | undefined;
  defaultOpen?: boolean | undefined;
  onToggle?: ((open: boolean) => void) | undefined;
  /** The block shown when open, rendered by the component after the button (its `id` is `aria-controls`). */
  panel?: ReactNode;
  /** The `id` of a block the page renders itself (a table body, a list, a detail row). */
  controls?: string | undefined;
  /** The block stays in the DOM when closed (hidden): `aria-controls` is set in both states. */
  controlsInDom?: boolean | undefined;
  /** `false` leaves the chevron out (a row whose columns carry the meaning); default `true` except `toggle`. */
  indicator?: boolean | undefined;
  /** Nothing to show: the button is disabled and has no indicator (CMP-76 EC1). */
  empty?: boolean | undefined;
  className?: string | undefined;
};

/**
 * CMP-76@ui-base Disclosure: a `<button type="button">` that shows and hides a related block. `aria-expanded`
 * follows the state; `aria-controls` points at the block while it is in the DOM. Enter and Space (native
 * button) and a click toggle; the focus stays on the button. The chevron is `aria-hidden`.
 */
export function Disclosure({
  children,
  variant = "inline",
  open,
  defaultOpen = false,
  onToggle,
  panel,
  controls,
  controlsInDom = false,
  empty = false,
  indicator = true,
  className,
  ...rest
}: DisclosureProps) {
  const own = useId();
  const [inner, setInner] = useState(defaultOpen);
  const isOpen = !empty && (open ?? inner);
  const panelId = controls ?? (panel !== undefined ? `${own}-panel` : undefined);
  const toggle = () => {
    if (open === undefined) setInner(!isOpen);
    onToggle?.(!isOpen);
  };
  const classes = [
    "ws-disclosure",
    `ws-disclosure-${variant}`,
    variant === "toggle" ? "ws-button" : "",
    className,
  ]
    .filter(Boolean)
    .join(" ");
  return (
    <>
      <button
        type="button"
        className={classes}
        aria-expanded={isOpen}
        {...(panelId !== undefined && (isOpen || controlsInDom) ? { "aria-controls": panelId } : {})}
        disabled={empty}
        onClick={toggle}
        {...rest}
      >
        {variant !== "toggle" && indicator && !empty ? (
          <Icon name={isOpen ? "chevron-down" : "chevron-right"} size={16} />
        ) : null}
        {children}
      </button>
      {panel !== undefined && isOpen ? (
        <div id={panelId} className="ws-disclosure-panel">
          {panel}
        </div>
      ) : null}
    </>
  );
}
