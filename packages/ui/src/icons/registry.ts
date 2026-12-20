/**
 * The icon registry by role (release ds, row B4; CMP-33 «Одна іконка — одне значення»): one SVG file per role in
 * `src/icons/svg/<role>.svg` is the source of a glyph; `scripts/generate-icon-registry.ts` turns the folder into
 * `registry.generated.ts`, which `Icon.tsx` draws. A new icon set replaces the SVG files and regenerates the module,
 * `Icon.tsx` and its tests stay. Pure functions only (no file access), so the script and the tests share them.
 */

/** One element of a glyph: tag and attributes, in file order (the shape of a Lucide `IconNode`). */
export type GlyphElement = readonly [tag: string, attrs: Readonly<Record<string, string>>];
export type GlyphNode = readonly GlyphElement[];

/** A role is a file name: lower-case words joined by «-». */
export const ROLE_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/**
 * The elements a glyph may hold — outline shapes only (CMP-33 FR 1), no text, images, scripts or styles — and the
 * geometry attributes each may carry (every attribute the pinned Lucide set uses; `fill` is dropped): no styles,
 * handlers, links or `url()` references reach the rendered SVG. One more attribute, on any shape: `PART`.
 */
const SHAPES: Readonly<Record<string, readonly string[]>> = {
  path: ["d"],
  circle: ["cx", "cy", "r"],
  ellipse: ["cx", "cy", "rx", "ry"],
  line: ["x1", "y1", "x2", "y2"],
  polyline: ["points"],
  polygon: ["points"],
  rect: ["x", "y", "width", "height", "rx", "ry"],
};
const TAGS = new Set(Object.keys(SHAPES));

/**
 * The badge of a composed glyph (DS-12 item 5): `data-part="badge"` marks the elements drawn in the bottom-right 8 px
 * box; the unmarked elements before them are the parent glyph, which `Icon.tsx` draws at 75 % and cuts back around the
 * badge. The only value is `badge`, and the badge comes after at least one parent element. `Icon.tsx` does not render
 * the attribute.
 */
export const PART = "data-part";
export const BADGE = "badge";

/** True when the element is part of the badge of a composed glyph. */
export const isBadge = ([, attrs]: GlyphElement) => attrs[PART] === BADGE;

/** The root element of every file: the 24 grid, outline, `currentColor`, round caps (Lucide's defaults). */
export const SVG_OPEN =
  '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" ' +
  'stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">';

const escapeAttr = (v: string) => v.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
const unescapeAttr = (v: string) =>
  v
    .replace(/&lt;/g, "<")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&");

/** The canonical text of a glyph's SVG file: the root line, one self-closing element per line, the closing tag. */
export function svgFromNode(node: GlyphNode): string {
  const lines = node.map(([tag, attrs]) => {
    if (!TAGS.has(tag)) throw new Error(`icon registry: element <${tag}> is not an outline shape`);
    const a = Object.entries(attrs)
      .filter(([k]) => k !== "fill" && k !== "key")
      .map(([k, v]) => {
        if (k === PART && v === BADGE) return [k, v] as const;
        if (!SHAPES[tag]!.includes(k))
          throw new Error(`icon registry: <${tag}> attribute «${k}» is not outline geometry`);
        return [k, v] as const;
      })
      .map(([k, v]) => ` ${k}="${escapeAttr(String(v))}"`)
      .join("");
    return `  <${tag}${a} />`;
  });
  const first = node.findIndex(isBadge);
  if (first === 0) throw new Error("icon registry: a badge without a parent glyph");
  if (first > 0 && !node.slice(first).every(isBadge)) {
    throw new Error("icon registry: the badge elements (data-part) come last");
  }
  return [SVG_OPEN, ...lines, "</svg>", ""].join("\n");
}

const ELEMENT_RE = /<([a-z]+)((?:\s+[a-z][a-z0-9-]*="[^"]*")*)\s*\/>/g;
const ATTR_RE = /([a-z][a-z0-9-]*)="([^"]*)"/g;

/** A glyph from the text of its SVG file. The file must be in canonical form (`svgFromNode`), else it throws. */
export function parseSvg(role: string, text: string): GlyphNode {
  const node: GlyphElement[] = [];
  for (const m of text.matchAll(ELEMENT_RE)) {
    const tag = m[1]!;
    if (!TAGS.has(tag)) throw new Error(`icon registry: ${role}.svg has <${tag}>, not an outline shape`);
    const attrs: Record<string, string> = {};
    for (const [, k, v] of (m[2] ?? "").matchAll(ATTR_RE)) attrs[k!] = unescapeAttr(v!);
    node.push([tag, attrs]);
  }
  if (node.length === 0) throw new Error(`icon registry: ${role}.svg draws nothing`);
  if (svgFromNode(node) !== text) {
    throw new Error(`icon registry: ${role}.svg is not in canonical form (rewrite it with svgFromNode)`);
  }
  return node;
}

