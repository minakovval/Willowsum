import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { Icon, type IconName } from "../icons/Icon.tsx";
import { usePanelLayer } from "../select/usePanelLayer.ts";
import { useTooltip } from "../tooltip/Tooltip.tsx";

export interface MenuItem {
  id: string;
  label: string;
  /** The words of its own button when the action stands outside a menu (`MoreActions`) and `label` is too long. */
  short?: string;
  /** Its name when it stands alone and `label` does not say to what («Перейменувати: Житло»); it has the words of `short`. */
  ariaLabel?: string;
  /** One line under the label (CMP-69@ds «Меню «+ Додати»»); it describes the item, it is not part of its name. */
  subtitle?: string;
  icon: IconName;
  /** A caption over this item and the ones after it, with a line above («Особисте · лише для вас»). */
  group?: string;
  /** The name whose letter stands in place of the icon (a space in the profile menu). */
  avatar?: string;
  /** The item is where the user is (the current space): a check mark and `aria-current`. */
  current?: boolean;
  /** A link (the app routes on the URL hash). */
  href?: string;
  /** An action instead of a link: the menu closes and focus returns to the button. */
  onSelect?: () => void;
  /** An on/off option (`menuitemcheckbox`): «Параметри» → «Показати закриті» (FIN-01@PoC FR 22). */
  checked?: boolean;
  /**
   * One of several exclusive options (`menuitemradio`, CMP-58@PoC «Клавіатура»): the current one is `true`, gets the
   * focus when the menu opens and shows a check mark.
   */
  selected?: boolean;
  /**
   * The item cannot be picked now: `aria-disabled`, so it keeps its place for the keyboard and a screen reader; say why
   * in the menu's `note`, which describes it.
   */
  disabled?: boolean;
  /** A key that picks this item while the menu is open, shown on the right (UX-09 item 14). */
  shortcut?: { code: string; label: string };
  /**
   * A dangerous action («Закрити рахунок», «Видалити»; CMP-61@PoC «Стани пункту»): `loss` text, after a separator.
   * The consumer puts it last.
   */
  danger?: boolean;
  /** A 1 px `line` separator before this item, between groups of actions (CMP-61@PoC «Будова»). */
  separator?: boolean;
}

/** An ancestor that hides or scrolls what leaves it (a card with `overflow: hidden`) would cut the opened menu. */
function clippedByAncestor(menu: HTMLElement): boolean {
  const m = menu.getBoundingClientRect();
  for (let box = menu.parentElement; box && box !== document.body; box = box.parentElement) {
    const { overflowX, overflowY } = getComputedStyle(box);
    if (overflowX === "visible" && overflowY === "visible") continue;
    const r = box.getBoundingClientRect();
    if (m.left < r.left || m.right > r.right || m.top < r.top || m.bottom > r.bottom) return true;
  }
  return false;
}

/**
 * A button that opens a menu of links (UX-09 items 14, 17–18: «+ Додати», the profile menu).
 * The first item gets the focus on open; arrows move, Esc and Tab close, a click outside closes,
 * an item's shortcut key picks it.
 */
