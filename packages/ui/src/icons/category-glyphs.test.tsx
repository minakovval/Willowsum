import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { render } from "@testing-library/react";
import { CATEGORY_ICON_NAMES, CategoryDisc } from "./CategoryIcon.tsx";

const here = dirname(fileURLToPath(import.meta.url));

/**
 * Release ds, row C2b part 1: the category glyphs (BUD-01@poc FR 10) move from the `lucide` package into their own SVG
 * files (`svg-category-v1/`) with no visual change. Pinned: SHA-256 (first 16 hex) of the disc markup at 24 and 32 px
 * for every name, taken on main before the move, in the order of the icon choice.
 */
const BEFORE: Readonly<Record<string, string>> = {
  "key-round": "29cd07ad0e09e16e",
  zap: "bd983ad10feaef64",
  hammer: "54d02bee39305547",
  sofa: "efa3588d1986bb20",
  "spray-can": "f738b8dbb3a19dde",
  sprout: "579407c5468cc327",
  shield: "00360e73c6541b91",
  "shopping-cart": "c2a5ada4b64f95bb",
  coffee: "ebffe31ba625bf4a",
  bike: "81b277c8d2a197e2",
  bus: "da2236926a6f7a10",
  fuel: "52f9c05a58b98307",
  wrench: "57088756b4153e5b",
  "car-front": "b3152527cfc0d1fd",
  milestone: "9b852dda0ba4d283",
  smartphone: "eac882062c0859a6",
  wifi: "e250d9d69c8fe1c9",
  repeat: "636977a187d17c72",
  stethoscope: "f151d7fdbae88cbd",
  pill: "1794af9dd0fc4590",
  "shield-plus": "4e30d3fee82907fb",
  dumbbell: "878595a6daccd93d",
  scissors: "aed2a46da011dd12",
  "graduation-cap": "a70172bf65c74028",
  baby: "a54414298f9a80a7",
  shirt: "219d09900efb40fe",
  "paw-print": "9db8e7dd2ba21e72",
  gift: "16a4120e78cc4bc4",
  "hand-heart": "a1e667b9abc90160",
  ticket: "d7ca0d13dc14cf8f",
  plane: "8c7524bde6e06aa1",
  palette: "249557a773c05e8b",
  receipt: "be342eb67e19183e",
  landmark: "c304110c1d73c02e",
  percent: "3258907d706a8be7",
  "heart-handshake": "0ebb64c67fda12bb",
  gavel: "930c37f733e9ab0a",
  "circle-ellipsis": "513dc2e7f22934f4",
  wallet: "ff61d3d7197cbf93",
  award: "1570bb17b026f9a3",
  store: "2dc08046404c5bfc",
  laptop: "86e3ec1fccffb81e",
  building: "f8643511e93e0c72",
  "trending-up": "fbfb2c951e18624b",
  "badge-percent": "e8946770597e50d7",
  "package-open": "1076e91ed488a240",
  "hand-coins": "6636c7315bf821e3",
  tag: "71fa8731cb40559f",
  "circle-plus": "a3b19a5a11ba33c5",
  "arrow-left-right": "079280b44da18f52",
  scale: "73900f5ec08eae9d",
  shapes: "e51ad80e4bd234cd",
};

const markup = (icon: string) =>
  ([24, 32] as const)
    .map((size) => {
      const { container, unmount } = render(
        <CategoryDisc color="#5872D2" icon={icon} iconTone="white" size={size} />,
      );
      const html = container.innerHTML;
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
