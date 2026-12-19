// Release ds, row B4 (docs/plans/release-ds.md): the icon registry by role. Each role with a file in svg/ is drawn
// from the generated module; the module is regenerated from the folder and must match it; the glyphs still come from
// Lucide, so every registry role draws exactly what Icon.tsx drew from Lucide before (no visual change).
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { render } from "@testing-library/react";
import * as lucide from "lucide";
import type { IconNode } from "lucide";
import { describe, expect, it } from "vitest";
import { ICON_NAMES, IconSvg, NodeSvg, type IconName } from "./Icon.tsx";
import { ICON_SVG, SVG_ROLES } from "./registry.generated.ts";
import { buildRegistryModule, parseSvg, SVG_OPEN, svgFromNode } from "./registry.ts";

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
      const viaIcon = markup(<IconSvg name={role as IconName} px={24} />);
      const viaNode = markup(<NodeSvg node={node as unknown as IconNode} px={24} />);
      expect(viaIcon, role).toBe(viaNode);
    }
  });

  it("release ds B4 criterion «поточні гліфи поки з lucide»: each registry role draws the Lucide glyph it drew before, at every size", () => {
    expect(Object.keys(SEEDED_FROM).sort()).toEqual([...SVG_ROLES]);
    for (const role of SVG_ROLES) {
      const reference = lucide[SEEDED_FROM[role]!] as unknown as IconNode;
      // `fill` is the one attribute left out of the files: the set is outline only, and Icon.tsx dropped it from the
      // Lucide node too (its dots are drawn solid by `draw`), so the markup below stays the same.
      const outline = reference.map(([tag, attrs]) => [
        tag,
        Object.fromEntries(Object.entries(attrs).filter(([k]) => k !== "fill")),
      ]);
      expect(ICON_SVG[role], role).toEqual(outline);
      for (const px of [16, 20, 24, 32, 40]) {
        expect(markup(<IconSvg name={role as IconName} px={px} />), `${role} ${px}`).toBe(
          markup(<NodeSvg node={reference} px={px} />),
        );
      }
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
    expect(parseSvg("x", `${SVG_OPEN}\n  <circle cx="12" cy="12" r="2" />\n</svg>\n`)).toEqual([
      ["circle", { cx: "12", cy: "12", r: "2" }],
    ]);
  });
  it("release ds B4 criterion «згенерований модуль»: a glyph with a `line` (digit attribute names x1..y2) round-trips through its file", () => {
    const card = lucide.CreditCard as unknown as Parameters<typeof svgFromNode>[0];
    expect(parseSvg("card", svgFromNode(card))).toEqual(card);
  });
});