export function MenuButton({
  menuLabel,
  items,
  placement,
  align = "start",
  className,
  ariaLabel,
  title,
  tooltip,
  note,
  kicker,
  menuClassName,
  header,
  children,
}: {
  menuLabel: string;
  items: readonly MenuItem[];
  /** Where the menu opens by default; it turns over when it would not be fully visible there (CMP-61@PoC AC5). */
  placement: "down" | "up";
  /** Which edge of the button the menu lines up with; `end` for a button at the right of a toolbar. */
  align?: "start" | "end";
  className: string;
  /** For an icon-only button. */
  ariaLabel?: string | undefined;
  title?: string | undefined;
  /** A CMP-25 tooltip on the button (hover and keyboard focus), instead of the native `title`. */
  tooltip?: string | undefined;
  /**
   * A line of text under the items, after a separator: why an action is not there (BUD-01@PoC FR 12: «Категорію з
   * транзакціями… не можна видалити…»). It describes the menu (`aria-describedby`); it is not an item.
   */
  note?: string | undefined;
  /** A small caption above the items («Створити»); the menu keeps its own accessible name. */
  kicker?: string | undefined;
  menuClassName?: string | undefined;
  /** Content over the items (who is signed in); it is not an item. */
  header?: ReactNode;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLUListElement>(null);
  const { triggerProps, tooltip: tip } = useTooltip(tooltip ?? "", tooltip !== undefined && !open);

  // CMP-61@PoC AC5: the opened menu is measured before paint; it goes to the side with room, and when neither side
  // holds it, it takes the larger side and scrolls. Set on the element (no state in an effect).
  useLayoutEffect(() => {
    const menu = menuRef.current;
    const button = buttonRef.current;
    if (!open || !menu || !button) return;
    const rect = button.getBoundingClientRect();
    const { height, width } = menu.getBoundingClientRect();
    const gap = 4;
    const margin = 8;
    const below = window.innerHeight - rect.bottom - gap - margin;
    const above = rect.top - gap - margin;
    let side = placement;
    if (placement === "down" ? height > below && above > below : height > above && below > above)
      side = placement === "down" ? "up" : "down";
    menu.classList.remove("ws-menu-up", "ws-menu-down");
    menu.classList.add(`ws-menu-${side}`);
    const room = side === "down" ? below : above;
    menu.style.maxBlockSize = height > room && room > 0 ? `${room}px` : "";
    // The same across: a menu that would run past the window's edge lines up with the button's other edge instead.
    const fitsStart = rect.left + width <= window.innerWidth;
    const fitsEnd = rect.right - width >= 0;
    const end = align === "end" ? fitsEnd || !fitsStart : !fitsStart && fitsEnd;
    menu.classList.toggle("ws-menu-end", end);
  }, [open, placement, align]);

  // A menu its card would cut is a layer over the card, placed against the button (after the effect above).
  const anchor = useCallback(() => buttonRef.current, []);
  usePanelLayer(open, menuRef, {
    fit: align === "end" ? "end" : "start",
    anchor,
    clipped: clippedByAncestor,
  });

  useEffect(() => {
    if (!open) return;
    const menu = menuRef.current;
    (
      menu?.querySelector<HTMLElement>('[role="menuitemradio"][aria-checked="true"]') ??
      menu?.querySelector<HTMLElement>('[role^="menuitem"]')
    )?.focus();
    const onPointer = (e: PointerEvent | MouseEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onPointer);
    return () => document.removeEventListener("mousedown", onPointer);
  }, [open]);

  const close = (refocus: boolean) => {
    setOpen(false);
    if (refocus) buttonRef.current?.focus();
  };

  const onMenuKeyDown = (e: KeyboardEvent<HTMLUListElement>) => {
    const links = Array.from(menuRef.current?.querySelectorAll<HTMLElement>('[role^="menuitem"]') ?? []);
    const at = links.indexOf(document.activeElement as HTMLElement);
    if (e.key === "Escape") {
      e.preventDefault();
      close(true);
    } else if (e.key === "Tab") {
      setOpen(false);
    } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const step = e.key === "ArrowDown" ? 1 : -1;
      links[(at + step + links.length) % links.length]?.focus();
    } else if (!e.altKey && !e.ctrlKey && !e.metaKey) {
      const item = items.find((i) => i.shortcut?.code === e.code && !i.disabled);
      if (item) {
        e.preventDefault();
        e.stopPropagation();
        if (item.href !== undefined) {
          setOpen(false);
          window.location.assign(item.href);
        } else close(true);
        item.onSelect?.();
      }
    }
  };

  return (
    <div className="ws-menu-root" ref={rootRef}>
      <button
        {...triggerProps}
        ref={(el) => {
          buttonRef.current = el;
          triggerProps?.ref(el);
        }}
        type="button"
        className={className}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        aria-label={ariaLabel}
        title={title}
        onClick={() => setOpen((v) => !v)}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown" && !open) {
            e.preventDefault();
            setOpen(true);
          }
        }}
      >
        {children}
      </button>
      {tip}
      {open ? (
        <ul
          id={id}
          ref={menuRef}
          role="menu"
          aria-label={menuLabel}
          aria-describedby={note ? `${id}-note` : undefined}
          className={`ws-menu ws-menu-${placement}${align === "end" ? " ws-menu-end" : ""}${
            menuClassName ? ` ${menuClassName}` : ""
          }`}
          onKeyDown={onMenuKeyDown}
        >
          {header ? (
            <li role="none" className="ws-menu-header">
              {header}
            </li>
          ) : null}
          {kicker ? (
            <li role="none" className="ws-menu-kicker" aria-hidden="true">
              {kicker}
            </li>
          ) : null}
          {items.map((item, index) => {
            const named = item.subtitle
              ? { "aria-labelledby": `${id}-${item.id}-label`, "aria-describedby": `${id}-${item.id}-sub` }
              : {};
            const content = (
              <>
                {item.subtitle ? (
                  <span className="ws-menu-tile">
                    <Icon name={item.icon} size={16} />
                  </span>
                ) : item.avatar ? (
                  <span className="ws-menu-avatar" aria-hidden="true">
                    {item.avatar.charAt(0).toUpperCase()}
                  </span>
                ) : (
                  <Icon name={item.icon} size={16} />
                )}
                {item.subtitle ? (
                  <span className="ws-menu-text">
                    <span id={`${id}-${item.id}-label`} className="ws-menu-label">
                      {item.label}
                    </span>
                    <span id={`${id}-${item.id}-sub`} className="ws-menu-subtitle">
                      {item.subtitle}
                    </span>
                  </span>
                ) : (
                  <span className="ws-menu-label">{item.label}</span>
                )}
                {item.checked || item.selected || item.current ? <Icon name="check" size={16} /> : null}
                {item.shortcut ? (
                  <kbd className="ws-menu-shortcut" aria-hidden="true">
                    {item.shortcut.label}
                  </kbd>
                ) : null}
              </>
            );
            const role =
              item.selected !== undefined
                ? "menuitemradio"
                : item.checked === undefined
                  ? "menuitem"
                  : "menuitemcheckbox";
            const ariaChecked = item.selected ?? item.checked;
            // No line above the first item, unless a header stands over it.
            const separator =
              (index > 0 || header) && (item.danger || item.separator || item.group) ? (
                <li role="separator" className="ws-menu-separator" key={`${item.id}-separator`} />
              ) : null;
            const group = item.group ? (
              <li role="none" className="ws-menu-kicker" key={`${item.id}-group`}>
                {item.group}
              </li>
            ) : null;
            return [
              separator,
              group,
              <li key={item.id} role="none">
                {item.href !== undefined ? (
                  <a
                    {...named}
                    role={role}
                    aria-checked={ariaChecked}
                    aria-current={item.current ? "true" : undefined}
                    className="ws-menu-item"
                    data-tone={item.danger ? "danger" : undefined}
                    href={item.href}
                    aria-keyshortcuts={item.shortcut?.label}
                    onClick={() => setOpen(false)}
                  >
                    {content}
                  </a>
                ) : (
                  <button
                    {...named}
                    type="button"
                    role={role}
                    aria-checked={ariaChecked}
                    className="ws-menu-item"
                    data-tone={item.danger ? "danger" : undefined}
                    aria-keyshortcuts={item.shortcut?.label}
                    aria-disabled={item.disabled || undefined}
                    {...(item.disabled && note ? { "aria-describedby": `${id}-note` } : {})}
                    onClick={() => {
                      if (item.disabled) return;
                      close(true);
                      item.onSelect?.();
                    }}
                  >
                    {content}
                  </button>
                )}
              </li>,
            ];
          })}
          {note ? (
            <>
              <li role="separator" className="ws-menu-separator" />
              <li role="none" id={`${id}-note`} className="ws-menu-note">
                {note}
              </li>
            </>
          ) : null}
        </ul>
      ) : null}
    </div>
  );
}
