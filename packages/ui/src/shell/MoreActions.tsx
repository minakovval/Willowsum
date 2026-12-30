import { useT } from "@willowsum/i18n";
import { Button } from "../button/Button.tsx";
import { Icon } from "../icons/Icon.tsx";
import { IconButton } from "../icons/IconButton.tsx";
import { Tooltip } from "../tooltip/Tooltip.tsx";
import { MenuButton, type MenuItem } from "./MenuButton.tsx";

/**
 * CMP-61@PoC AC11 (owner, 2026-12-30): the one counting rule of the product. No action — nothing; fewer than this —
 * each is its own visible control; this many or more — the «…» button «Ще дії» with a menu. A dangerous action counts
 * like any other (its confirmation dialog stays). Pages only pass the list; nobody else builds a «…».
 */
export const MENU_FROM = 3;

/** How one or two actions look: buttons with words, or icon buttons (where words do not fit). */
export type ActionLook = "named" | "icon";

interface MenuNames {
  /** The name of the menu when it must say more than «Ще дії» («Дії категорії «Кава»»). */
  menuLabel?: string | undefined;
  /** The name of the «…» button when a page has many («Ще дії: Кава»). */
  ariaLabel?: string | undefined;
  /** The line under the items (`MenuButton`); only a menu has it. */
  note?: string | undefined;
}

/** The extra actions of an entity in its heading (or a group, a panel). */
export function MoreActions({
  items,
  look = "named",
  ...menu
}: { items: readonly MenuItem[]; look?: ActionLook | undefined } & MenuNames) {
  if (items.length === 0) return null;
  if (items.length >= MENU_FROM) return <MoreMenu items={items} {...menu} />;
  return (
    <>
      {items.map((item) => (
        <OwnControl key={item.id} item={item} look={look} />
      ))}
    </>
  );
}

/**
 * CMP-61@PoC AC10, DS-12@PoC FR 6: the actions at the end of a table or list row, by the same rule; right-aligned, one or
 * two are small buttons that wrap. «…» shows on hover or focus of the row unless `alwaysVisible`. There is no edit
 * pencil (owner decision 2026-12-10): the row opens the editor on click.
 */
export function RowActions({
  items,
  look = "named",
  alwaysVisible = false,
}: {
  items: readonly MenuItem[];
  look?: ActionLook | undefined;
  /** «Регулярні платежі»: the «…» does not wait for a hover. */
  alwaysVisible?: boolean | undefined;
}) {
  return (
    <span className="ws-row-actions ws-row-actions--end">
      {items.length >= MENU_FROM ? (
        <MoreMenu items={items} reveal={!alwaysVisible} />
      ) : (
        items.map((item) => <OwnControl key={item.id} item={item} look={look} row />)
      )}
    </span>
  );
}

/** One action as its own control; a link stays a link in both looks. */
function OwnControl({ item, look, row }: { item: MenuItem; look: ActionLook; row?: boolean }) {
  const name = item.ariaLabel ?? item.label;
  if (look === "icon") {
    if (item.href === undefined)
      return <IconButton icon={item.icon} label={name} onClick={() => item.onSelect?.()} />;
    return (
      <Tooltip text={name}>
        <a className="ws-icon-button" href={item.href} aria-label={name}>
          <Icon name={item.icon} size={16} inButton />
        </a>
      </Tooltip>
    );
  }
  const words = item.short ?? item.label;
  return (
    <Button
      label={words}
      ariaLabel={name === words ? undefined : name}
      size={row ? "sm" : "md"}
      icon={row ? undefined : item.icon}
      href={item.href}
      disabled={item.disabled}
      onClick={() => item.onSelect?.()}
    />
  );
}

function MoreMenu({
  items,
  reveal,
  menuLabel,
  ariaLabel,
  note,
}: { items: readonly MenuItem[]; reveal?: boolean } & MenuNames) {
  const t = useT();
  return (
    <span className={reveal ? "ws-row-actions ws-row-actions--reveal" : "ws-row-actions"}>
      <MenuButton
        menuLabel={menuLabel ?? t("menu.moreActions")}
        ariaLabel={ariaLabel ?? t("menu.moreActions")}
        title={t("menu.moreActions")}
        placement="down"
        align="end"
        className="ws-icon-button"
        items={items}
        note={note}
      >
        <Icon name="more" size={16} inButton />
      </MenuButton>
    </span>
  );
}
