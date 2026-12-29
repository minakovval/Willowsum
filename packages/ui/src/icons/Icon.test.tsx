import { render } from "@testing-library/react";
import {
  assetTypeIcon,
  Icon,
  ICON_FALLBACK,
  ICON_GROUPS,
  ICON_NAMES,
  ICON_PARENT_CHILD,
  IconSvg,
  type IconName,
} from "./Icon.tsx";
import { ICON_SVG } from "./registry.generated.ts";

/** An icon's main (v2) drawing: `:scope > .ws-glyph-main` of its `<svg>` when the design v1 drawing differs, else the `<svg>`. */
const mainOf = (container: Element): Element => {
  const svg = container.querySelector("svg")!;
  return svg.querySelector(":scope > .ws-glyph-main") ?? svg;
};

describe("icon set (DS-12)", () => {
  it.each(ICON_NAMES)("%s: 24 px grid, round stroke 1.6 at 24 px, outline, currentColor", (name) => {
    const { container } = render(<IconSvg name={name} px={24} />);
    const svg = container.querySelector("svg")!;
    expect(svg.getAttribute("viewBox")).toBe("0 0 24 24");
    expect(svg.getAttribute("stroke-width")).toBe("1.6");
    expect(svg.getAttribute("stroke-linecap")).toBe("round");
    expect(svg.getAttribute("stroke-linejoin")).toBe("round");
    expect(svg.getAttribute("fill")).toBe("none");
    expect(svg.getAttribute("stroke")).toBe("currentColor");
    // Outline only: nothing drawn with a fill except the luminance masks of child icons.
    for (const el of svg.querySelectorAll("[fill]")) {
      if (el === svg) continue;
      expect(el.closest("mask"), `${name} has a filled shape`).not.toBeNull();
    }
  });

  it("draws the stroke by size in grid units (2 / 1.8 / 1.6 / 1.6 / 1.6 at 16 / 20 / 24 / 32 / 40 px)", () => {
    for (const [px, sw] of [
      [16, "2"],
      [20, "1.8"],
      [24, "1.6"],
      [32, "1.6"],
      [40, "1.6"],
    ] as const) {
      const svg = render(<IconSvg name="home" px={px} />).container.querySelector("svg")!;
      expect(svg.getAttribute("stroke-width"), `${px}`).toBe(sw);
    }
    const thin = render(<IconSvg name="property" px={96} stroke={1.1} absoluteStroke={false} />);
    expect(thin.container.querySelector("svg")!.getAttribute("stroke-width")).toBe("1.1");
  });

  it.each(ICON_NAMES)("%s draws something", (name) => {
    const svg = render(<IconSvg name={name} px={24} />).container.querySelector("svg")!;
    expect(
      svg.querySelectorAll("path, circle, rect, line, polyline, polygon, ellipse").length,
    ).toBeGreaterThan(0);
  });

  it.each([
    ["insurance-health", null],
    ["insurance-life", null],
    ["insurance-home", "home"],
    ["insurance-vehicle", "vehicle"],
    ["insurance-travel", null],
  ] as const)(
    "%s = the insured object + a shield badge (one rule for every insurance kind)",
    (name, object: IconName | null) => {
      // The main (v2) drawing: the frozen design v1 layer, if any, is not this set's (`design-v1.tsx`).
      const svg = mainOf(render(<IconSvg name={name} px={24} />).container);
      expect(svg.querySelector("mask"), "the object is cut back around the badge").not.toBeNull();
      const html = svg.innerHTML;
      if (object) for (const [, attrs] of ICON_SVG[object]) if (attrs.d) expect(html).toContain(attrs.d);
      const badge = mainOf(
        render(
          <IconSvg name={name === "insurance-health" ? "insurance-travel" : "insurance-health"} px={24} />,
        ).container,
      )
        .querySelector(":scope > path:last-of-type")!
        .getAttribute("d");
      expect(html).toContain(badge!);
      expect(html, "no full-size shield any more").not.toContain(ICON_SVG.insurance[0]![1].d);
    },
  );

  it("DS-12@ds AC 9, FR 4: 102 icons in five groups (22, 12, 9, 53, 6), each once, and «інше» the one icon outside them", () => {
    const { sections, assetTypes, moneyAndCover, actions, navigation, status } = ICON_GROUPS;
    expect([sections, assetTypes, moneyAndCover, actions].map((g) => g.length)).toEqual([22, 12, 9, 53]);
    expect(actions.slice(-5)).toEqual(["person", "globe", "key", "receipt", "wallet"]);
    expect(actions[actions.indexOf("chart-waterfall") + 1]).toBe("deviation");
    // The board's «навігація і стан»: four pages without a section glyph and the two status glyphs.
    expect([...navigation, ...status]).toEqual([
      "money",
      "planning",
      "recurring",
      "afford",
      "warning",
      "info",
    ]);
    const grouped = Object.values(ICON_GROUPS).flat();
    expect(new Set(grouped).size).toBe(102);
    expect(ICON_NAMES.filter((n) => !(grouped as string[]).includes(n))).toEqual([ICON_FALLBACK]);
    expect(ICON_NAMES).toHaveLength(103);
  });

  it("DS-12@ds EC 1 and business rule: an asset type shows its own glyph, a type without one the generic «інше»", () => {
    for (const type of ICON_GROUPS.assetTypes) expect(assetTypeIcon(type), type).toBe(type);
    for (const type of ["yacht-share", "", "toString", "__proto__"])
      expect(assetTypeIcon(type), type).toBe("other");
    const other = render(<IconSvg name={assetTypeIcon("yacht-share")} px={24} />).container.innerHTML;
    for (const [, attrs] of ICON_SVG.other) if (attrs.d) expect(other).toContain(attrs.d);
  });

  it("child icons contain the parent glyph (DS-12 item 5)", () => {
    for (const [parent, child] of ICON_PARENT_CHILD) {
      const p = render(<IconSvg name={parent} px={24} />)
        .container.querySelector("path")!
        .getAttribute("d");
      const c = render(<IconSvg name={child} px={24} />).container.innerHTML;
      expect(c, `${child} ⊃ ${parent}`).toContain(p!);
    }
  });

  it("is decorative next to a word and a named image when it carries meaning", () => {
    const decorative = render(<Icon name="home" />).container.firstElementChild!;
    expect(decorative.getAttribute("aria-hidden")).toBe("true");
    const named = render(<Icon name="search" label="Пошук" />).getByRole("img");
    expect(named.getAttribute("aria-label")).toBe("Пошук");
  });

  it("mirrors only directional icons", () => {
    expect(render(<Icon name="chevron-left" />).container.firstElementChild!.className).toContain(
      "ws-dir-flip",
    );
    expect(render(<Icon name="property" />).container.firstElementChild!.className).not.toContain(
      "ws-dir-flip",
    );
  });
});
