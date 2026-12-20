import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { render } from "@testing-library/react";
import { colors } from "../tokens/index.ts";
import {
  CATEGORY_ICON_NAMES,
  CATEGORY_ICON_ROLES,
  CATEGORY_ICONS_V2,
  CategoryDisc,
} from "./CategoryIcon.tsx";
import { ICON_NAMES, IconSvg, type IconName } from "./Icon.tsx";
import { CATEGORY_SVG_V2 } from "./registry-category.generated.ts";
import { CATEGORY_SVG_V1 } from "./registry-category-v1.generated.ts";
import { ICON_SVG } from "./registry.generated.ts";
import { buildCategoryModule, parseSvg, type GlyphNode } from "./registry.ts";

const here = dirname(fileURLToPath(import.meta.url));

/**
 * Release ds, row C2b part 1 moved the category glyphs (BUD-01@poc FR 10) from the `lucide` package into
 * `svg-category-v1/` with no visual change. Part 2 (owner, 2026-12-20: «Малюю я, ви дивитесь у галереї») gives design
 * v2 its own glyphs; design v1 stays as it was («v1 без змін»). Pinned: SHA-256 (first 16 hex) of each disc's `<svg>`
 * at 24 and 32 px without the v2 layer (`.ws-glyph-main`), so the root and the v1 layer, taken on main before part 2,
 * in the order of the icon choice. (Part 1 pinned the whole `<svg>`; part 2 changes only its v2 layer.)
 */
const V1_BEFORE: Readonly<Record<string, string>> = {
  "key-round": "d23336eaa32db209",
  zap: "1ea579b23a599ad7",
  hammer: "6fd8f4d1bc5df56f",
  sofa: "98fe86806bd1cea4",
  "spray-can": "5ed4f19c68e73462",
  sprout: "0934e6af56eb6b92",
  shield: "9c02bf50e80c59f2",
  "shopping-cart": "2bd4ecc2dc582931",
  coffee: "0def0e229fd2f0cf",
  bike: "e135439e776d5ece",
  bus: "36ee79fd29dd4496",
  fuel: "30e2df880d1f9b20",
  wrench: "b8ca1fa1db5b6325",
  "car-front": "eb935d054b4dcd55",
  milestone: "31dca1155d05b676",
  smartphone: "5eeb0a9c3d759866",
  wifi: "7738c2f379a40b0d",
  repeat: "797bc54e21a122bb",
  stethoscope: "d486efd6e108d86f",
  pill: "5e54f3f91c5cb50e",
  "shield-plus": "ccfec1a6ff49939f",
  dumbbell: "b100739857c5949a",
  scissors: "a3eff87383cc0a42",
  "graduation-cap": "bd171201ef3be4a7",
  baby: "0041df8b2d28e68e",
  shirt: "347892fec5f29cc5",
  "paw-print": "097c4865b4879357",
  gift: "e031587109038969",
  "hand-heart": "beea93530f476d24",
  ticket: "ed41f2a634c58fe0",
  plane: "cac3585784d88304",
  palette: "8ddfa803455bde30",
  receipt: "440240e62f52f2ee",
  landmark: "40d4ede0edaaeaec",
  percent: "066413d4d1ed432a",
  "heart-handshake": "00f83ed76eb9b921",
  gavel: "541621d532a88a3c",
  "circle-ellipsis": "80dbc979e5eb5d52",
  wallet: "3a7bedbc41ff3c30",
  award: "736a9523a0ee0673",
  store: "e46d6af530a80503",
  laptop: "92f47620bffe0e97",
  building: "054a916b8ff3f8c1",
  "trending-up": "ac120a625dc62a77",
  "badge-percent": "1e9cd21c268bb4b6",
  "package-open": "70ea2a262ab13a92",
  "hand-coins": "44368eca85f98e7e",
  tag: "052b60ab60d49563",
  "circle-plus": "8025e4d7fbaac052",
  "arrow-left-right": "3d942f1dc2aeb58b",
  scale: "88e71c97179532ef",
  shapes: "30fe71108706e96c",
};

