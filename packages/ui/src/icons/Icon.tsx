import { createElement, useId, type ReactNode } from "react";
import { ICON_DOT, ICON_STROKE_BUTTON, iconStroke, type IconSize } from "../tokens/layout.ts";
import { isBadge, PART } from "./registry.ts";
import { ICON_SVG, type SvgRole } from "./registry.generated.ts";
// Release ds, row C2a prep: design v1 keeps its own glyphs and line (`design-v1.tsx`, `svg-v1/`).
import { byDesign, drawV1, glyphV1, strokeV1 } from "./design-v1.tsx";

/**
 * The Willowsum icon set (DS-12@ds, CMP-33@ds): 24 px grid, round caps and joins, outline only, `currentColor`, so
 * icons follow the light and dark theme without separate files (DS-12@ds FR 2, AC 7).
 *
 * - **Glyphs.** 103 roles (DS-12@ds AC 9): 5 menu glyphs of the owner's canvas, «відхилення» of the chart view menu, «інше» (owner, 2026-12-20, «Так, 97 з 'Інше'») and the 96 glyphs of the board DS11
 *   «Основи» under the board's names, in its five groups (`ICON_GROUPS`: 22 sections, 12 asset types, 9 money and
 *   cover, 53 actions and views, 6 navigation and status), and `other`, the fallback outside the groups for a type
 *   without an icon of its own (`assetTypeIcon`, `productIcon`). No glyph comes from a third-party set at run time.
 * - **Registry** (release ds, row B4): every role is drawn from its file `svg/<role>.svg` through the generated
 *   `registry.generated.ts` (`svg(role)`). A board role's file is the board cell as is (`nodeFromBoard`, written by
 *   `scripts/generate-icon-registry.ts --from-board`). A composed glyph's file holds the parent glyph and, marked
 *   `data-part="badge"`, its badge (`registry.ts`).
 * - **Stroke** by size in grid units (CMP-33@ds FR 1, Q-101: `iconStroke`): 2 at 16 px, 1.8 at 18 and 20 px, 1.6 at
 *   24 px and above; «+» and «✓» inside buttons draw 1.5 px on screen (`inButton`). Dots (tiny circles or zero-length
 *   segments) become solid 2.5 px dots (`draw`, DS-12@ds FR 2).
 * - **Design v1** stays as it was (`design-v1.tsx`, `svg-v1/`): under `[data-design="v1"]` the v1 layer is shown.
 *
 * Where the board DS11 and the requirement differ, the requirement is drawn (release ds, row C2a):
 * - child icons, composed from the parent glyph (DS-12@ds FR 5): mortgage = debts + a house badge; public / private
 *   investment = investments + a globe / padlock badge (parent at 75 %, badge in the bottom-right 8 px box, the parent
 *   cut back around it); every insurance kind = the insured object (health = the board's medical kit, life = its heart,
 *   home = home, vehicle = vehicle, travel = its suitcase; owner, 2026-12-20) + the board's shield badge (Q-102);
 * - plain «insurance» = the board shield with a «✓» (CMP-33@ds AC5), so it differs from `shield`.
 * The badges follow the set's rules: 24 px grid, round joins, whole or half pixel coordinates.
 */

export type IconName =
  | "home"
  | "money"
  | "planning"
  | "recurring"
  | "afford"
  | "collapse"
  | "accounts"
  | "transactions"
  | "budget"
  | "goals"
  | "assets"
  | "investments"
  | "debts"
  | "locations"
  | "map"
  | "documents"
  | "vault"
  | "insurance"
  | "reports"
  | "notifications"
  | "assistant"
  | "household"
  | "settings"
  | "plans"
  | "wishlist"
  | "integrations"
  | "search"
  | "more"
  | "property"
  | "art"
  | "wine"
  | "collectable"
  | "watch"
  | "vehicle"
  | "boat"
  | "company"
  | "cash"
  | "crypto"
  | "pension"
  | "metals"
  | "plus"
  | "close"
  | "check"
  | "calendar"
  | "chevron-left"
  | "chevron-right"
  | "chevron-up"
  | "chevron-down"
  | "chevrons-up-down"
  | "eye"
  | "eye-off"
  | "edit"
  | "tag"
  | "note"
  | "trash"
  | "upload"
  | "download"
  | "camera"
  | "image"
  | "filter"
  | "sort"
  | "share"
  | "info"
  | "warning"
  | "external"
  | "lock"
  | "expand"
  | "play"
  | "grid"
  | "pie"
  | "bars"
  | "chart-view"
  | "chart-stacked"
  | "chart-waterfall"
  | "deviation"
  | "table"
  | "trend"
  | "card"
  | "mortgage"
  | "insurance-health"
  | "insurance-life"
  | "insurance-home"
  | "insurance-vehicle"
  | "insurance-travel"
  | "investment-public"
  | "investment-private"
  | "list"
  | "star"
  | "minus"
  | "target"
  | "plane"
  | "bag"
  | "laptop"
  | "shield"
  | "options"
  | "columns"
  | "sign-out"
  | "person"
  | "globe"
  | "key"
  | "receipt"
  | "wallet"
  | "other";

