import { useT } from "@willowsum/i18n";
import { Button } from "../button/Button.tsx";
import { Icon } from "../icons/Icon.tsx";
import { MenuButton, type MenuItem } from "./MenuButton.tsx";

/**
 * CMP-61@PoC AC11: the extra actions of an entity in its heading. One action that is not dangerous is a button with
 * its own name — never a «…» with one item; two or more, or a dangerous one, are the «…» button «Ще дії» with a menu.
 */
export function MoreActions({ items }: { items: readonly MenuItem[] }) {
  const [only] = items;
  if (only === undefined) return null;
  if (items.length === 1 && !only.danger) {
    return only.href !== undefined ? (
      <Button label={only.label} icon={only.icon} href={only.href} />
    ) : (
      <Button label={only.label} icon={only.icon} onClick={() => only.onSelect?.()} />
    );
  }
  return <MoreMenu items={items} />;
}

/**
 * CMP-61@PoC AC10, DS-12@PoC FR 6: the actions at the end of a table row. The «…» button «Ще дії» opens every action
 * of the row. There is no edit pencil (owner decision 2026-12-10): the row opens the editor on click.
 */
export function RowActions({ items }: { items: readonly MenuItem[] }) {
  return (
    <span className="ws-row-actions">{items.length > 0 ? <MoreMenu items={items} reveal /> : null}</span>
  );
}

function MoreMenu({ items, reveal }: { items: readonly MenuItem[]; reveal?: boolean }) {
  const t = useT();
  return (
    <span className={reveal ? "ws-row-actions ws-row-actions--reveal" : "ws-row-actions"}>
      <MenuButton
        menuLabel={t("menu.moreActions")}
        ariaLabel={t("menu.moreActions")}
        title={t("menu.moreActions")}
        placement="down"
        align="end"
        className="ws-icon-button"
        items={items}
      >
        <Icon name="more" size={16} inButton />
      </MenuButton>
    </span>
  );
}
