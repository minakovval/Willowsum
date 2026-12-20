// Release ds, row B4 (docs/plans/release-ds.md): the icon registry by role. Each role with a file in svg/ is drawn
// from the generated module; the module is regenerated from the folder and must match it. Row C2a part 1: the
// sections, asset types, card and plane are the board DS11 «Основи» cells and the composed glyphs are built on them;
// the other roles still draw the Lucide glyph B4 seeded (C2a part 2).
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { render } from "@testing-library/react";
import * as lucide from "lucide";
import type { IconNode } from "lucide";
import { describe, expect, it } from "vitest";
import { ICON_NAMES, ICON_PARENT_CHILD, IconSvg, NodeSvg, type IconName } from "./Icon.tsx";
import { ICON_SVG, SVG_ROLES, type SvgRole } from "./registry.generated.ts";
import {
  buildRegistryModule,
  isBadge,
  nodeFromBoard,
  parseSvg,
  SVG_OPEN,
  svgFromNode,
  type GlyphNode,
} from "./registry.ts";

/** vitest runs from `packages/ui` (jsdom: `import.meta.url` is not a file URL there). */
const here = resolve(process.cwd(), "src/icons");
const dir = `${here}/svg/`;
const files = readdirSync(dir)
  .filter((f) => f.endsWith(".svg"))
  .map((f) => ({ role: f.slice(0, -4), text: readFileSync(`${dir}${f}`, "utf8") }));

/**
 * Row C2a part 1: the roles whose file is the board cell as is (`nodeFromBoard`). That each file equals its cell of the
 * approved DS11 snapshot is checked by `tools/req-check/test/ds-c2a-board-icons.test.mjs`: a heavy job reads nothing
 * under the design folder (`tools/pr-rules/test/ci-paths.test.mjs`).
 */
const FROM_BOARD = [
  ...["home", "accounts", "transactions", "budget", "goals", "assets", "investments", "debts", "locations"],
  ...["documents", "vault", "reports", "notifications", "assistant", "household", "settings", "plans"],
  ...["wishlist", "integrations", "search", "more", "property", "art", "wine", "collectable", "watch"],
  ...["vehicle", "boat", "company", "cash", "crypto", "pension", "metals", "card", "plane"],
] as const;

/** The board's shield badge of the insurance kinds (DS11 cells `insurance-*`; Q-102). */
const BOARD_SHIELD = "M18 13.2 14.4 14.5v2.6c0 2.3 1.6 3.7 3.6 4.2 2-.5 3.6-1.9 3.6-4.2v-2.6Z";

/**
 * Row C2a part 1: the composed glyphs (DS-12@ds FR 5) and the board role each parent glyph is, `null` for a parent that
 * is no role of its own (health: the board's medical kit; life: the board's heart; travel: the board's suitcase — owner,
 * 2026-12-20, «Як на дошці»), and plain «insurance».
 */
const COMPOSED: Readonly<Record<string, SvgRole | null>> = {
  mortgage: "debts",
  "investment-public": "investments",
  "investment-private": "investments",
  "insurance-health": null,
  "insurance-life": null,
  "insurance-home": "home",
  "insurance-vehicle": "vehicle",
  "insurance-travel": null,
};

