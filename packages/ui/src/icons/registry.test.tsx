// Release ds, row B4 (docs/plans/release-ds.md): the icon registry by role. Each role with a file in svg/ is drawn
// from the generated module; the module is regenerated from the folder and must match it; the glyphs still come from
// Lucide, so every registry role draws exactly what Icon.tsx drew from Lucide before (no visual change).
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { render } from "@testing-library/react";
import * as lucide from "lucide";
import type { IconNode } from "lucide";
import { describe, expect, it } from "vitest";
import { ICON_NAMES, ICON_PARENT_CHILD, IconSvg, NodeSvg, type IconName } from "./Icon.tsx";
import { ICON_SVG, SVG_ROLES, type SvgRole } from "./registry.generated.ts";
import { buildRegistryModule, isBadge, parseSvg, SVG_OPEN, svgFromNode, type GlyphNode } from "./registry.ts";

/** vitest runs from `packages/ui` (jsdom: `import.meta.url` is not a file URL there). */
const here = resolve(process.cwd(), "src/icons");
const dir = `${here}/svg/`;
const files = readdirSync(dir)
  .filter((f) => f.endsWith(".svg"))
  .map((f) => ({ role: f.slice(0, -4), text: readFileSync(`${dir}${f}`, "utf8") }));

/** The Lucide glyph each registry role was seeded from: the glyph Icon.tsx imported for it before row B4. */
const SEEDED_FROM: Readonly<Record<string, keyof typeof lucide>> = {
  home: "House",
  accounts: "Landmark",
  transactions: "ArrowLeftRight",
  budget: "Wallet",
  goals: "Flag",
  assets: "Gem",
  investments: "TrendingUp",
  debts: "CirclePercent",
  locations: "MapPin",
  documents: "FileText",
  vault: "Vault",
  insurance: "ShieldCheck",
  reports: "FileChartColumn",
  notifications: "Bell",
  assistant: "Sparkles",
  household: "Users",
  settings: "Settings",
  plans: "Layers",
  wishlist: "Heart",
  integrations: "Plug",
  search: "Search",
  more: "Ellipsis",
  property: "Building2",
  art: "Palette",
  wine: "Wine",
  collectable: "Amphora",
  watch: "Watch",
  vehicle: "Car",
  boat: "Sailboat",
  company: "Briefcase",
  cash: "Banknote",
  crypto: "Bitcoin",
  pension: "Umbrella",
  // Part 2: actions, navigation, statuses, card, chart views, goal glyphs and «інше».
  map: "Map",
  plus: "Plus",
  close: "X",
  check: "Check",
  calendar: "Calendar",
  "chevron-left": "ChevronLeft",
  "chevron-right": "ChevronRight",
  "chevron-up": "ChevronUp",
  "chevron-down": "ChevronDown",
  "chevrons-up-down": "ChevronsUpDown",
  eye: "Eye",
  "eye-off": "EyeOff",
  edit: "Pencil",
  tag: "Tag",
  note: "StickyNote",
  trash: "Trash2",
  upload: "Upload",
  download: "Download",
  camera: "Camera",
  image: "Image",
  filter: "ListFilter",
  sort: "ArrowUpDown",
  share: "Share",
  info: "Info",
  warning: "TriangleAlert",
  external: "ExternalLink",
  lock: "Lock",
  expand: "Maximize",
  play: "Play",
  grid: "LayoutGrid",
  pie: "ChartPie",
  bars: "ChartColumn",
  "chart-view": "ChartNoAxesColumn",
  "chart-stacked": "ChartBarStacked",
  "chart-waterfall": "ChartBarDecreasing",
  table: "Table",
  trend: "ChartLine",
  card: "CreditCard",
  list: "List",
  star: "Star",
  minus: "Minus",
  target: "Target",
  plane: "Plane",
  bag: "ShoppingBag",
  laptop: "Laptop",
  shield: "Shield",
  money: "Coins",
  planning: "CalendarRange",
  recurring: "Repeat",
  afford: "Scale",
  collapse: "PanelLeftClose",
  options: "SlidersHorizontal",
  columns: "Columns3",
  "sign-out": "LogOut",
  other: "Shapes",
};

/**
 * Part 3: the composed glyphs (DS-12 item 5) — the Lucide parent glyph each file holds before its badge — and the
 * custom `metals`. Each is pinned by the SHA-256 of what Icon.tsx drew before the move (`IconSvg` markup at 16, 20, 24,
 * 32 and 40 px joined by «\n», the mask id replaced by «ID»; taken on main at dff1169).
 */
