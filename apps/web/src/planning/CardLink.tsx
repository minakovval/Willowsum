import { Icon, useTooltip } from "@willowsum/ui";
import "./cardLink.css";

/**
 * DS-01 «Перехід з картки»: the quiet «›» of a card that leads to a page, the card's one link. Its hit area covers the
 * whole card (`cardLink.css`); the controls inside the card stay above it. The tooltip follows the «›» alone, so it does
 * not open wherever the pointer crosses the card, and it still opens on keyboard focus.
 */
export function CardLink({ href, label }: { href: string; label: string }) {
  const { triggerProps, tooltip } = useTooltip(label);
  return (
    <>
      <a
        className="ws-icon-button ws-card-link"
        href={href}
        aria-label={label}
        aria-describedby={triggerProps?.["aria-describedby"]}
        onFocus={triggerProps?.onFocus}
        onBlur={triggerProps?.onBlur}
        onMouseDown={triggerProps?.onMouseDown}
      >
        <span
          className="ws-card-link-icon"
          ref={triggerProps?.ref}
          onMouseEnter={triggerProps?.onMouseEnter}
          onMouseLeave={triggerProps?.onMouseLeave}
        >
          <Icon name="chevron-right" size={16} />
        </span>
      </a>
      {tooltip}
    </>
  );
}