/** A glyph's elements: a registry node, or a category glyph node (`NodeSvg`). */
type DrawNode = readonly (readonly [
  tag: string,
  attrs: Readonly<Record<string, string | number | undefined>>,
])[];

/** What a glyph gets to draw with: a unique id for masks, the SVG stroke width and the dot size, in grid units. */
type GlyphContext = { id: string; sw: number; dot: number };
type Glyph = (ctx: GlyphContext) => ReactNode;

const camel = (attr: string) => attr.replace(/-([a-z])/g, (_, c: string) => c.toUpperCase());

/** The other dot form: zero-length segments ("M3 5h.01"). */
const DOT_PATH = /^(M[\d.]+[ ,][\d.]+h\.01)+$/;

/**
 * Glyph node → React elements. `fill` is dropped so the set stays outline only. Every dot — a circle of
 * radius ≤ 1, or a zero-length segment — becomes a solid dot `dot` grid units across (`ICON_DOT`, 2.5 px on screen),
 * not a ring (DS-12@ds FR 2): a circle whose own stroke covers its centre, or a round cap as wide as the dot.
 */
function draw(node: DrawNode, dot: number): ReactNode[] {
  return node.map(([tag, attrs], i) => {
    const props: Record<string, unknown> = { key: i };
    for (const [k, v] of Object.entries(attrs)) if (k !== "fill" && k !== PART) props[camel(k)] = v;
    const r = tag === "circle" ? Number(attrs.r) : NaN;
    if (r <= 1) {
      props.r = dot / 4;
      props.strokeWidth = dot / 2;
    }
    if (tag === "path" && DOT_PATH.test(String(attrs.d))) props.strokeWidth = dot;
    return createElement(tag, props);
  });
}

/** A group drawn at `scale` keeps the absolute line weight by dividing the stroke. */
function scaled(scale: number, x: number, y: number, sw: number, children: ReactNode) {
  return (
    <g transform={`translate(${x} ${y}) scale(${scale})`} strokeWidth={sw / scale}>
      {children}
    </g>
  );
}

/**
 * DS-12 item 5: child = parent glyph at 75 % (top left) + a badge in the bottom-right 8 px box (14…22) of the 24
 * grid; the parent is cut back 1.5 px around the badge.
 */
const withBadge =
  (parent: DrawNode, badge: DrawNode): Glyph =>
  ({ id, sw, dot }) => (
    <>
      <mask id={id} maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24">
        <rect width="24" height="24" fill="white" />
        <g fill="black" stroke="black" strokeWidth={sw + 3}>
          {draw(badge, dot)}
        </g>
      </mask>
      <g mask={`url(#${id})`}>{scaled(0.75, 0.5, 0.5, sw, draw(parent, dot / 0.75))}</g>
      {draw(badge, dot)}
    </>
  );

/**
 * A role drawn from its SVG file in the registry (release ds, row B4): `svg/<role>.svg` → `registry.generated.ts`. A
 * file with badge elements is a composed glyph (`withBadge`).
 */
function svg(role: SvgRole): Glyph {
  const node = ICON_SVG[role];
  const badge = node.filter(isBadge);
  if (badge.length > 0)
    return withBadge(
      node.filter((el) => !isBadge(el)),
      badge,
    );
  return ({ dot }) => draw(node, dot);
}

