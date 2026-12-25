import { useI18n, type MessageKey } from "@willowsum/i18n";
import {
  Icon,
  ICON_FALLBACK,
  ICON_GROUPS,
  ICON_PARENT_CHILD,
  type IconGroup,
  type IconName,
} from "@willowsum/ui";

/** DS-12@ds FR 4: the board DS11 groups; the board's one group «навігація і стан» joins the code groups `navigation` and `status`. */
const BOARD_GROUPS: readonly (readonly [MessageKey, readonly IconGroup[]])[] = [
  ["gallery.icons.group.sections", ["sections"]],
  ["gallery.icons.group.assetTypes", ["assetTypes"]],
  ["gallery.icons.group.moneyAndCover", ["moneyAndCover"]],
  ["gallery.icons.group.actionsViews", ["actions"]],
  ["gallery.icons.group.navigationStatus", ["navigation", "status"]],
];

/** DS-12@ds FR 5, CMP-33@ds AC 5: the five insurance kinds (object + shield badge) and plain «insurance» (shield + ✓). */
const INSURANCE: readonly IconName[] = [
  ...ICON_GROUPS.moneyAndCover.filter((n) => n.startsWith("insurance-")),
  "insurance",
];

/**
 * The «Іконки» section in design v2 (release ds, row C2a): the board DS11 set in its five groups (101 glyphs) and the
 * fallback «інше» outside them (DS-12@ds AC 9), the insurance family at 32 px and every composed pair (parent → child).
 * Design v1 keeps its PoC section unchanged.
 */
export function IconSetV2Demo() {
  const { t } = useI18n();
  const list = (names: readonly IconName[], size: 24 | 32 = 24) => (
    <ul className="gallery-icons">
      {names.map((name) => (
        <li key={name}>
          <Icon name={name} size={size} />
          <code>{name}</code>
        </li>
      ))}
    </ul>
  );
  return (
    <>
      {BOARD_GROUPS.map(([label, groups]) => (
        <div key={label} className="gallery-icon-group">
          <h3>{t(label)}</h3>
          {list(groups.flatMap((group) => ICON_GROUPS[group]))}
        </div>
      ))}
      <div className="gallery-icon-group">
        <h3>{t("gallery.icons.fallback")}</h3>
        {list([ICON_FALLBACK])}
      </div>
      <div className="gallery-icon-group" id="g-icons-insurance">
        <h3>{t("gallery.icons.insurance")}</h3>
        {list(INSURANCE, 32)}
      </div>
      <h3>{t("gallery.icons.parentChild")}</h3>
      <ul className="gallery-icons gallery-icons--pairs">
        {ICON_PARENT_CHILD.map(([parent, child]) => (
          <li key={child}>
            <span className="gallery-icon-pair">
              <Icon name={parent} size={32} />
              <Icon name={child} size={32} />
            </span>
            <code>
              {parent} → {child}
            </code>
          </li>
        ))}
      </ul>
    </>
  );
}
