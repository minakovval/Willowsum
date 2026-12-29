// Release ds, row C2a prep: design v1 icons stay as they were on main (decision log 2026-12-20-ds-c1-tokens, «v1 без
// змін»). svg-v1/ is the frozen v1 set with its own generated module; design-v1.tsx draws it with the 1.25 px line.
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { glyphV1, strokeV1, V1_STROKE } from "./design-v1.tsx";
import { Icon, ICON_NAMES, IconSvg, type IconName } from "./Icon.tsx";
import { ICON_SVG_V1 } from "./registry-v1.generated.ts";
import { buildRegistryModule } from "./registry.ts";

/** vitest runs from `packages/ui`. */
const here = resolve(process.cwd(), "src/icons");
const v1Files = readdirSync(`${here}/svg-v1/`)
  .filter((f) => f.endsWith(".svg"))
  .map((f) => ({ role: f.slice(0, -4), text: readFileSync(`${here}/svg-v1/${f}`, "utf8") }));

const SIZES = [12, 16, 20, 24, 32, 40] as const;
const html = (el: React.ReactElement) => render(el).container.innerHTML;

/** The v1 drawing alone, in the `<svg>` IconSvg draws (mask id → «ID»). */
const v1Svg = (name: string, px: number, stroke?: number) => {
  const sw = strokeV1(px, stroke);
  return html(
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
      {glyphV1(name, "ID", sw)}
    </svg>,
  );
};
const ids = (s: string) => s.replace(/ws-m-[A-Za-z0-9_-]+/g, "ID");

/**
 * SHA-256 of every v1 drawing (each v1 role at 12…40 px with the 1.25 px line, and «+» / «✓» with the 1.5 px button
 * line), taken when svg-v1/ was copied from main: what design v1 drew on main (bea8476).
 */
/** Roles added after that copy (DS-12@ds FR 1, the menu glyphs; DS-01@poc FR 27, «Відхилення»): v1 never drew them, so they are outside the hash. */
const AFTER_V1 = ["person", "globe", "key", "receipt", "wallet", "deviation"];
const V1_FROZEN = "9d3d0f5964fb65d1408755a01dc200155515a0539ef7c46a680eec242f82b319";

describe("design v1 icons frozen (release ds, row C2a prep)", () => {
  it("registry-v1.generated.ts is what svg-v1/ generates (run `pnpm --filter @willowsum/ui build`)", () => {
    expect(readFileSync(resolve(here, "registry-v1.generated.ts"), "utf8")).toBe(
      buildRegistryModule(v1Files, "v1"),
    );
    expect(Object.keys(ICON_SVG_V1).sort()).toEqual(v1Files.map((f) => f.role).sort());
  });

  it("every v1 file is an icon role, and every icon role has a v1 file", () => {
    expect(v1Files.map((f) => f.role).sort()).toEqual([...ICON_NAMES].sort());
  });

  it("v1 draws what design v1 drew on main: its glyphs, the 1.25 px line, 1.5 px «+» and «✓» in buttons", () => {
    expect(V1_STROKE).toBe(1.25);
    const all = [
      ...ICON_NAMES.filter((name) => !AFTER_V1.includes(name)).flatMap((name) =>
        SIZES.map((px) => v1Svg(name, px)),
      ),
      v1Svg("plus", 20, 1.5),
      v1Svg("check", 20, 1.5),
    ];
    expect(createHash("sha256").update(all.join("\n")).digest("hex")).toBe(V1_FROZEN);
  });

  it("an icon draws v1 alone when the current set draws the same, else holds the v1 drawing as its v1 layer", () => {
    for (const name of ICON_NAMES as IconName[]) {
      for (const px of SIZES) {
        const svg = render(<IconSvg name={name} px={px} />).container.querySelector("svg")!;
        const layer = svg.querySelector(":scope > .ws-glyph-v1");
        if (!layer) {
          expect(ids(svg.outerHTML), `${name} ${px}`).toBe(v1Svg(name, px));
          continue;
        }
        expect(layer.getAttribute("stroke-width"), `${name} ${px}`).toBe(String(strokeV1(px, undefined)));
        expect(ids(layer.innerHTML), `${name} ${px}`).toBe(
          ids(new DOMParser().parseFromString(v1Svg(name, px), "text/html").querySelector("svg")!.innerHTML),
        );
      }
    }
  });

  it("the button «+» keeps its 1.5 px line in v1", () => {
    const svg = render(<Icon name="plus" size={20} inButton />).container.querySelector("svg")!;
    const layer = svg.querySelector(":scope > .ws-glyph-v1");
    expect((layer ?? svg).getAttribute("stroke-width")).toBe(String(strokeV1(20, 1.5)));
  });
});
