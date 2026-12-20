import { render } from "@testing-library/react";
import { I18nProvider, type Locale } from "@willowsum/i18n";
import { CATEGORY_ICON_NAMES, CATEGORY_ICON_ROLES } from "@willowsum/ui";
import { CategoryGlyphsV2Demo } from "./CategoryGlyphsV2Demo.tsx";

/**
 * Release ds, row C2b part 2: the «Іконки категорій» section of /gallery/tokens in design v2, where the owner reviews
 * the category icons (owner decision 2026-12-20). Synthetic data only.
 */
describe("DS-12@ds, BUD-01@poc FR 10: gallery of the category icons, design v1 beside design v2", () => {
  const renderDemo = (locale: Locale) =>
    render(
      <I18nProvider initialLocale={locale}>
        <CategoryGlyphsV2Demo />
      </I18nProvider>,
    ).container;
  const rows = (root: Element) => [...root.querySelectorAll("[data-testid='category-glyphs'] > li")];

  it("every category icon in the order of the icon choice: one frozen v1 disc, the v2 disc at 32 and 24 px, all decorative", () => {
    const root = renderDemo("uk");
    expect(rows(root).map((li) => li.getAttribute("data-icon"))).toEqual([...CATEGORY_ICON_NAMES]);
    for (const li of rows(root)) {
      const name = li.getAttribute("data-icon");
      const v1 = [...li.querySelectorAll("[data-glyph-version='v1']")];
      const v2 = [...li.querySelectorAll("[data-glyph-version='v2']")];
      expect([...v1, ...v2].map((f) => f.closest("[data-design]"))).toEqual([null, null, null]);
      // The v1 disc draws only the frozen v1 glyph: the same drawing as the v1 layer of the disc that follows the design.
      const v1Svg = v1[0]!.querySelector("svg")!;
      expect(v1Svg.querySelector(".ws-glyph-main, .ws-glyph-v1")).toBeNull();
      const layer = v2[0]!.querySelector(".ws-glyph-v1");
      if (layer) expect(v1Svg.firstElementChild!.innerHTML).toBe(layer.innerHTML);
      const discs = [...v1, ...v2].map((f) => f.querySelector(".ws-category-disc")!);
      expect(discs.map((d) => d.getAttribute("data-icon"))).toEqual([name, name, name]);
      expect(discs.map((d) => d.getAttribute("data-size"))).toEqual(["32", "32", "24"]);
      for (const d of discs) expect(d.getAttribute("aria-hidden")).toBe("true");
    }
  });

  it("each icon carries its category's name in uk and en, and an icon drawn by a role of the set names that role", () => {
    const names = (locale: Locale) =>
      rows(renderDemo(locale)).map(
        (li) => li.querySelector("span:not([class]):not([data-glyph-version])")!.textContent,
      );
    const uk = names("uk");
    const en = names("en");
    expect(uk[0]).toBe("Оренда");
    expect(en[0]).toBe("Rent");
    expect(uk.at(-1)).toBe("Нова власна категорія");
    expect(en.at(-1)).toBe("New custom category");
    for (const list of [uk, en]) {
      expect(new Set(list).size).toBe(CATEGORY_ICON_NAMES.length);
      for (const n of list) expect(n).not.toMatch(/^gallery\./);
    }
    const codes = rows(renderDemo("uk")).map((li) => li.querySelector("code")!.textContent);
    const roles: Partial<Record<string, string>> = CATEGORY_ICON_ROLES;
    expect(codes).toEqual(CATEGORY_ICON_NAMES.map((n) => (roles[n] ? `${n} = ${roles[n]}` : n)));
    expect(codes).toContain("shapes = other");
  });
});
