import { useI18n } from "@willowsum/i18n";
import { CATEGORY_ICON_NAMES, CATEGORY_ICON_ROLES, CategoryDisc, type CategoryIconName } from "@willowsum/ui";
import { colors } from "@willowsum/ui/tokens";

/** A synthetic category colour for the review: the chart tone 1 with the white icon, as the API sends it. */
const DISC = colors["chart-cat-1"].light;

const role = (name: CategoryIconName): string | undefined =>
  (CATEGORY_ICON_ROLES as Partial<Record<CategoryIconName, string>>)[name];

/**
 * The «Іконки категорій» section in design v2 (release ds, row C2b part 2; DS-12@ds, BUD-01 FR 10): every category icon
 * in the order of the icon choice, its design v1 drawing (frozen) beside its design v2 drawing, with the category's name,
 * so the owner can review the set and ask for any icon to be redrawn (owner decision 2026-12-20). The v1 disc draws
 * its v1 glyph by `drawing="v1"`: no element of the gallery but its frames chooses a design version.
 */
export function CategoryGlyphsV2Demo() {
  const { t } = useI18n();
  return (
    <>
      <p>{t("gallery.categoryGlyphs.intro")}</p>
      <ul className="gallery-icons gallery-icons--pairs" data-testid="category-glyphs">
        {CATEGORY_ICON_NAMES.map((name) => (
          <li key={name} data-icon={name}>
            <span className="gallery-icon-pair">
              <span data-glyph-version="v1">
                <CategoryDisc color={DISC} icon={name} iconTone="white" size={32} drawing="v1" />
              </span>
              <span data-glyph-version="v2">
                <CategoryDisc color={DISC} icon={name} iconTone="white" size={32} />
              </span>
              <span data-glyph-version="v2">
                <CategoryDisc color={DISC} icon={name} iconTone="white" />
              </span>
            </span>
            <span>{t(`gallery.categoryGlyphs.name.${name}`)}</span>
            <code>{role(name) === undefined ? name : `${name} = ${role(name)}`}</code>
          </li>
        ))}
      </ul>
    </>
  );
}