/** The `<svg>` of a disc at `size`. */
const discSvg = (icon: string, size: 24 | 32) => {
  const { container, unmount } = render(
    <CategoryDisc color={colors["chart-cat-1"].light} icon={icon} iconTone="white" size={size} />,
  );
  const svg = container.querySelector("svg")!.cloneNode(true) as Element;
  unmount();
  return svg;
};

/** The disc's `<svg>` without the v2 layer, at 24 and 32 px: what design v1 shows. */
const v1Markup = (icon: string) =>
  ([24, 32] as const)
    .map((size) => {
      const svg = discSvg(icon, size);
      svg.querySelector(":scope > .ws-glyph-main")!.remove();
      return svg.outerHTML;
    })
    .join("");

/** The v2 layer of an `<svg>`, mask ids replaced by their order (each render has its own ids). */
const v2Layer = (svg: Element) => {
  const html = svg.querySelector(":scope > .ws-glyph-main")!.innerHTML;
  const ids = [...new Set(html.match(/ws-m-[A-Za-z0-9_-]+/g) ?? [])];
  return ids.reduce((h, id, i) => h.split(id).join(`m${i}`), html);
};

const folder = (name: string) =>
  readdirSync(resolve(here, name))
    .filter((f) => f.endsWith(".svg"))
    .map((f) => ({ role: f.slice(0, -4), text: readFileSync(join(resolve(here, name), f), "utf8") }));

/** Numbers of an attribute value or path data. */
const numbers = (v: string) => (v.match(/-?\d*\.?\d+/g) ?? []).map(Number);

/** The end points of every segment of path data (absolute), for the 1 unit margin. */
function endPoints(d: string): [number, number][] {
  const out: [number, number][] = [];
  let [x, y, sx, sy] = [0, 0, 0, 0];
  const ARGS: Record<string, number> = { m: 2, l: 2, h: 1, v: 1, c: 6, s: 4, q: 4, t: 2, a: 7, z: 0 };
  for (const [, cmd, args] of d.matchAll(/([MLHVCSQTAZmlhvcsqtaz])([^MLHVCSQTAZmlhvcsqtaz]*)/g)) {
    const lower = cmd!.toLowerCase();
    const rel = cmd !== cmd!.toUpperCase();
    const n = numbers(args!.replace(/(\.\d+)(?=\.)/g, "$1 "));
    if (lower === "z") {
      [x, y] = [sx, sy];
      continue;
    }
    for (let i = 0; i < n.length; i += ARGS[lower]!) {
      const a = n.slice(i, i + ARGS[lower]!);
      if (lower === "h") x = rel ? x + a[0]! : a[0]!;
      else if (lower === "v") y = rel ? y + a[0]! : a[0]!;
      else {
        const [ex, ey] = a.slice(-2) as [number, number];
        [x, y] = rel ? [x + ex, y + ey] : [ex, ey];
      }
      if (lower === "m" && i === 0) [sx, sy] = [x, y];
      out.push([x, y]);
    }
  }
  return out;
}

/** Every non-test source file of the package (src and scripts). */
function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    if (e.isDirectory()) return sources(p);
    return /\.(ts|tsx|mjs|js)$/.test(e.name) && !/\.test\.tsx?$/.test(e.name) ? [p] : [];
  });
}

