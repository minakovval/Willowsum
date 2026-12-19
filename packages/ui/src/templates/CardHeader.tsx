import type { ReactNode } from "react";
import type { MenuItem } from "../shell/MenuButton.tsx";
import { MoreActions } from "../shell/MoreActions.tsx";
import { TruncatedText } from "../tooltip/Tooltip.tsx";

export interface CardHeaderProps {
  title: string;
  /** The id of the heading, for `aria-labelledby` of the card. */
  id?: string | undefined;
  /** The level of the title: 2 on a page, 3 inside a card that has its own heading. */
  level?: 2 | 3;
  /** Actions at the end of the row (buttons). */
  actions?: ReactNode;
  /** Rare actions: «…» is last. */
  more?: readonly MenuItem[] | undefined;
}

/**
 * DS-24@ui-base FR 1 (R1) card header: the title in sentence case (Е-1 2: capitals only for table headings and group
 * labels), one line, then two, then an ellipsis with the full text in a tooltip; the actions and «…» at the end.
 */
export function CardHeader({ title, id, level = 2, actions, more }: CardHeaderProps) {
  const Heading = `h${level}` as "h2" | "h3";
  return (
    <header className="ws-card-header">
      <Heading id={id} className="ws-card-header__title">
        <TruncatedText text={title} maxLines={2} />
      </Heading>
      {actions || (more && more.length > 0) ? (
        <div className="ws-card-header__actions">
          {actions}
          {more && more.length > 0 ? <MoreActions items={more} /> : null}
        </div>
      ) : null}
    </header>
  );
}
