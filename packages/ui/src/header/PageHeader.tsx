import type { ReactNode } from "react";
import { IconButton } from "../icons/IconButton.tsx";
import type { IconName } from "../icons/Icon.tsx";
import { MoreActions, type ActionLook } from "../shell/MoreActions.tsx";
import type { MenuItem } from "../shell/MenuButton.tsx";
import { TruncatedText } from "../tooltip/Tooltip.tsx";

/** A quiet secondary control of the header: an icon button, never a text button (CMP-10@PoC «Вміст»). */
export interface PageHeaderControl {
  icon: IconName;
  /** The accessible name and the tooltip. */
  label: string;
  onClick?: (() => void) | undefined;
}

/**
 * CMP-10@PoC PageHeader: the page title (`h1`, one line; cut off with an ellipsis and a tooltip only when it does not
 * fit), an optional subtitle, one primary action and the secondary controls as quiet icon buttons with tooltips.
 * `as="h2"` is for a sample inside a page that already has its `h1` (the gallery).
 */
export function PageHeader({
  title,
  subtitle,
  primary,
  controls = [],
  pageControl,
  more,
  moreLook,
  as: Heading = "h1",
}: {
  title: string;
  subtitle?: string | undefined;
  /** The one main action (a `primary` Button). */
  primary?: ReactNode;
  /** Secondary controls, left to right, after the primary action's neighbours: quiet icon buttons. */
  controls?: readonly PageHeaderControl[] | undefined;
  /** An optional quiet icon beside the title that concerns the whole page. */
  pageControl?: PageHeaderControl | undefined;
  /** The extra actions of the page, last in the row: one or two are buttons, three or more «…» (`MoreActions`). */
  more?: readonly MenuItem[] | undefined;
  /** How one or two extra actions look; words by default. */
  moreLook?: ActionLook | undefined;
  as?: "h1" | "h2" | undefined;
}) {
  return (
    <header className="ws-page-header">
      <div className="ws-page-header__text">
        <div className="ws-page-header__title">
          <Heading className="ws-page-header__heading">
            <TruncatedText text={title} />
          </Heading>
          {pageControl ? (
            <IconButton icon={pageControl.icon} label={pageControl.label} onClick={pageControl.onClick} />
          ) : null}
        </div>
        {subtitle ? <p className="ws-page-header__subtitle">{subtitle}</p> : null}
      </div>
      <div className="ws-page-header__actions">
        {controls.map((c) => (
          <IconButton key={c.label} icon={c.icon} label={c.label} onClick={c.onClick} />
        ))}
        {primary}
        {more && more.length > 0 ? <MoreActions items={more} look={moreLook} /> : null}
      </div>
    </header>
  );
}