/** The Lucide glyph each role not yet on the board glyph was seeded from in row B4 (C2a part 2 replaces them). */
const SEEDED_FROM: Readonly<Record<string, keyof typeof lucide>> = {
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
  list: "List",
  star: "Star",
  minus: "Minus",
  target: "Target",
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

/** `fill` is the one attribute left out of the files (outline only; Icon.tsx drew Lucide's dots solid anyway). */
const outline = (node: IconNode) =>
  node.map(([tag, attrs]) => [tag, Object.fromEntries(Object.entries(attrs).filter(([k]) => k !== "fill"))]);
const parentOf = (node: GlyphNode) => node.filter((el) => !isBadge(el));

const markup = (el: React.ReactElement) => render(el).container.innerHTML;
/**
 * The `<svg>` element itself (its attributes) and its main (v2) drawing: an icon whose design v1 drawing differs has
 * two layers, and the v1 layer is frozen (`design-v1.tsx`, `registry-v1.generated.ts`), so only `:scope > .ws-glyph-main`
 * is this set's drawing; an icon with one drawing has no layer.
 */
const mainMarkup = (el: React.ReactElement) => {
  const svg = render(el).container.querySelector("svg")!;
  return `${(svg.cloneNode(false) as Element).outerHTML}${(svg.querySelector(":scope > .ws-glyph-main") ?? svg).innerHTML}`;
};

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
      const viaIcon = mainMarkup(<IconSvg name={role as IconName} px={24} />);
      const viaNode = mainMarkup(<NodeSvg node={node as unknown as IconNode} px={24} />);
      expect(viaIcon, role).toBe(viaNode);
    }
  });

  it("release ds B4 criterion «поточні гліфи поки з lucide»: each role not yet on the board draws the Lucide glyph it drew before, at every size", () => {
    expect(
      [...Object.keys(SEEDED_FROM), ...FROM_BOARD, ...Object.keys(COMPOSED), "insurance"].sort(),
    ).toEqual([...SVG_ROLES]);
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

  it("DS-12@ds FR 1: the sections, asset types, card and plane are the board DS11 «Основи» glyphs under the board's names, none of them a Lucide glyph", () => {
    for (const role of FROM_BOARD) {
      expect(SVG_ROLES, role).toContain(role);
      expect(
        Object.values(lucide).some((g) => JSON.stringify(g) === JSON.stringify(ICON_SVG[role])),
        role,
      ).toBe(false);
    }
  });

  it("DS-12@ds FR 5, CMP-33@ds FR 4: each composed glyph is its board parent and a badge; every insurance kind has the board's shield badge", () => {
    for (const [role, parent] of Object.entries(COMPOSED)) {
      const node = ICON_SVG[role as SvgRole];
      if (parent) expect(parentOf(node), `${role} ⊃ ${parent}`).toEqual(ICON_SVG[parent]);
      expect(node.filter(isBadge).length, role).toBeGreaterThan(0);
      if (role.startsWith("insurance-"))
        expect(node.filter(isBadge), role).toEqual([["path", { d: BOARD_SHIELD, "data-part": "badge" }]]);
    }
    // The insured objects as the board DS11 draws them (owner, 2026-12-20, «Як на дошці»): health = a medical kit
    // (case, handle, cross), life = a heart, travel = a suitcase (case, handle, two straps); the full-size glyph at 75 %.
    expect(parentOf(ICON_SVG["insurance-health"])).toEqual([
      ["rect", { x: "2", y: "7", width: "20", height: "15", rx: "2.5" }],
      ["path", { d: "M8.5 7V5h7v2" }],
      ["path", { d: "M12 10.5v8M8 14.5h8" }],
    ]);
    expect(parentOf(ICON_SVG["insurance-life"])).toEqual([
      ["path", { d: "M12 22S3 16.5 3 10.5a5 5 0 0 1 9-2 5 5 0 0 1 9 2c0 6-9 11.5-9 11.5Z" }],
    ]);
    expect(parentOf(ICON_SVG["insurance-travel"])).toEqual([
      ["rect", { x: "2", y: "8", width: "20", height: "14", rx: "2.5" }],
      ["path", { d: "M8 8V5h8v3M8 8v14M16 8v14" }],
    ]);
    // Plain «insurance»: the board shield with a «✓» (CMP-33@ds FR 4), so it is not the `shield` glyph.
    expect(ICON_SVG.insurance).toHaveLength(2);
    expect(ICON_SVG.insurance[0]).not.toEqual(ICON_SVG.shield[0]);
    expect(ICON_SVG.insurance[1]).toEqual(["path", { d: "m8.5 12 2.5 2.5 4.5-5" }]);
  });

  it("DS-12@ds FR 1, FR 2: the board reader keeps outline geometry only and moves a path's dots to a path of their own", () => {
    const cell = (inner: string) => `<svg width="20" aria-hidden="true">${inner}</svg></span>x</div>`;
    expect(nodeFromBoard(cell('<path d="M12 11v5M12 8h.01"/>'), "x")).toEqual([
      ["path", { d: "M12 11v5" }],
      ["path", { d: "M12 8h.01" }],
    ]);
    expect(nodeFromBoard(cell('<path d="M5 12h.01M12 12h.01" stroke-width="2.6"/>'), "x")).toEqual([
      ["path", { d: "M5 12h.01M12 12h.01" }],
    ]);
    // A relative move after a dot stays with it: only whole absolute dot subpaths move.
    expect(nodeFromBoard(cell('<path d="m9 17 5-5M10 13h.01m4 4h.01"/>'), "x")).toEqual([
      ["path", { d: "m9 17 5-5M10 13h.01m4 4h.01" }],
    ]);
    expect(() => nodeFromBoard(cell('<defs><mask id="m"><rect width="24"/></mask></defs>'), "x")).toThrow(
      /outline/,
    );
    expect(() => nodeFromBoard(cell('<text x="1"/>'), "x")).toThrow(/<text>/);
    expect(() => nodeFromBoard(cell('<path d="M0 0" onclick="x"/>'), "x")).toThrow(/attribute/);
    expect(() => nodeFromBoard(cell(""), "y")).toThrow(/no cell/);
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
