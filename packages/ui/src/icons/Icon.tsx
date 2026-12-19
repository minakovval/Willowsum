import { createElement, useId, type ReactNode } from "react";
import {
  ArrowUpDown,
  CalendarRange,
  Camera,
  Car as CarIcon,
  ChartBarDecreasing,
  ChartBarStacked,
  ChartColumn,
  ChartNoAxesColumn,
  ChartLine,
  ChartPie,
  Calendar,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  ChevronsUpDown,
  Coins,
  CirclePercent,
  CreditCard,
  Download,
  LogOut,
  ExternalLink,
  Eye,
  EyeOff,
  HeartPulse,
  House,
  Image as ImageIcon,
  Info,
  Laptop,
  LayoutGrid,
  List,
  ListFilter,
  Lock,
  Map as MapIcon,
  Maximize,
  Minus,
  PanelLeftClose,
  Pencil,
  Plane,
  Play,
  Plus,
  Repeat,
  Scale,
  Shapes,
  SlidersHorizontal,
  Columns3,
  Share,
  Shield,
  ShoppingBag,
  Star,
  Table,
  Target,
  Trash2,
  TrendingUp,
  TriangleAlert,
  Upload,
  UserRound,
  StickyNote,
  Tag,
  X,
  type IconNode,
} from "lucide";
import { ICON_DOT, ICON_STROKE, ICON_STROKE_BUTTON, type IconSize } from "../tokens/layout.ts";
import type { GlyphNode } from "./registry.ts";
import { ICON_SVG, type SvgRole } from "./registry.generated.ts";

/**
 * The Willowsum icon set — DS-12. Based on the open-source Lucide set (lucide.dev, ISC licence,
 * pinned in package.json): 24 px grid, round caps and joins, outline only, `currentColor`, so
 * icons follow the theme without separate files. The stroke is 1.25 px *absolute* (canvas P0): the SVG
 * stroke width is scaled by 24 / size, so 16, 20, 24, 32 and 40 px icons all draw the same
 * 1.25 px line (Lucide's `absoluteStrokeWidth`).
 *
 * Registry by role (release ds, row B4): a role with a file `svg/<role>.svg` is drawn from the generated
 * `registry.generated.ts` (`svg(role)`); the files were seeded from the same Lucide glyphs, so nothing looks different.
 * The other roles still import their Lucide glyph here until they move to the registry.
 *
 * Every name maps to one Lucide glyph, except:
 * - child icons, composed from the parent glyph: mortgage = debts + a house badge; public /
 *   private investment = investments + a globe / padlock badge (parent at 75 %, badge in the
 *   bottom-right 8 px box, the parent cut back around it); every insurance kind = the insured
 *   object (health = heart-pulse, life = person, home = house, vehicle = car, travel = plane)
 *   + a shield badge; plain «insurance» = Lucide shield-check;
 * - `metals` (gold bars), drawn here because Lucide has no bullion glyph;
 * - the shield badge of the insurance kinds, drawn here because Lucide's shield does not fit the 8 px box.
 * Custom drawing follows Lucide's rules: 24 px grid, 1 px padding, round joins, whole or half
 * pixel coordinates, no detail closer than 2 px to another.
 *
 * Lucide draws a few dots as tiny circles or zero-length segments; each becomes a solid 2.5 px dot (`draw`).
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
  | "other";

/** What a glyph gets to draw with: a unique id for masks and the SVG stroke width in grid units. */
type GlyphContext = { id: string; sw: number };
type Glyph = (ctx: GlyphContext) => ReactNode;

const camel = (attr: string) => attr.replace(/-([a-z])/g, (_, c: string) => c.toUpperCase());

/** Lucide's other dot form: zero-length segments ("M3 5h.01"). */
const DOT_PATH = /^(M[\d.]+[ ,][\d.]+h\.01)+$/;

/**
 * Lucide node → React elements. `fill` is dropped so the set stays outline only. Every dot — a circle of
 * radius ≤ 1, or a zero-length segment — becomes a solid dot `ICON_DOT` (2.5 px) across on screen, not a ring
 * (DS-12@PoC item 2): a circle whose own stroke covers its centre, or a round cap as wide as the dot. `sw` is the
 * 1.25 px line in grid units, so the dot scales with it.
 */
function draw(node: IconNode | GlyphNode, sw: number): ReactNode[] {
  const dot = (ICON_DOT * sw) / ICON_STROKE;
  return node.map(([tag, attrs], i) => {
    const props: Record<string, unknown> = { key: i };
    for (const [k, v] of Object.entries(attrs)) if (k !== "fill") props[camel(k)] = v;
    const r = tag === "circle" ? Number(attrs.r) : NaN;
    if (r <= 1) {
      props.r = dot / 4;
      props.strokeWidth = dot / 2;
    }
    if (tag === "path" && DOT_PATH.test(String(attrs.d))) props.strokeWidth = dot;
    return createElement(tag, props);
  });
}

