import { IconSvg, NodeSvg, type IconName } from "./Icon.tsx";
import { CATEGORY_SVG_V1, type CategorySvgName } from "./registry-category-v1.generated.ts";
import { CATEGORY_SVG_V2, type CategorySvgV2Name } from "./registry-category.generated.ts";
import type { GlyphNode } from "./registry.ts";

/**
 * BUD-01@PoC FR 10: the category icons — one glyph per icon name of the system tree
 * (`apps/api/src/modules/categories/domain/catalogue.ts`) and `shapes`, the icon of a new custom category. The API
 * stores the name; a name outside this set is drawn as `shapes`. The order is the order of the icon choice (system
 * tree order, then `shapes`). Design v1 draws `svg-category-v1/` (`registry-category-v1.generated.ts`), as the pinned
 * Lucide set drew them before the package was removed (release ds, row C2b part 1); design v2 draws `CATEGORY_ICONS_V2`.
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

/**
 * Release ds, row C2b part 2 (DS-12@ds FR 1 «Одна іконка — одне значення»): the category icon names whose meaning a
 * registry role already has are drawn by that role in design v2, so the same thing has one glyph everywhere.
 */
export const CATEGORY_ICON_ROLES = {
  shield: "insurance-home",
  "car-front": "insurance-vehicle",
  repeat: "recurring",
  "shield-plus": "insurance-health",
  plane: "plane",
  "heart-handshake": "insurance-life",
  laptop: "laptop",
  tag: "tag",
  shapes: "other",
} as const satisfies Partial<Record<CategoryIconName, IconName>>;

/**
 * Design v2 (release ds, row C2b part 2; owner, 2026-12-20: «Малюю я, ви дивитесь у галереї»): every category icon
 * name → its glyph drawn by the DS-12@ds FR 1 set rules (`svg-category/`, `registry-category.generated.ts`) or its
 * registry role (`CATEGORY_ICON_ROLES`). The two parts cover every name exactly once (the type checks it).
 */
export const CATEGORY_ICONS_V2: Readonly<Record<CategoryIconName, GlyphNode | IconName>> = {
  ...CATEGORY_SVG_V2,
  ...CATEGORY_ICON_ROLES,
} satisfies Record<CategorySvgV2Name | keyof typeof CATEGORY_ICON_ROLES, GlyphNode | IconName>;

export const isCategoryIcon = (v: unknown): v is CategoryIconName =>
  typeof v === "string" && Object.prototype.hasOwnProperty.call(CATEGORY_ICONS, v);

/** BUD-01@PoC FR 10: what a category's card says about its look, as `GET /v1/categories` sends it. */
export interface CategoryCard {
  /** `#RRGGBB`. */
  color: string;
  /** The category's icon name (`CATEGORY_ICON_NAMES`; an unknown one — `shapes`). */
  icon: string;
  iconTone: "white" | "ink";
}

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
  drawing,
}: {
  color: string;
  icon: string;
  iconTone: "white" | "ink";
  /** The circle in px: 24 in rows, 32 in the icon choice. */
  size?: 24 | 32;
  /** Gallery only: `"v1"` draws the frozen design v1 glyph in any design, to show it beside the v2 one. */
  drawing?: "v1";
}) {
  const name: CategoryIconName = isCategoryIcon(icon) ? icon : "shapes";
  return (
    <span
      className="ws-category-disc"
      data-size={size}
      data-icon-tone={iconTone}
      data-icon={name}
      style={RGB.test(color) ? { backgroundColor: color } : undefined}
      aria-hidden="true"
    >
      <NodeSvg
        node={CATEGORY_ICONS_V2[name]}
        nodeV1={CATEGORY_ICONS[name]}
        px={size === 32 ? 20 : 16}
        v1Only={drawing === "v1"}
      />
    </span>
  );
}

/**
 * The category's glyph inside a 16 px `Icon` box (CMP-28 «Будова»): design v2 draws the category icon the data names
 * (an unknown name — `shapes`, BUD-01@PoC FR 10); design v1 keeps the drawing of `fallback`, as before.
 */
export function CategoryGlyph({ category, fallback }: { category: string; fallback: IconName }) {
  return (
    <span className="ws-icon" data-size={16} aria-hidden>
      <IconSvg
        name={fallback}
        px={16}
        node={CATEGORY_ICONS_V2[isCategoryIcon(category) ? category : "shapes"]}
      />
    </span>
  );
}
