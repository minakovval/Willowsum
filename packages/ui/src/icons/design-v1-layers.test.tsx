// Release ds, row C2a prep: when the current icon set (svg/, Icon.tsx line) moves on, design v1 still draws its own
// glyphs and line. The new set is simulated here: `home` redrawn in svg/, `search` and `plus` kept as v1 draws them, and a 1.6 px
// line (`ICON_STROKE` now, `iconStroke` after row C2a part 1); the nearest [data-design] ancestor picks the layer
// through components.css. The simulation does not read the real svg/ or line, so it holds before and after #2088.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { render } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { DEFAULT_DESIGN, DESIGNS } from "../tokens/design.ts";
import { strokeV1 } from "./design-v1.tsx";
import { Icon, NodeSvg } from "./Icon.tsx";
import { ICON_SVG_V1 } from "./registry-v1.generated.ts";
import type * as Registry from "./registry.generated.ts";
import type * as Layout from "../tokens/layout.ts";

const { NEW_HOME, NEW_LINE } = vi.hoisted(() => ({
  NEW_HOME: [["circle", { cx: "12", cy: "12", r: "9" }]] as const,
  NEW_LINE: 1.6,
}));

vi.mock("./registry.generated.ts", async (original) => {
  const m = await original<typeof Registry>();
  const { ICON_SVG_V1: v1 } = await import("./registry-v1.generated.ts");
  return { ...m, ICON_SVG: { ...m.ICON_SVG, home: NEW_HOME, search: v1.search, plus: v1.plus! } };
});
vi.mock("../tokens/layout.ts", async (original) => ({
  ...(await original<typeof Layout>()),
  ICON_STROKE: NEW_LINE,
  // Row C2a part 1 draws the line by size in grid units (`iconStroke`); the same simulated 1.6 px line.
  iconStroke: (px: number) => Math.round(((NEW_LINE * 24) / px) * 1000) / 1000,
}));

const grid = (line: number, px: number) => String(Math.round(((line * 24) / px) * 1000) / 1000);
const svgOf = (el: React.ReactElement) => render(el).container.querySelector("svg")!;
const tags = (g: Element) =>
  [...g.children].map((c) => `${c.tagName}:${c.getAttribute("d") ?? c.getAttribute("r")}`);

/** components.css, comments removed. */
const css = readFileSync(resolve(process.cwd(), "src/styles/components.css"), "utf8").replace(
  /\/\*[\s\S]*?\*\//g,
  "",
);
const block = (selector: string) => {
  const at = css.indexOf(`${selector} {`);
  return at < 0 ? null : css.slice(at, css.indexOf("}", at));
};

/**
 * The `display` CSS gives a layer (`.ws-glyph-v1` or `.ws-glyph-main`) in the browser: its `var(--p, fallback)` takes
 * the custom property of the nearest ancestor whose `[data-design="…"]` rule sets it (custom properties inherit), else
 * the fallback. jsdom does not resolve `var()`, so the cascade of these rules is applied here.
 */
function display(layer: Element): string {
  const cls = [...layer.classList].find((c) => c.startsWith("ws-glyph-"))!;
  const m = /display:\s*var\((--[\w-]+),\s*([\w-]+)\)/.exec(block(`.${cls}`) ?? "");
  if (!m) throw new Error(`components.css: no display rule for .${cls}`);
  for (let el: Element | null = layer.parentElement; el; el = el.parentElement) {
    const design = el.getAttribute("data-design");
    if (design === null) continue;
    const set = new RegExp(`${m[1]}:\\s*([\\w-]+)`).exec(block(`[data-design="${design}"]`) ?? "");
    if (set) return set[1]!;
  }
  return m[2]!;
}
const shown = (svg: Element) =>
  [...svg.querySelectorAll(":scope > .ws-glyph-v1, :scope > .ws-glyph-main")]
    .filter((g) => display(g) !== "none")
    .map((g) => g.getAttribute("class"));