const lucide =
  (node: IconNode): Glyph =>
  ({ sw }) =>
    draw(node, sw);

/** A role drawn from its SVG file in the registry (release ds, row B4): `svg/<role>.svg` → `registry.generated.ts`. */
const svg =
  (role: SvgRole): Glyph =>
  ({ sw }) =>
    draw(ICON_SVG[role], sw);

/** A group drawn at `scale` keeps the absolute line weight by dividing the stroke. */
function scaled(scale: number, x: number, y: number, sw: number, children: ReactNode) {
  return (
    <g transform={`translate(${x} ${y}) scale(${scale})`} strokeWidth={sw / scale}>
      {children}
    </g>
  );
}

/* Badges for child icons, in the bottom-right 8 px box (14…22) as Lucide draws its modifiers. */
const BADGE_HOUSE: IconNode = [
  // Lucide shield-house's house.
  [
    "path",
    {
      d: "M15 22a1 1 0 0 1-1-1v-4a1 1 0 0 1 .445-.832l3-2a1 1 0 0 1 1.11 0l3 2A1 1 0 0 1 22 17v4a1 1 0 0 1-1 1z",
    },
  ],
  ["path", { d: "M18 22v-3" }],
];
const BADGE_GLOBE: IconNode = [
  // Lucide globe at 40 %.
  ["circle", { cx: "18", cy: "18", r: "4" }],
  ["path", { d: "M18 14a5.8 5.8 0 0 0 0 8 5.8 5.8 0 0 0 0-8" }],
  ["path", { d: "M14 18h8" }],
];
const BADGE_LOCK: IconNode = [
  // Lucide folder-lock's padlock.
  ["rect", { x: "14", y: "17", width: "8", height: "5", rx: "1" }],
  ["path", { d: "M20 17v-2a2 2 0 1 0-4 0v2" }],
];

/** DS-12 item 5: child = parent glyph at 75 % (top left) + a badge; the parent is cut back 1.5 px around the badge. */
const withBadge =
  (parent: IconNode, badge: IconNode): Glyph =>
  ({ id, sw }) => (
    <>
      <mask id={id} maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24">
        <rect width="24" height="24" fill="white" />
        <g fill="black" stroke="black" strokeWidth={sw + 3}>
          {draw(badge, sw)}
        </g>
      </mask>
      <g mask={`url(#${id})`}>{scaled(0.75, 0.5, 0.5, sw, draw(parent, sw / 0.75))}</g>
      {draw(badge, sw)}
    </>
  );

/** Custom badge: a shield in the Lucide manner, inside the bottom-right 8 px box (x 14.5–21.5, y 14–22), half-pixel grid. */
const BADGE_SHIELD: IconNode = [
  [
    "path",
    {
      d: "M18 14c1 .5 2.5 1 3.5 1v3c0 2.5-1.5 3.5-3.5 4-2-.5-3.5-1.5-3.5-4v-3c1 0 2.5-.5 3.5-1z",
    },
  ],
];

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
  map: lucide(MapIcon),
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
  // Custom: three bars in a pyramid; Lucide has no bullion glyph.
  metals: () => (
    <>
      <path d="M7 13l1.5-6h7l1.5 6z" />
      <path d="M2 19l1.5-6h7L12 19z" />
      <path d="M12 19l1.5-6h7l1.5 6z" />
    </>
  ),
  plus: lucide(Plus),
  close: lucide(X),
  check: lucide(Check),
  calendar: lucide(Calendar),
  "chevron-left": lucide(ChevronLeft),
  "chevron-right": lucide(ChevronRight),
  "chevron-up": lucide(ChevronUp),
  "chevron-down": lucide(ChevronDown),
  "chevrons-up-down": lucide(ChevronsUpDown),
  eye: lucide(Eye),
  "eye-off": lucide(EyeOff),
  edit: lucide(Pencil),
  tag: lucide(Tag),
  note: lucide(StickyNote),
  trash: lucide(Trash2),
  upload: lucide(Upload),
  download: lucide(Download),
  camera: lucide(Camera),
  image: lucide(ImageIcon),
  filter: lucide(ListFilter),
  sort: lucide(ArrowUpDown),
  share: lucide(Share),
  info: lucide(Info),
  warning: lucide(TriangleAlert),
  external: lucide(ExternalLink),
  lock: lucide(Lock),
  expand: lucide(Maximize),
  play: lucide(Play),
  grid: lucide(LayoutGrid),
  pie: lucide(ChartPie),
  bars: lucide(ChartColumn),
  // CMP-58@accounts: the view button of a chart card (Lucide chart-no-axes-column) and the icons of its menu items.
  "chart-view": lucide(ChartNoAxesColumn),
  "chart-stacked": lucide(ChartBarStacked),
  "chart-waterfall": lucide(ChartBarDecreasing),
  table: lucide(Table),
  trend: lucide(ChartLine),
  card: lucide(CreditCard),
  mortgage: withBadge(CirclePercent, BADGE_HOUSE),
  "insurance-health": withBadge(HeartPulse, BADGE_SHIELD),
  "insurance-life": withBadge(UserRound, BADGE_SHIELD),
  "insurance-home": withBadge(House, BADGE_SHIELD),
  "insurance-vehicle": withBadge(CarIcon, BADGE_SHIELD),
  "insurance-travel": withBadge(Plane, BADGE_SHIELD),
  "investment-public": withBadge(TrendingUp, BADGE_GLOBE),
  "investment-private": withBadge(TrendingUp, BADGE_LOCK),
  list: lucide(List),
  star: lucide(Star),
  minus: lucide(Minus),
  target: lucide(Target),
  // DS-12@PoC (owner, 2026-11-19, goal glyphs): the glyphs of the goal templates and the goal list (BUD-05), Lucide's own.
  plane: lucide(Plane),
  bag: lucide(ShoppingBag),
  laptop: lucide(Laptop),
  shield: lucide(Shield),
  money: lucide(Coins),
  planning: lucide(CalendarRange),
  recurring: lucide(Repeat),
  afford: lucide(Scale),
  collapse: lucide(PanelLeftClose),
  // CMP-33@PoC «Дії»: list parameters are sliders, never «…» (CMP-59 «Призначення»).
  options: lucide(SlidersHorizontal),
  columns: lucide(Columns3),
  "sign-out": lucide(LogOut),
  // DS-12@PoC business rule: the generic «інше» for a product without an icon of its own.
  other: lucide(Shapes),
};