/** A dot of the boards: a zero-length segment («M12 8h.01»). */
const BOARD_DOT = /^M[\d.]+[ ,][\d.]+h\.01$/;

/**
 * The glyph of `role` as the board DS11 «Основи» draws it in its icon set (release ds, row C2a; DS-12@ds FR 1): the
 * cell `<svg …>…</svg></span>role</div>` of the board file (the DS11 «Основи» snapshot of a canvas-proposals date). Outline
 * geometry only: the board's own `stroke-width` is dropped (the size sets it, CMP-33@ds FR 1), and the dots of a path
 * («M12 8h.01») move to a path of their own after it, so `Icon.tsx` draws them as solid dots (DS-12@ds FR 2). A cell
 * that is missing or holds anything but outline shapes (a composed glyph's mask) throws.
 */
export function nodeFromBoard(html: string, role: string): GlyphNode {
  const end = html.indexOf(`</svg></span>${role}</div>`);
  const start = html.lastIndexOf("<svg", end);
  if (end < 0 || start < 0) throw new Error(`icon board: no cell «${role}»`);
  const inner = html.slice(html.indexOf(">", start) + 1, end);
  const node: GlyphElement[] = [];
  let rest = inner;
  for (const m of inner.matchAll(/<([a-z]+)((?:\s+[a-z][a-z0-9-]*="[^"]*")*)\s*\/>/g)) {
    rest = rest.replace(m[0], "");
    const tag = m[1]!;
    if (!TAGS.has(tag)) throw new Error(`icon board: «${role}» has <${tag}>`);
    const attrs: Record<string, string> = {};
    for (const [, k, v] of (m[2] ?? "").matchAll(ATTR_RE)) if (k !== "stroke-width") attrs[k!] = v!;
    if (tag !== "path") {
      node.push([tag, attrs]);
      continue;
    }
    const parts = attrs.d!.split(/(?=M)/);
    const line = parts.filter((p) => !BOARD_DOT.test(p)).join("");
    const dots = parts.filter((p) => BOARD_DOT.test(p)).join("");
    if (line) node.push(["path", { ...attrs, d: line }]);
    if (dots) node.push(["path", { ...attrs, d: dots }]);
  }
  if (rest.trim() || node.length === 0) throw new Error(`icon board: «${role}» is not outline shapes only`);
  svgFromNode(node);
  return node;
}

export const GENERATED_HEADER =
  "// Generated by packages/ui/scripts/generate-icon-registry.ts from src/icons/svg/*.svg. Do not edit:\n" +
  "// change the SVG files and run `pnpm --filter @willowsum/ui build` (release ds, row B4).\n";

/**
 * The text of a generated registry module for the files of an svg folder (any order in, sorted by role out):
 * `registry.generated.ts` from `svg/` (`set` "main", the set every design but v1 draws), or `registry-v1.generated.ts`
 * from `svg-v1/` (`set` "v1", design v1 frozen as it was, `GENERATED_HEADER_V1`).
 */
export function buildRegistryModule(
  files: readonly { role: string; text: string }[],
  set: "main" | "v1" = "main",
): string {
  const sorted = [...files].sort((a, b) => (a.role < b.role ? -1 : a.role > b.role ? 1 : 0));
  const seen = new Set<string>();
  const nodes = sorted.map(({ role, text }) => {
    if (!ROLE_RE.test(role)) throw new Error(`icon registry: «${role}» is not a role name`);
    if (seen.has(role)) throw new Error(`icon registry: role «${role}» twice`);
    seen.add(role);
    return [role, parseSvg(role, text)] as const;
  });
  if (set === "v1") return v1Module(nodes);
  return [
    GENERATED_HEADER,
    'import type { GlyphNode } from "./registry.ts";',
    "",
    "/** Every role with an SVG file, sorted. */",
    `export const SVG_ROLES = ${JSON.stringify(sorted.map((f) => f.role))} as const;`,
    "",
    "export type SvgRole = (typeof SVG_ROLES)[number];",
    "",
    "/** Role → the elements of its SVG file. */",
    "export const ICON_SVG: Readonly<Record<SvgRole, GlyphNode>> = {",
    ...nodes.map(([role, node]) => `  ${JSON.stringify(role)}: ${JSON.stringify(node)},`),
    "};",
    "",
  ].join("\n");
}

/**
 * Design v1 frozen (release ds, row C2a prep; decision log 2026-12-20-ds-c1-tokens: «v1 без змін» until the version
 * switch at the end of the release). `svg-v1/` holds the glyphs exactly as design v1 drew them on main before row C2a;
 * the generator writes them to `registry-v1.generated.ts`, and `IconSvg` draws them with the v1 line (`design-v1.tsx`) inside
 * a `[data-design="v1"]` ancestor. New icon sets change only `svg/`; a role without a v1 file falls back to `svg/`.
 */
export const GENERATED_HEADER_V1 =
  "// Generated by packages/ui/scripts/generate-icon-registry.ts from src/icons/svg-v1/*.svg. Do not edit:\n" +
  "// design v1 stays as it was until the version switch (release ds, row C2a prep).\n";

/**
 * The category glyphs (BUD-01@PoC FR 10; release ds, row C2b part 1): one SVG file per icon name the categories API
 * stores (`apps/api/src/modules/categories/domain/catalogue.ts`, and `shapes` for a new custom category) in
 * `svg-category-v1/`, exactly as the pinned Lucide set drew them before the package was removed. The generator writes
 * them to `registry-category-v1.generated.ts`; `CategoryDisc` draws them in design v1 (frozen, «v1 без змін»).
 */
export const GENERATED_HEADER_CATEGORY_V1 =
  "// Generated by packages/ui/scripts/generate-icon-registry.ts from src/icons/svg-category-v1/*.svg. Do not edit:\n" +
  "// the category glyphs as design v1 draws them (release ds, row C2b part 1).\n";

/**
 * The category glyphs of design v2 (release ds, row C2b part 2; owner, 2026-12-20: «Малюю я, ви дивитесь у галереї»):
 * drawn by the set rules of DS-12@ds FR 1 in `svg-category/`, one file per icon name the API stores, except the names
 * drawn by a registry role of the same meaning (`CATEGORY_ICON_ROLES` in `CategoryIcon.tsx`). The generator writes
 * them to `registry-category.generated.ts`; `CategoryDisc` draws them under `[data-design="v2"]`.
 */
export const GENERATED_HEADER_CATEGORY =
  "// Generated by packages/ui/scripts/generate-icon-registry.ts from src/icons/svg-category/*.svg. Do not edit:\n" +
  "// the category glyphs of design v2, drawn by the DS-12 set rules (release ds, row C2b part 2).\n";

/**
 * The text of a generated category module (sorted by name out): `registry-category-v1.generated.ts` from
 * `svg-category-v1/` (`set` "v1"), or `registry-category.generated.ts` from `svg-category/` (`set` "v2").
 */
export function buildCategoryModule(
  files: readonly { role: string; text: string }[],
  set: "v1" | "v2" = "v1",
): string {
  const sorted = [...files].sort((a, b) => (a.role < b.role ? -1 : a.role > b.role ? 1 : 0));
  sorted.forEach(({ role }, i) => {
    if (!ROLE_RE.test(role)) throw new Error(`icon registry: «${role}» is not a role name`);
    if (i > 0 && sorted[i - 1]!.role === role) throw new Error(`icon registry: category «${role}» twice`);
  });
  const [header, names, type, table] =
    set === "v1"
      ? [GENERATED_HEADER_CATEGORY_V1, "CATEGORY_SVG_NAMES", "CategorySvgName", "CATEGORY_SVG_V1"]
      : [GENERATED_HEADER_CATEGORY, "CATEGORY_SVG_V2_NAMES", "CategorySvgV2Name", "CATEGORY_SVG_V2"];
  return [
    header,
    'import type { GlyphNode } from "./registry.ts";',
    "",
    "/** Every category icon name with an SVG file, sorted. */",
    `export const ${names} = ${JSON.stringify(sorted.map((f) => f.role))} as const;`,
    "",
    `export type ${type} = (typeof ${names})[number];`,
    "",
    "/** Name → the elements of its SVG file. */",
    "// prettier-ignore",
    `export const ${table}: Readonly<Record<${type}, GlyphNode>> = {`,
    ...sorted.map(({ role, text }) => `  ${key(role)}: ${JSON.stringify(parseSvg(role, text))},`),
    "};",
    "",
  ].join("\n");
}

/** A role as an object key: bare when it is an identifier, so no role reads as a string literal (lint: plan names). */
const key = (role: string) => (/^[a-z][a-z0-9]*$/.test(role) ? role : JSON.stringify(role));

function v1Module(rows: readonly (readonly [role: string, node: GlyphNode])[]): string {
  return [
    GENERATED_HEADER_V1,
    'import type { SvgRole } from "./registry.generated.ts";',
    'import type { GlyphNode } from "./registry.ts";',
    "",
    "/** Role → the elements of its design v1 SVG file; only roles of the current set (`SvgRole`). */",
    "// prettier-ignore",
    "export const ICON_SVG_V1: Readonly<Partial<Record<SvgRole, GlyphNode>>> = {",
    ...rows.map(([role, node]) => `  ${key(role)}: ${JSON.stringify(node)},`),
    "};",
    "",
  ].join("\n");
}