describe("design v1 icons beside a new icon set (release ds, row C2a prep)", () => {
  it("under v1 the glyph comes from svg-v1/ with the 1.25 px line; under v2 from svg/ with the new line", () => {
    const svg = svgOf(<Icon name="home" />);
    const v1 = svg.querySelector(":scope > .ws-glyph-v1")!;
    const main = svg.querySelector(":scope > .ws-glyph-main")!;
    expect(v1.getAttribute("stroke-width")).toBe(grid(1.25, 24));
    expect(tags(v1)).toEqual(ICON_SVG_V1.home!.map(([t, a]) => `${t}:${a.d ?? a.r}`));
    expect(svg.getAttribute("stroke-width")).toBe(grid(NEW_LINE, 24));
    expect(main.hasAttribute("stroke-width")).toBe(false);
    expect(tags(main)).toEqual(["circle:9"]);
  });

  it("a glyph that is the same in both sets still keeps the v1 line under v1", () => {
    for (const size of [16, 20, 24, 32, 40] as const) {
      const svg = svgOf(<Icon name="search" size={size} />);
      const v1 = svg.querySelector(":scope > .ws-glyph-v1")!;
      expect(v1.getAttribute("stroke-width"), String(size)).toBe(strokeV1(size, undefined).toString());
      expect(tags(v1)).toEqual(tags(svg.querySelector(":scope > .ws-glyph-main")!));
    }
  });

  it("an icon both designs draw the same holds one drawing (the button «+», 1.5 px in both)", () => {
    const svg = svgOf(<Icon name="plus" size={20} inButton />);
    expect(svg.querySelector(".ws-glyph-v1, .ws-glyph-main")).toBeNull();
    expect(svg.getAttribute("stroke-width")).toBe(grid(1.5, 20));
  });

  it("a composed glyph's layers use their own mask ids", () => {
    const svg = svgOf(<Icon name="mortgage" />);
    const masks = [...svg.querySelectorAll("mask")].map((m) => m.id);
    expect(masks).toHaveLength(2);
    expect(new Set(masks).size).toBe(2);
    for (const g of svg.querySelectorAll("g[mask]"))
      expect(masks).toContain(/url\(#(.+)\)/.exec(g.getAttribute("mask")!)![1]);
  });

  it("category icons (NodeSvg) keep the v1 line under v1 too", () => {
    const svg = svgOf(
      <NodeSvg node={[["path", { d: "M4 12h16" }]]} nodeV1={[["path", { d: "M4 12h16" }]]} px={20} />,
    );
    expect(svg.querySelector(":scope > .ws-glyph-v1")!.getAttribute("stroke-width")).toBe(grid(1.25, 20));
    expect(svg.getAttribute("stroke-width")).toBe(grid(NEW_LINE, 20));
  });

  it("the nearest data-design ancestor picks the layer: a v1 frame in a v2 root draws v1, a v2 frame in v1 draws v2", () => {
    const { container } = render(
      <div data-design="v2">
        <Icon name="home" />
        <div data-design="v1" data-theme="light">
          <Icon name="home" />
        </div>
      </div>,
    );
    const [outer, inner] = [...container.querySelectorAll("svg")];
    expect(shown(outer!)).toEqual(["ws-glyph-main"]);
    expect(shown(inner!)).toEqual(["ws-glyph-v1"]);
    const flipped = render(
      <div data-design="v1">
        <div data-design="v2">
          <Icon name="home" />
        </div>
      </div>,
    ).container.querySelector("svg")!;
    expect(shown(flipped)).toEqual(["ws-glyph-main"]);
  });

  it("without a data-design ancestor the default design's layer shows, and every design has its rule", () => {
    const svg = render(<Icon name="home" />).container.querySelector("svg")!;
    expect(shown(svg)).toEqual([DEFAULT_DESIGN === "v1" ? "ws-glyph-v1" : "ws-glyph-main"]);
    for (const design of DESIGNS) {
      const svgIn = render(
        <div data-design={design}>
          <Icon name="home" />
        </div>,
      ).container.querySelector("svg")!;
      expect(shown(svgIn), design).toEqual([design === "v1" ? "ws-glyph-v1" : "ws-glyph-main"]);
    }
  });
});