const COMPOSED_FROM: Readonly<Record<string, keyof typeof lucide>> = {
  mortgage: "CirclePercent",
  "insurance-health": "HeartPulse",
  "insurance-life": "UserRound",
  "insurance-home": "House",
  "insurance-vehicle": "Car",
  "insurance-travel": "Plane",
  "investment-public": "TrendingUp",
  "investment-private": "TrendingUp",
};
const RENDERED_BEFORE: Readonly<Record<string, string>> = {
  metals: "4166bf1f85f90a5715b33769480f71ae96d6ac139fc430cf2d81a4ad03d8363f",
  mortgage: "7687ffc794fbf3baa85f8d92c8fed29fe706024aa5380ed01b0cc81028170210",
  "insurance-health": "e31f283653fa59c7775ec030b46bc3a89798f92d6ce7365a84f952b801648e5f",
  "insurance-life": "db511a2083558cfcfb74adfaf956872cd5102d5457b227c4dbf10c4f2b4d7848",
  "insurance-home": "cb904c2dca662ade5480974eb817519f49607c7ce1131c9c7e3d055fb54b7cba",
  "insurance-vehicle": "9a2019ad6e8d48aa4b74e93d2695d02cb87a0ce46eca949f9b2b65439e1f4d68",
  "insurance-travel": "45e1d00cd00b697edce219d73756ec028e61a1d39c4fac67086ca2c3ec64ed3c",
  "investment-public": "23c3b7863a0825e1618b693306eecb0842122be5cd4e1936bc971806727ae38e",
  "investment-private": "936fe4138374fe1c6bf4d377caf91bc1b7ce3f1daf37336a492aca336f9c742b",
};

/** `fill` is the one attribute left out of the files (outline only; Icon.tsx drew Lucide's dots solid anyway). */
const outline = (node: IconNode) =>
  node.map(([tag, attrs]) => [tag, Object.fromEntries(Object.entries(attrs).filter(([k]) => k !== "fill"))]);
const parentOf = (node: GlyphNode) => node.filter((el) => !isBadge(el));

const markup = (el: React.ReactElement) => render(el).container.innerHTML;

