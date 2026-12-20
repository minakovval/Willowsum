/**
 * Asset category colours — DS-07@ds item 16 (board DS11 «Категорії активів», QC01 option A). Design v2 only: v1 has
 * no such tokens (`design.ts` adds them to v2). The light values are the requirement table; the dark ones are derived
 * by `deriveDark` (Q-099 «а»): at least 3 : 1 with the dark `surface-200` and with the dark tone, and written back
 * into the DS-07 table (tokens.test.ts holds them to it).
 */
import { colors, CONTRAST_MINIMUM } from "./color.ts";
import { deriveDark } from "./derive.ts";

export const ASSET_CATEGORIES = [
  "property",
  "investments",
  "cash",
  "vehicles",
  "collectibles",
  "crypto",
] as const;
export type AssetCategory = (typeof ASSET_CATEGORIES)[number];

/** DS-07@ds item 16, light theme: the colour and the tone of each category. */
const LIGHT: Readonly<Record<AssetCategory, { colour: string; tone: string }>> = {
  property: { colour: "#3F6FD8", tone: "#EEF1F6" },
  investments: { colour: "#13A37F", tone: "#E8F5F0" },
  cash: { colour: "#7A8699", tone: "#F0F2F4" },
  vehicles: { colour: "#C76E18", tone: "#FBF0E4" },
  collectibles: { colour: "#9446AE", tone: "#F5EAF8" },
  crypto: { colour: "#A88507", tone: "#FBF5DC" },
};

export type AssetColorName = `asset-${AssetCategory}` | `asset-${AssetCategory}-tint`;

/** Every asset token with both theme values: `asset-<category>` (graphics only) and `asset-<category>-tint`. */
export const assetColors = Object.fromEntries(
  ASSET_CATEGORIES.flatMap((c) => {
    const dark = deriveDark(LIGHT[c].colour, colors["surface-200"].dark, CONTRAST_MINIMUM.ui);
    return [
      [`asset-${c}`, { light: LIGHT[c].colour, dark: dark.colour }],
      [`asset-${c}-tint`, { light: LIGHT[c].tone, dark: dark.tone }],
    ];
  }),
) as Readonly<Record<AssetColorName, { readonly light: string; readonly dark: string }>>;
