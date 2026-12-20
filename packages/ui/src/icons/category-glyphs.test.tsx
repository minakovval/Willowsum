import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { render } from "@testing-library/react";
import { colors } from "../tokens/index.ts";
import { CATEGORY_ICON_NAMES, CategoryDisc } from "./CategoryIcon.tsx";

const here = dirname(fileURLToPath(import.meta.url));

/**
 * Release ds, row C2b part 1: the category glyphs (BUD-01@poc FR 10) move from the `lucide` package into their own SVG
 * files (`svg-category-v1/`) with no visual change. Pinned: SHA-256 (first 16 hex) of the glyph markup at 24 and 32 px
 * for every name, taken on main before the move, in the order of the icon choice.
 */
const BEFORE: Readonly<Record<string, string>> = {
  "key-round": "33e3ded9ceb7d1bf",
  zap: "48522ce34b7d90b5",
  hammer: "3cffeb8a448c344a",
  sofa: "b8c16ebb80942cef",
  "spray-can": "07cd2a0bf6b945fc",
  sprout: "8ee316ad9ed38467",
  shield: "7d05472218a5c969",
  "shopping-cart": "cde7548eca292dfe",
  coffee: "322dbfed23d5df96",
  bike: "f2cf26522590c395",
  bus: "d8366e50bd8c9c05",
  fuel: "70240d7adff4a5a8",
  wrench: "7c1313f8faca7b3d",
  "car-front": "08bb8573386f5dc8",
  milestone: "fd576894cd4bc55f",
  smartphone: "95cbb926d859fa5d",
  wifi: "eba304ae1b480f8e",
  repeat: "6945f082fa7641bc",
  stethoscope: "9d8c97567b46d00e",
  pill: "6a961914b6bc9ceb",
  "shield-plus": "1244c1fb97a507f9",
  dumbbell: "9e72647d8d55add1",
  scissors: "e214f4580d6067b2",
  "graduation-cap": "d5e2d57e35a4a6e6",
  baby: "cf081d81aae94e5f",
  shirt: "e015bcf0c4a41b7f",
  "paw-print": "4c68b169f84e2ea0",
  gift: "dd78460a7b956df5",
  "hand-heart": "f2d1430b7a5982bd",
  ticket: "2a2e4ce670e8e853",
  plane: "1e280c108c1b9aac",
  palette: "fb67f544b15e7252",
  receipt: "e269fa6021b9ab7b",
  landmark: "19f854a101c60b4a",
  percent: "2fcdc5424e0fd6eb",
  "heart-handshake": "24568946acc6c177",
  gavel: "a02b15655e8bcd7d",
  "circle-ellipsis": "cfab9faf796799d1",
  wallet: "466745b33f40ce18",
  award: "564b184d58706d97",
  store: "97119cf824976da3",
  laptop: "6f8cf3bf913f561f",
  building: "39e53cc9fe98dedf",
  "trending-up": "e70fce85192d8cf5",
  "badge-percent": "f628b83df98ed503",
  "package-open": "d9dfbeef7ea7a8de",
  "hand-coins": "1d8736a0275d24e2",
  tag: "fefe74da3fb16f76",
  "circle-plus": "de56331aa8c998f9",
  "arrow-left-right": "b6e48f579b1a54ce",
  scale: "0c530af6fae0fd25",
  shapes: "5c4b2325b98970cf",
};

/** The glyph markup of a disc (its `<svg>`) at 24 and 32 px; the disc colour is data and not part of the glyph. */
const markup = (icon: string) =>
  ([24, 32] as const)
    .map((size) => {
      const { container, unmount } = render(
        <CategoryDisc color={colors["chart-cat-1"].light} icon={icon} iconTone="white" size={size} />,
      );
      const html = container.querySelector("svg")!.outerHTML;
      unmount();
      return html;
    })
    .join("");

/** Every non-test source file of the package (src and scripts). */
function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    if (e.isDirectory()) return sources(p);
    return /\.(ts|tsx|mjs|js)$/.test(e.name) && !/\.test\.tsx?$/.test(e.name) ? [p] : [];
  });
}

describe("release ds C2b part 1: category glyphs from their own files, no lucide package", () => {
  it("BUD-01@poc FR 10: every category glyph is drawn from its own SVG file exactly as before, in the same order of the icon choice", () => {
    expect(CATEGORY_ICON_NAMES).toEqual(Object.keys(BEFORE));
    for (const name of CATEGORY_ICON_NAMES) {
      expect(createHash("sha256").update(markup(name)).digest("hex").slice(0, 16), name).toBe(BEFORE[name]);
    }
  });

  it("BUD-01@poc FR 10: the category folder holds one file per category name and nothing else", () => {
    const files = readdirSync(resolve(here, "svg-category-v1")).map((f) => f.replace(/\.svg$/, ""));
    expect(files.sort()).toEqual([...CATEGORY_ICON_NAMES].sort());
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