describe("icon registry by role (release ds, row B4)", () => {
  it("release ds B4 criterion «згенерований модуль»: registry.generated.ts is what the svg folder generates (run `pnpm --filter @willowsum/ui build`)", () => {
    expect(readFileSync(resolve(here, "registry.generated.ts"), "utf8")).toBe(buildRegistryModule(files));
    expect([...SVG_ROLES]).toEqual(files.map((f) => f.role).sort());
  });

  it("release ds B4 criterion «роль → SVG-файл»: every SVG file names an icon role and is drawn from the registry", () => {
    expect(files.length).toBeGreaterThan(0);
    for (const role of SVG_ROLES) {
      expect(ICON_NAMES).toContain(role);
      const node = ICON_SVG[role];
      if (node.some(isBadge)) continue; // composed: drawn by DS-12 item 5, checked below
      const viaIcon = markup(<IconSvg name={role as IconName} px={24} />);
      const viaNode = markup(<NodeSvg node={node as unknown as IconNode} px={24} />);
      expect(viaIcon, role).toBe(viaNode);
    }
  });

  it("release ds B4 criterion «поточні гліфи поки з lucide»: each registry role draws the Lucide glyph it drew before, at every size", () => {
    expect([...Object.keys(SEEDED_FROM), ...Object.keys(RENDERED_BEFORE)].sort()).toEqual([...SVG_ROLES]);
    for (const role of Object.keys(SEEDED_FROM) as SvgRole[]) {
      const reference = lucide[SEEDED_FROM[role]!] as unknown as IconNode;
      expect(ICON_SVG[role], role).toEqual(outline(reference));
      for (const px of [16, 20, 24, 32, 40]) {
        expect(markup(<IconSvg name={role as IconName} px={px} />), `${role} ${px}`).toBe(
          markup(<NodeSvg node={reference} px={px} />),
        );
      }
    }
  });

  it("release ds B4 criterion «поточні гліфи поки з lucide»: the composed glyphs and metals draw what they drew before, at every size", () => {
    for (const [role, hash] of Object.entries(RENDERED_BEFORE)) {
      const sizes = [16, 20, 24, 32, 40].map((px) =>
        markup(<IconSvg name={role as IconName} px={px} />).replace(/ws-m-[A-Za-z0-9_-]+/g, "ID"),
      );
      expect(createHash("sha256").update(sizes.join("\n")).digest("hex"), role).toBe(hash);
    }
    for (const [role, parent] of Object.entries(COMPOSED_FROM)) {
      const node = ICON_SVG[role as SvgRole];
      expect(parentOf(node), role).toEqual(outline(lucide[parent] as unknown as IconNode));
      expect(node.filter(isBadge).length, role).toBeGreaterThan(0);
    }
    expect(ICON_SVG.metals.some(isBadge)).toBe(false);
  });

  it("DS-12 item 5: a child's file holds its parent role's glyph, and its badge is not rendered as an attribute", () => {
    for (const [parent, child] of ICON_PARENT_CHILD) {
      expect(parentOf(ICON_SVG[child as SvgRole]), `${child} ⊃ ${parent}`).toEqual(
        ICON_SVG[parent as SvgRole],
      );
      expect(markup(<IconSvg name={child} px={24} />)).not.toContain("data-part");
    }
  });

  it("CMP-33@PoC FR 1: every SVG file is a 24 grid outline in currentColor with round caps and joins, outline shapes only", () => {
    for (const { role, text } of files) {
      expect(text.startsWith(`${SVG_OPEN}\n`), role).toBe(true);
      expect(SVG_OPEN).toContain('viewBox="0 0 24 24"');
      expect(SVG_OPEN).toContain('fill="none"');
      expect(SVG_OPEN).toContain('stroke="currentColor"');
      expect(SVG_OPEN).toContain('stroke-linecap="round"');
      expect(SVG_OPEN).toContain('stroke-linejoin="round"');
      for (const [, attrs] of parseSvg(role, text)) expect(Object.keys(attrs), role).not.toContain("fill");
    }
  });

  it("release ds B4 criterion «згенерований модуль»: a file out of canonical form, a non-outline element or a bad role name stops the generator", () => {
    const home = files.find((f) => f.role === "home")!;
    expect(() => parseSvg("home", home.text.replace("\n  <", "\n<"))).toThrow(/canonical/);
    expect(() => parseSvg("x", `${SVG_OPEN}\n  <text x="1" />\n</svg>\n`)).toThrow(/outline/);
    expect(() => parseSvg("x", `${SVG_OPEN}\n</svg>\n`)).toThrow(/nothing/);
    expect(() => buildRegistryModule([{ role: "Bad_Name", text: home.text }])).toThrow(/role name/);
    expect(() => svgFromNode([["image", { href: "x" }]])).toThrow(/outline/);
    expect(svgFromNode(parseSvg("home", home.text))).toBe(home.text);
  });
  it("release ds B4 criterion «згенерований модуль»: an attribute outside the geometry of its outline shape stops the generator", () => {
    for (const attr of [
      'onclick="alert(1)"',
      'style="fill:red"',
      'mask="url(https://example.invalid/m.svg#m)"',
      'filter="url(https://example.invalid/f.svg#f)"',
      'stroke="red"',
      'href="javascript:alert(1)"',
      'children="x"',
      'dangerously-set-inner-h-t-m-l="x"',
    ]) {
      expect(() => parseSvg("x", `${SVG_OPEN}\n  <path d="M0 0" ${attr} />\n</svg>\n`), attr).toThrow(
        /attribute/,
      );
    }
    expect(() => svgFromNode([["path", { d: "M0 0", transform: "x" }]])).toThrow(/attribute/);
    // `data-part` takes one value only, `badge`.
    expect(() => parseSvg("x", `${SVG_OPEN}\n  <path d="M0 0" data-part="parent" />\n</svg>\n`)).toThrow(
      /attribute/,
    );
    expect(parseSvg("x", `${SVG_OPEN}\n  <circle cx="12" cy="12" r="2" />\n</svg>\n`)).toEqual([
      ["circle", { cx: "12", cy: "12", r: "2" }],
    ]);
  });
  it('release ds B4 criterion «згенерований модуль»: a badge (`data-part="badge"`) follows a parent glyph and round-trips', () => {
    const parent = ["path", { d: "M2 2h8" }] as const;
    const badge = ["path", { d: "M18 22v-3", "data-part": "badge" }] as const;
    expect(parseSvg("x", svgFromNode([parent, badge]))).toEqual([parent, badge]);
    expect(() => svgFromNode([badge])).toThrow(/without a parent/);
    expect(() => svgFromNode([parent, badge, parent])).toThrow(/come last/);
  });
  it("release ds B4 criterion «згенерований модуль»: a glyph with a `line` (digit attribute names x1..y2) round-trips through its file", () => {
    const card = lucide.CreditCard as unknown as Parameters<typeof svgFromNode>[0];
    expect(parseSvg("card", svgFromNode(card))).toEqual(card);
  });
});
