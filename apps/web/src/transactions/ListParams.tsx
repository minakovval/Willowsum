import { useT } from "@willowsum/i18n";
import { Icon, MenuButton, type MenuItem } from "@willowsum/ui";

/**
 * The icon button «Параметри» (sliders) of the list toolbar: it opens the list's parameter menu under the button.
 * With no menu item there is no button (CMP-60@PoC «Стани», GRID-02@PoC FR 11).
 */
export function ListParams({ items }: { items: readonly MenuItem[] }) {
  const t = useT();
  if (items.length === 0) return null;
  return (
    <MenuButton
      menuLabel={t("tx.params")}
      ariaLabel={t("tx.params")}
      title={t("tx.params")}
      placement="down"
      align="end"
      className="ws-icon-button"
      items={items}
    >
      <Icon name="options" size={16} inButton />
    </MenuButton>
  );
}
