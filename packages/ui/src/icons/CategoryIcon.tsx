import { NodeSvg } from "./Icon.tsx";
import { CATEGORY_SVG_V1, type CategorySvgName } from "./registry-category-v1.generated.ts";
import type { GlyphNode } from "./registry.ts";

/**
 * BUD-01@PoC FR 10: the category icons — one glyph per icon name of the system tree
 * (`apps/api/src/modules/categories/domain/catalogue.ts`) and `shapes`, the icon of a new custom category. The API
 * stores the name; a name outside this set is drawn as `shapes`. The glyphs are SVG files in `svg-category-v1/`
 * (`registry-category-v1.generated.ts`), as the pinned Lucide set drew them before the package was removed (release
 * ds, row C2b part 1). The order is the order of the icon choice (system tree order, then `shapes`).
 */
// prettier-ignore
export const CATEGORY_ICON_NAMES = [
  "key-round", "zap", "hammer", "sofa", "spray-can", "sprout", "shield", "shopping-cart", "coffee", "bike", "bus",
  "fuel", "wrench", "car-front", "milestone", "smartphone", "wifi", "repeat", "stethoscope", "pill", "shield-plus",
  "dumbbell", "scissors", "graduation-cap", "baby", "shirt", "paw-print", "gift", "hand-heart", "ticket", "plane",
  "palette", "receipt", "landmark", "percent", "heart-handshake", "gavel", "circle-ellipsis", "wallet", "award",
  "store", "laptop", "building", "trending-up", "badge-percent", "package-open", "hand-coins", "tag", "circle-plus",
  "arrow-left-right", "scale", "shapes",
] as const satisfies readonly CategorySvgName[];

export type CategoryIconName = (typeof CATEGORY_ICON_NAMES)[number];

const CATEGORY_ICONS: Readonly<Record<CategoryIconName, GlyphNode>> = CATEGORY_SVG_V1;

export const isCategoryIcon = (v: unknown): v is CategoryIconName =>
  typeof v === "string" && Object.prototype.hasOwnProperty.call(CATEGORY_ICONS, v);

/** `#RRGGBB` as the API sends a category colour; anything else is not put into the style. */
const RGB = /^#[0-9A-Fa-f]{6}$/;

/**
 * BUD-01@PoC FR 10, AC17: a category's icon on its coloured circle — the colour is the category's (data from the API,
 * not a design token), the icon white or dark `ink` as the API decided by the 3 : 1 contrast (`iconTone`). Decorative:
 * the category's name is always next to it.
 */
export function CategoryDisc({
  color,
  icon,
  iconTone,
  size = 24,
}: {
  color: string;
  icon: string;
  iconTone: "white" | "ink";
  /** The circle in px: 24 in rows, 32 in the icon choice. */
  size?: 24 | 32;
}) {
  const node = isCategoryIcon(icon) ? CATEGORY_ICONS[icon] : CATEGORY_ICONS.shapes;
  return (
    <span
      className="ws-category-disc"
      data-size={size}
      data-icon-tone={iconTone}
      data-icon={isCategoryIcon(icon) ? icon : "shapes"}
      style={RGB.test(color) ? { backgroundColor: color } : undefined}
      aria-hidden="true"
    >
      <NodeSvg node={node} px={size === 32 ? 20 : 16} />
    </span>
  );
}