const GLYPHS: Record<IconName, Glyph> = {
  home: svg("home"),
  accounts: svg("accounts"),
  transactions: svg("transactions"),
  budget: svg("budget"),
  goals: svg("goals"),
  assets: svg("assets"),
  investments: svg("investments"),
  debts: svg("debts"),
  locations: svg("locations"),
  map: svg("map"),
  documents: svg("documents"),
  vault: svg("vault"),
  insurance: svg("insurance"),
  reports: svg("reports"),
  notifications: svg("notifications"),
  assistant: svg("assistant"),
  household: svg("household"),
  settings: svg("settings"),
  plans: svg("plans"),
  wishlist: svg("wishlist"),
  integrations: svg("integrations"),
  search: svg("search"),
  more: svg("more"),
  property: svg("property"),
  art: svg("art"),
  wine: svg("wine"),
  collectable: svg("collectable"),
  watch: svg("watch"),
  vehicle: svg("vehicle"),
  boat: svg("boat"),
  company: svg("company"),
  cash: svg("cash"),
  crypto: svg("crypto"),
  pension: svg("pension"),
  metals: svg("metals"),
  plus: svg("plus"),
  close: svg("close"),
  check: svg("check"),
  calendar: svg("calendar"),
  "chevron-left": svg("chevron-left"),
  "chevron-right": svg("chevron-right"),
  "chevron-up": svg("chevron-up"),
  "chevron-down": svg("chevron-down"),
  "chevrons-up-down": svg("chevrons-up-down"),
  eye: svg("eye"),
  "eye-off": svg("eye-off"),
  edit: svg("edit"),
  tag: svg("tag"),
  note: svg("note"),
  trash: svg("trash"),
  upload: svg("upload"),
  download: svg("download"),
  camera: svg("camera"),
  image: svg("image"),
  filter: svg("filter"),
  sort: svg("sort"),
  share: svg("share"),
  info: svg("info"),
  warning: svg("warning"),
  external: svg("external"),
  lock: svg("lock"),
  expand: svg("expand"),
  play: svg("play"),
  grid: svg("grid"),
  pie: svg("pie"),
  bars: svg("bars"),
  // CMP-58@accounts: the view button of a chart card and the icons of its menu items.
  "chart-view": svg("chart-view"),
  "chart-stacked": svg("chart-stacked"),
  "chart-waterfall": svg("chart-waterfall"),
  deviation: svg("deviation"),
  table: svg("table"),
  trend: svg("trend"),
  card: svg("card"),
  mortgage: svg("mortgage"),
  "insurance-health": svg("insurance-health"),
  "insurance-life": svg("insurance-life"),
  "insurance-home": svg("insurance-home"),
  "insurance-vehicle": svg("insurance-vehicle"),
  "insurance-travel": svg("insurance-travel"),
  "investment-public": svg("investment-public"),
  "investment-private": svg("investment-private"),
  list: svg("list"),
  star: svg("star"),
  minus: svg("minus"),
  target: svg("target"),
  // DS-12@PoC (owner, 2026-11-19, goal glyphs): the glyphs of the goal templates and the goal list (BUD-05).
  plane: svg("plane"),
  bag: svg("bag"),
  laptop: svg("laptop"),
  shield: svg("shield"),
  money: svg("money"),
  planning: svg("planning"),
  recurring: svg("recurring"),
  afford: svg("afford"),
  collapse: svg("collapse"),
  // CMP-33@PoC «Дії»: list parameters are sliders, never «…» (CMP-59 «Призначення»).
  options: svg("options"),
  columns: svg("columns"),
  "sign-out": svg("sign-out"),
  person: svg("person"),
  globe: svg("globe"),
  key: svg("key"),
  receipt: svg("receipt"),
  wallet: svg("wallet"),
  // DS-12 business rule and EC 1: the generic «інше», outside the five groups (DS-12@ds AC 9, owner 2026-12-20).
  other: svg("other"),
};

/** Every icon name, in the design board's order. */
export const ICON_NAMES = Object.keys(GLYPHS) as IconName[];

/**
 * DS-12@ds FR 4: the board DS11 groups and the 5 menu glyphs, 101 (22, 12, 9, 52, 6); `other` is the fallback outside them
 * (`ICON_FALLBACK`, DS-12@ds AC 9).
 */