describe("release ds C2b: category glyphs from their own files, design v2 drawn by the set rules, no lucide package", () => {
  it("BUD-01@poc FR 10: design v1 draws every category glyph exactly as before part 2, in the same order of the icon choice", () => {
    expect(CATEGORY_ICON_NAMES).toEqual(Object.keys(V1_BEFORE));
    for (const name of CATEGORY_ICON_NAMES) {
      expect(createHash("sha256").update(v1Markup(name)).digest("hex").slice(0, 16), name).toBe(
        V1_BEFORE[name],
      );
    }
  });

  it("BUD-01@poc FR 10: the v1 category folder holds one file per category name and nothing else", () => {
    const files = readdirSync(resolve(here, "svg-category-v1")).map((f) => f.replace(/\.svg$/, ""));
    expect(files.sort()).toEqual([...CATEGORY_ICON_NAMES].sort());
  });

  it("registry-category-v1.generated.ts is what svg-category-v1/ generates (run `pnpm --filter @willowsum/ui build`)", () => {
    const files = folder("svg-category-v1");
    expect(readFileSync(resolve(here, "registry-category-v1.generated.ts"), "utf8")).toBe(
      buildCategoryModule(files),
    );
    expect(Object.keys(CATEGORY_SVG_V1).sort()).toEqual([...CATEGORY_ICON_NAMES].sort());
  });

  it("registry-category.generated.ts is what svg-category/ generates (run `pnpm --filter @willowsum/ui build`)", () => {
    const files = folder("svg-category");
    expect(readFileSync(resolve(here, "registry-category.generated.ts"), "utf8")).toBe(
      buildCategoryModule(files, "v2"),
    );
    expect(Object.keys(CATEGORY_SVG_V2).sort()).toEqual(files.map((f) => f.role).sort());
  });

  it("DS-12@ds FR 1: in design v2 every category name has one glyph — its own file in svg-category/ or a registry role of the same meaning, never both", () => {
    const own = folder("svg-category").map((f) => f.role);
    const roles = Object.keys(CATEGORY_ICON_ROLES);
    expect(own.filter((n) => roles.includes(n))).toEqual([]);
    expect([...own, ...roles].sort()).toEqual([...CATEGORY_ICON_NAMES].sort());
    for (const [name, role] of Object.entries(CATEGORY_ICON_ROLES)) {
      expect(ICON_NAMES, name).toContain(role);
      expect(CATEGORY_ICONS_V2[name as keyof typeof CATEGORY_ICON_ROLES], name).toBe(role);
    }
  });

  it("DS-12@ds FR 1: every own v2 category glyph follows the set rules — outline shapes, rectangle corners 2, whole or half grid units, 1 unit margin, and it is not the v1 (Lucide) drawing", () => {
    const files = folder("svg-category");
    expect(files.length).toBe(CATEGORY_ICON_NAMES.length - Object.keys(CATEGORY_ICON_ROLES).length);
    const inside = (n: number, what: string) => {
      expect(n, what).toBeGreaterThanOrEqual(1);
      expect(n, what).toBeLessThanOrEqual(23);
    };
    for (const { role, text } of files) {
      const node = parseSvg(role, text); // canonical file: outline shapes only, round caps and joins on the root
      expect(node, role).not.toEqual(CATEGORY_SVG_V1[role as keyof typeof CATEGORY_SVG_V1]);
      for (const [tag, attrs] of node) {
        if (tag === "rect") expect(attrs.rx, `${role} rect`).toBe("2");
        for (const [k, v] of Object.entries(attrs))
          for (const n of numbers(v.replace(/(\.\d+)(?=\.)/g, "$1 ")))
            expect(n * 2, `${role} ${tag} ${k}: ${n} is not a whole or half unit`).toBe(Math.round(n * 2));
        const num = (k: string) => Number(attrs[k]);
        if (tag === "path")
          for (const [x, y] of endPoints(attrs.d!)) [x, y].forEach((n) => inside(n, `${role} path`));
        if (tag === "circle")
          [num("cx") - num("r"), num("cx") + num("r"), num("cy") - num("r"), num("cy") + num("r")].forEach(
            (n) => inside(n, `${role} circle`),
          );
        if (tag === "rect")
          [num("x"), num("x") + num("width"), num("y"), num("y") + num("height")].forEach((n) =>
            inside(n, `${role} rect`),
          );
      }
    }
  });

  it("DS-12@ds FR 1 «Гліфи Lucide … не використовуються»: no own v2 category glyph is a Lucide glyph redrawn — same elements with every number within half a unit, a line written as a path", () => {
    const shape = ([tag, attrs]: readonly [string, Readonly<Record<string, string>>]) => {
      const [t, v] =
        tag === "line"
          ? ["path", `d=M${attrs.x1} ${attrs.y1} ${attrs.x2} ${attrs.y2}`]
          : [
              tag,
              Object.entries(attrs)
                .map(([k, x]) => `${k}=${x}`)
                .join(" "),
            ];
      return { kind: `${t} ${v.replace(/-?\d*\.?\d+/g, "#")}`, n: numbers(v) };
    };
    const near = (a: GlyphNode, b: GlyphNode) => {
      if (a.length !== b.length) return false;
      const rest = b.map(shape);
      return a.map(shape).every((e) => {
        const i = rest.findIndex(
          (r) => r.kind === e.kind && r.n.every((x, k) => Math.abs(x - e.n[k]!) <= 0.5),
        );
        return i >= 0 && rest.splice(i, 1).length === 1;
      });
    };
    const lucide = [...folder("svg-category-v1"), ...folder("svg-v1")].map((f) => ({
      name: f.role,
      node: parseSvg(f.role, f.text),
    }));
    for (const { role, text } of folder("svg-category")) {
      const node = parseSvg(role, text);
      expect(
        lucide.filter((l) => near(node, l.node)).map((l) => l.name),
        role,
      ).toEqual([]);
    }
  });

  it("DS-12@ds FR 1 «Одна іконка — одне значення»: no two category glyphs of design v2 draw the same, and no own one copies a registry role", () => {
    const own = Object.values(CATEGORY_SVG_V2 as Readonly<Record<string, GlyphNode>>).map((n) =>
      JSON.stringify(n),
    );
    expect(new Set(own).size).toBe(own.length);
    const registry = new Set(
      Object.values(ICON_SVG as Readonly<Record<string, GlyphNode>>).map((n) => JSON.stringify(n)),
    );
    for (const n of own) expect(registry.has(n)).toBe(false);
    expect(new Set(Object.values(CATEGORY_ICON_ROLES)).size).toBe(Object.keys(CATEGORY_ICON_ROLES).length);
  });

  it("BUD-01@poc FR 10, DS-12@ds FR 1: the disc's v2 layer draws the v2 glyph — the own file's shapes, or the role exactly as the icon set draws it (composed ones with their badge)", () => {
    for (const name of CATEGORY_ICON_NAMES) {
      const v2 = CATEGORY_ICONS_V2[name];
      for (const size of [24, 32] as const) {
        const layer = v2Layer(discSvg(name, size));
        if (typeof v2 === "string") {
          const { container, unmount } = render(<IconSvg name={v2 as IconName} px={size === 32 ? 20 : 16} />);
          const icon = container.querySelector("svg")!;
          expect(layer, `${name} ${size}`).toBe(v2Layer(icon));
          unmount();
        } else {
          const tags = [...layer.matchAll(/<([a-z]+)[ >]/g)].map((m) => m[1]);
          expect(tags, `${name} ${size}`).toEqual(v2.map(([tag]) => tag));
        }
      }
    }
    // An unknown name is drawn as `shapes`, in v2 the fallback «інше».
    expect(v2Layer(discSvg("no-such-icon", 24))).toBe(v2Layer(discSvg("shapes", 24)));
  });

  it("DS-12@ds AC 9, FR 1: no module of the package imports lucide, and lucide is not a dependency", () => {
    const pkg = JSON.parse(readFileSync(resolve(here, "../../package.json"), "utf8")) as Record<
      string,
      unknown
    >;
    for (const field of ["dependencies", "devDependencies", "peerDependencies"]) {
      expect(Object.keys((pkg[field] as Record<string, string> | undefined) ?? {}), field).not.toContain(
        "lucide",
      );
    }
    const files = [...sources(resolve(here, "..")), ...sources(resolve(here, "../../scripts"))];
    expect(files.length).toBeGreaterThan(50);
    for (const f of files) {
      expect(readFileSync(f, "utf8"), f).not.toMatch(/from "lucide"|import\("lucide"\)/);
    }
  });
});