/** Every icon name, in the design board's order. */
export const ICON_NAMES = Object.keys(GLYPHS) as IconName[];

/** DS-12 item 4: icon groups. */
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
  ],
  /** UX-09@PoC / DS-12 item 4: PoC L1 sections and L2 pages without an icon in the sections group. */
  navigation: ["money", "planning", "recurring", "afford"],
  status: ["check", "warning", "close", "info"],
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
  status: ICON_GROUPS.status,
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

/** DS-12 item 5: parent → child pairs. */
export const ICON_PARENT_CHILD: readonly (readonly [IconName, IconName])[] = [
  ["debts", "mortgage"],
  ["investments", "investment-public"],
  ["investments", "investment-private"],
  // Insurance kinds: object + shield badge; only the car is also an icon of its own (asset type `vehicle`).
  ["vehicle", "insurance-vehicle"],
];

export const isIconName = (v: unknown): v is IconName =>
  typeof v === "string" && Object.prototype.hasOwnProperty.call(GLYPHS, v);

/**
 * A Lucide node drawn as the set draws its glyphs (DS-12: outline, 1.25 px absolute line, solid dots), for the icons
 * that are data rather than interface names: the category icons of BUD-01@PoC FR 10 (`CategoryDisc`).
 */
export function NodeSvg({ node, px }: { node: IconNode; px: number }) {
  const sw = Math.round(((ICON_STROKE * 24) / px) * 1000) / 1000;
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
      {draw(node, sw)}
    </svg>
  );
}

/** DS-12 item 3: tones. */
export type IconTone = "default" | "muted" | "brand" | "on-brand";

/** DS-12@PoC item 2: «+» and «✓» inside buttons draw a 1.5 px line. */
const BUTTON_STROKE: ReadonlySet<IconName> = new Set<IconName>(["plus", "check"]);

/** DS-12 item 9: only pointing icons mirror in right-to-left languages. */
const DIRECTIONAL: ReadonlySet<IconName> = new Set<IconName>(["chevron-left", "chevron-right"]);

/**
 * The bare SVG. `stroke` is the line weight in screen pixels at any `px` (absolute, DS-12 item 2);
 * pass `absoluteStroke={false}` to treat it as grid units instead (a large, thin picture such as
 * the photo placeholder).
 */
export function IconSvg({
  name,
  px,
  stroke = ICON_STROKE,
  absoluteStroke = true,
}: {
  name: IconName;
  px: number;
  stroke?: number;
  absoluteStroke?: boolean;
}) {
  const id = `ws-m-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const sw = absoluteStroke ? Math.round(((stroke * 24) / px) * 1000) / 1000 : stroke;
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
      {GLYPHS[name]({ id, sw })}
    </svg>
  );
}

/**
 * `<Icon name size tone label inButton>`. Sizes 16 (text, chips), 20 (buttons), 24 (navigation, rows —
 * default), 32 and 40 (empty states). Decorative (hidden from screen readers) unless `label` is
 * given — then it is one image with that name (DS-12 item 6). `inButton`: the icon sits inside a button, so
 * «+» and «✓» draw 2 px (DS-12@PoC item 2).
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
        stroke={inButton && BUTTON_STROKE.has(name) ? ICON_STROKE_BUTTON : ICON_STROKE}
      />
    </span>
  );
}