export const ICON_GROUPS = {
  sections: [
    "home",
    "accounts",
    "transactions",
    "budget",
    "goals",
    "assets",
    "investments",
    "debts",
    "locations",
    "documents",
    "vault",
    "insurance",
    "reports",
    "notifications",
    "assistant",
    "household",
    "settings",
    "plans",
    "wishlist",
    "integrations",
    "search",
    "more",
  ],
  assetTypes: [
    "property",
    "art",
    "wine",
    "collectable",
    "watch",
    "vehicle",
    "boat",
    "company",
    "cash",
    "crypto",
    "pension",
    "metals",
  ],
  moneyAndCover: [
    "card",
    "mortgage",
    "investment-public",
    "investment-private",
    "insurance-health",
    "insurance-life",
    "insurance-home",
    "insurance-vehicle",
    "insurance-travel",
  ],
  actions: [
    "plus",
    "minus",
    "close",
    "check",
    "calendar",
    "chevron-left",
    "chevron-right",
    "chevron-up",
    "chevron-down",
    "chevrons-up-down",
    "eye",
    "eye-off",
    "edit",
    "tag",
    "note",
    "trash",
    "upload",
    "download",
    "camera",
    "image",
    "filter",
    "sort",
    "share",
    "external",
    "expand",
    "play",
    "grid",
    "list",
    "pie",
    "bars",
    "chart-view",
    "chart-stacked",
    "chart-waterfall",
    "deviation",
    "table",
    "trend",
    "map",
    "lock",
    "star",
    "target",
    "plane",
    "bag",
    "laptop",
    "shield",
    "collapse",
    "options",
    "columns",
    "sign-out",
    "person",
    "globe",
    "key",
    "receipt",
    "wallet",
  ],
  /** The board's «навігація і стан» (6): L1 sections and L2 pages without a section glyph (UX-09), then the status. */
  navigation: ["money", "planning", "recurring", "afford"],
  status: ["warning", "info"],
} as const satisfies Record<string, readonly IconName[]>;

export type IconGroup = keyof typeof ICON_GROUPS;

/**
 * DS-12@PoC item 4, item 10: the PoC set. No asset-type, insurance or investment icons in this release (they stay in
 * `ICON_GROUPS` for PoC v2); money is the card and the mortgage, the other products reuse section glyphs
 * (`PRODUCT_ICONS`).
 */
export const POC_ICON_GROUPS = {
  sections: ICON_GROUPS.sections,
  money: ["card", "mortgage"],
  actions: ICON_GROUPS.actions,
  navigation: ICON_GROUPS.navigation,
  status: ["check", "warning", "close", "info"],
} as const satisfies Record<string, readonly IconName[]>;

export type PocIconGroup = keyof typeof POC_ICON_GROUPS;

/** CMP-33@PoC «Гроші й кредит (продукти)»: account, card (unlike the loan), loan, mortgage; goal, other. */
export type ProductKind = "account" | "card" | "loan" | "mortgage" | "goal" | "other";

export const PRODUCT_ICONS: Readonly<Record<ProductKind, IconName>> = {
  account: "accounts",
  card: "card",
  loan: "debts",
  mortgage: "mortgage",
  goal: "goals",
  other: "other",
};

/** DS-12@PoC business rule and EC1: a product without an icon of its own shows the generic «інше». */
export const productIcon = (kind: string): IconName =>
  Object.prototype.hasOwnProperty.call(PRODUCT_ICONS, kind) ? PRODUCT_ICONS[kind as ProductKind] : "other";

/** DS-12@ds AC 9: the one role outside the five groups. */
export const ICON_FALLBACK = "other" satisfies IconName;

/** DS-12 business rule and EC 1: an asset type shows its own glyph (the key of the type); any other type, «інше». */
export const assetTypeIcon = (type: string): IconName =>
  (ICON_GROUPS.assetTypes as readonly string[]).includes(type) ? (type as IconName) : ICON_FALLBACK;

/** DS-12 item 5: parent → child pairs. */
export const ICON_PARENT_CHILD: readonly (readonly [IconName, IconName])[] = [
  ["debts", "mortgage"],
  ["investments", "investment-public"],
  ["investments", "investment-private"],
  // Insurance kinds: object + shield badge; the house and the car are icons of their own too.
  ["home", "insurance-home"],
  ["vehicle", "insurance-vehicle"],
];

export const isIconName = (v: unknown): v is IconName =>
  typeof v === "string" && Object.prototype.hasOwnProperty.call(GLYPHS, v);

/** Grid units of `screenPx` on screen at `px`, rounded to 0.001. */
const grid = (screenPx: number, px: number) => Math.round(((screenPx * 24) / px) * 1000) / 1000;

/**
 * A glyph drawn as the set draws its glyphs (DS-12: outline, stroke by size, solid dots), for the icons that are data
 * rather than interface names: the category icons of BUD-01@PoC FR 10 (`CategoryDisc`). Design v2 draws `node` — a
 * glyph node of `svg-category/`, or a registry role of the same meaning (composed ones with their badge) — and design
 * v1 draws `nodeV1` (`svg-category-v1/`) with the v1 line, exactly as before row C2b part 2 (`byDesign`).
 */
export function NodeSvg({
  node,
  nodeV1,
  px,
  v1Only = false,
}: {
  node: DrawNode | IconName;
  nodeV1: DrawNode;
  px: number;
  /** Draw only the design v1 drawing, whatever the design (the gallery's v1 beside v2 review). */
  v1Only?: boolean;
}) {
  const id = `ws-m-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const sw = iconStroke(px);
  const dot = grid(ICON_DOT, px);
  return (
    <svg
      viewBox="0 0 24 24"
      width={px}
      height={px}
      fill="none"
      stroke="currentColor"
      strokeWidth={sw}
      strokeLinecap="round"
      strokeLinejoin="round"
      focusable="false"
      aria-hidden="true"
    >
      {v1Only ? (
        <g strokeWidth={strokeV1(px, undefined)}>{drawV1(nodeV1, strokeV1(px, undefined))}</g>
      ) : (
        byDesign(
          typeof node === "string" ? GLYPHS[node]({ id, sw, dot }) : draw(node, dot),
          sw,
          () => drawV1(nodeV1, strokeV1(px, undefined)),
          strokeV1(px, undefined),
          "",
        )
      )}
    </svg>
  );
}

/** DS-12 item 3: tones. */
export type IconTone = "default" | "muted" | "brand" | "on-brand";

/** CMP-33@ds FR 1: «+» and «✓» inside buttons draw a 1.5 px line. */
const BUTTON_STROKE: ReadonlySet<IconName> = new Set<IconName>(["plus", "check"]);

/** DS-12 item 9: only pointing icons mirror in right-to-left languages. */
const DIRECTIONAL: ReadonlySet<IconName> = new Set<IconName>(["chevron-left", "chevron-right"]);

/**
 * The bare SVG. Without `stroke` the line goes by size (`iconStroke`, CMP-33@ds FR 1). `stroke` is a line weight in
 * screen pixels at any `px` («+» and «✓» in buttons); pass `absoluteStroke={false}` to treat it as grid units instead
 * (a large, thin picture such as the photo placeholder, whose dots keep twice its line).
 */
export function IconSvg({
  name,
  px,
  stroke,
  absoluteStroke = true,
  node,
}: {
  name: IconName;
  px: number;
  stroke?: number;
  absoluteStroke?: boolean;
  /** Design v2 draws this instead of `name`; v1 still draws `name` (the category chip of CMP-28). */
  node?: DrawNode | IconName | undefined;
}) {
  const id = `ws-m-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const sw = stroke === undefined ? iconStroke(px) : absoluteStroke ? grid(stroke, px) : stroke;
  const dot = absoluteStroke ? grid(ICON_DOT, px) : 2 * sw;
  const v1Sw = strokeV1(px, stroke, absoluteStroke);
  return (
    <svg
      viewBox="0 0 24 24"
      width={px}
      height={px}
      fill="none"
      stroke="currentColor"
      strokeWidth={sw}
      strokeLinecap="round"
      strokeLinejoin="round"
      focusable="false"
      aria-hidden="true"
    >
      {byDesign(
        node === undefined || typeof node === "string"
          ? GLYPHS[node ?? name]({ id, sw, dot })
          : draw(node, dot),
        sw,
        (maskId) => glyphV1(name, maskId, v1Sw),
        v1Sw,
        id,
      )}
    </svg>
  );
}

/**
 * `<Icon name size tone label inButton>`. Sizes 16 (text, chips), 20 (buttons), 24 (navigation, rows —
 * default), 32 and 40 (empty states). Decorative (hidden from screen readers) unless `label` is
 * given — then it is one image with that name (DS-12 item 6). `inButton`: the icon sits inside a button, so
 * «+» and «✓» draw 1.5 px (CMP-33@ds FR 1).
 */
export function Icon({
  name,
  size = 24,
  tone = "default",
  label,
  inButton = false,
}: {
  name: IconName;
  size?: IconSize;
  tone?: IconTone;
  label?: string | undefined;
  inButton?: boolean;
}) {
  const cls = ["ws-icon", tone !== "default" && `ws-icon-${tone}`, DIRECTIONAL.has(name) && "ws-dir-flip"]
    .filter(Boolean)
    .join(" ");
  return (
    <span
      className={cls}
      data-size={size}
      {...(label ? { role: "img", "aria-label": label } : { "aria-hidden": true })}
    >
      <IconSvg
        name={name}
        px={size}
        {...(inButton && BUTTON_STROKE.has(name) ? { stroke: ICON_STROKE_BUTTON } : {})}
      />
    </span>
  );
}
