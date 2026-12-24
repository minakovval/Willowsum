import type { ReactNode } from "react";
import { cleanup, render, within } from "@testing-library/react";
import {
  COLOR_TOKEN_NAMES,
  contrastRatio,
  CONTRAST_PAIRS,
  DESIGN_ATTRIBUTE,
  DESIGNS,
  designTokens,
  formatRatio,
  HideAmountsProvider,
  ThemeProvider,
  type DesignName,
} from "@willowsum/ui";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { I18nProvider } from "@willowsum/i18n";
import { App } from "./App.tsx";
import { ColorsSection, ContrastSection, GalleryControls, TypeSection } from "./pages/GalleryTokensPage.tsx";

/**
 * Release ds, row B2, criterion «галерея і знімки для обох»: /gallery/ shows v1 and v2. The version is the root's
 * `data-design` (set before the first paint from `?design=`, ds-design-init.test.ts); every gallery frame carries
 * both `data-design` and `data-theme`, and nothing inside a frame carries `data-theme` (such an element would take
 * the root's version, decision log 2026-12-19 part 1). The real cascade: apps/web/e2e/ds-design-gallery.spec.ts.
 */
const renderGallery = (parts: ReactNode) =>
  render(
    <I18nProvider initialLocale="uk">
      <ThemeProvider>
        <HideAmountsProvider>{parts}</HideAmountsProvider>
      </ThemeProvider>
    </I18nProvider>,
  );

const frames = (root: ParentNode) => [...root.querySelectorAll<HTMLElement>(".gallery-theme-panel")];

describe("B2 criterion «галерея і знімки для обох»: /gallery/ for v1 and v2", () => {
  beforeEach(() => {
    localStorage.clear();
    document.documentElement.removeAttribute("data-theme");
    installMatchMedia({ width: 1280 });
  });
  afterEach(() => {
    cleanup();
    document.documentElement.removeAttribute(DESIGN_ATTRIBUTE);
  });

  it.each(DESIGNS)(
    "B2: with the root in %s every frame carries that version and a theme",
    (design: DesignName) => {
      document.documentElement.setAttribute(DESIGN_ATTRIBUTE, design);
      const { container } = renderGallery(
        <>
          <ColorsSection />
          <ContrastSection />
        </>,
      );
      const all = frames(container);
      expect(all).toHaveLength(4);
      expect(all.map((f) => [f.getAttribute(DESIGN_ATTRIBUTE), f.getAttribute("data-theme")])).toEqual([
        [design, "light"],
        [design, "dark"],
        [design, "light"],
        [design, "dark"],
      ]);
      // Only a v2 frame names its version: v1 headings stay as on main, so v1 screenshots do not change.
      expect(all[0]!.querySelector("h3")!.textContent).toBe(
        design === "v2" ? "Тема: Світла · дизайн v2" : "Тема: Світла",
      );
      expect(all[1]!.querySelector("h3")!.textContent).toBe(
        design === "v2" ? "Тема: Темна · дизайн v2" : "Тема: Темна",
      );
      // The values shown are that version's values, not the base files'.
      const c = designTokens(design).colors;
      for (const name of COLOR_TOKEN_NAMES) {
        expect(all[0]!.textContent).toContain(c[name].light);
        expect(all[1]!.textContent).toContain(c[name].dark);
      }
      const p = CONTRAST_PAIRS[0]!;
      expect(all[3]!.textContent).toContain(`${formatRatio(contrastRatio(c[p.fg].dark, c[p.bg].dark))} : 1`);
    },
  );

  it("B2: without the attribute the frames show the default version v2", () => {
    const { container } = renderGallery(<ColorsSection />);
    expect(frames(container).map((f) => f.getAttribute(DESIGN_ATTRIBUTE))).toEqual(["v2", "v2"]);
  });

  it("B2: the version links reload the gallery with ?design=; the current version is marked", () => {
    document.documentElement.setAttribute(DESIGN_ATTRIBUTE, "v2");
    renderGallery(<GalleryControls />);
    const group = within(document.querySelector<HTMLElement>("section.gallery-controls")!).getByRole(
      "group",
      {
        name: "Версія дизайну",
      },
    );
    const links = within(group).getAllByRole("link");
    expect(links.map((a) => [a.textContent, a.getAttribute("href"), a.getAttribute("aria-current")])).toEqual(
      [
        ["v1", "?design=v1#/gallery/tokens", null],
        ["v2", "?design=v2#/gallery/tokens", "page"],
      ],
    );
  });

  it("B2: on the whole page every frame has both attributes and no element inside a frame carries data-theme", () => {
    document.documentElement.setAttribute(DESIGN_ATTRIBUTE, "v2");
    window.location.hash = "#/gallery/tokens";
    render(<App />);
    const all = frames(document);
    expect(all.length).toBeGreaterThanOrEqual(10);
    for (const frame of all) {
      expect(frame.getAttribute(DESIGN_ATTRIBUTE)).toBe("v2");
      expect(frame.getAttribute("data-theme")).toMatch(/^(light|dark)$/);
      expect(frame.querySelector("[data-theme], [data-design]")).toBeNull();
    }
    // No other element of the gallery chooses a version.
    expect(document.querySelectorAll(`[${DESIGN_ATTRIBUTE}]`).length).toBe(all.length + 1);
  });
});

describe("release ds, row C1 part 1: the v2 tokens in /gallery/", () => {
  beforeEach(() => {
    localStorage.clear();
    document.documentElement.removeAttribute("data-theme");
    installMatchMedia({ width: 1280 });
  });
  afterEach(() => {
    cleanup();
    document.documentElement.removeAttribute(DESIGN_ATTRIBUTE);
  });

  // DS-07@ds FR 16: the asset colours among the v2-only roles (row C3a adds danger-hover and danger-pressed).
  const assets = Object.keys(designTokens("v2").addedColors).filter((n) => n.startsWith("asset-"));

  it("DS-08@ds FR 3: the v2 type gallery shows every style in Onest, `label` 11 / 14 px and `amount-s` weight 400; v1 keeps Inter and Inter Tight", () => {
    const meta = (container: HTMLElement, name: string) =>
      [...container.querySelectorAll(".gallery-type-row")]
        .find((row) => row.querySelector("code")?.textContent === name)
        ?.querySelector(".ws-muted")
        ?.textContent?.replace(/\u00a0/g, " ");
    document.documentElement.setAttribute(DESIGN_ATTRIBUTE, "v2");
    let { container } = renderGallery(<TypeSection />);
    expect(container.querySelectorAll(".gallery-type-row")).toHaveLength(
      Object.keys(designTokens("v2").typeStyles).length,
    );
    for (const row of container.querySelectorAll(".gallery-type-row"))
      expect(row.querySelector(".ws-muted")!.textContent).toMatch(/^Onest, /);
    const v2 = designTokens("v2").typeStyles;
    expect(v2.label).toMatchObject({ size: 11, lineHeight: 14, weight: 500 });
    expect(v2["amount-s"]).toMatchObject({ weight: 400 });
    const px = (key: string) => `${v2[key]!.size} / ${v2[key]!.lineHeight} px`;
    expect(meta(container, "label")).toBe(`Onest, ${px("label")}, 500, трекінг 14 %`);
    expect(meta(container, "amount-s")).toBe(`Onest, ${px("amount-s")}, 400, трекінг 0 %`);
    const stacks = (container: HTMLElement) =>
      [...container.querySelectorAll(".gallery-type-stacks code")].map((code) => code.textContent);
    expect(stacks(container)).toEqual([
      '"Onest", system-ui, sans-serif',
      '"Inter Tight", system-ui, sans-serif',
    ]);
    cleanup();
    document.documentElement.setAttribute(DESIGN_ATTRIBUTE, "v1");
    ({ container } = renderGallery(<TypeSection />));
    expect(stacks(container)).toEqual([
      '"Inter Tight", system-ui, sans-serif',
      '"Inter", system-ui, sans-serif',
    ]);
    const v1 = designTokens("v1").typeStyles;
    expect(v1.label).toMatchObject({ size: 13, lineHeight: 16 });
    expect(meta(container, "label")).toBe(
      `Inter, ${v1.label!.size} / ${v1.label!.lineHeight} px, 500, трекінг 8 %`,
    );
    expect(meta(container, "heading-1")).toBe(
      `Inter Tight, ${v1["heading-1"]!.size} / ${v1["heading-1"]!.lineHeight} px, 600, трекінг -2 %`,
    );
  });

  it("DS-07@ds FR 16: a v2 frame lists the asset colours with their values; a v1 frame has none", () => {
    for (const design of DESIGNS) {
      document.documentElement.setAttribute(DESIGN_ATTRIBUTE, design);
      const { container } = renderGallery(<ColorsSection />);
      const [light, dark] = frames(container);
      const added = designTokens(design).addedColors;
      for (const name of assets) {
        expect(light!.textContent!.includes(name), `${design} ${name}`).toBe(design === "v2");
        if (design === "v2") {
          expect(light!.textContent).toContain(added[name]!.light);
          expect(dark!.textContent).toContain(added[name]!.dark);
        }
      }
      cleanup();
    }
  });

  it("DS-06@ds AC13: the v2 contrast table checks disabled-ink on disabled-bg and every asset colour on surface-200, all passing", () => {
    document.documentElement.setAttribute(DESIGN_ATTRIBUTE, "v2");
    const { container } = renderGallery(<ContrastSection />);
    for (const frame of frames(container)) {
      const rows = [...frame.querySelectorAll("tbody tr")].map((r) => r.textContent ?? "");
      const row = (pair: string) => rows.find((r) => r.includes(pair));
      expect(row("disabled-ink на disabled-bg")).toContain("Проходить");
      for (const name of assets.filter((n) => !n.endsWith("-tint")))
        expect(row(`${name} на surface-200`), name).toContain("Проходить");
    }
  });

  it("DS-06@ds FR 4, CMP-01@ds FR 4: the v2 contrast table checks surface-200 on danger-hover and on danger-pressed in both themes, all passing; v1 has no such row", () => {
    for (const design of DESIGNS) {
      document.documentElement.setAttribute(DESIGN_ATTRIBUTE, design);
      const { container } = renderGallery(<ContrastSection />);
      for (const frame of frames(container)) {
        const rows = [...frame.querySelectorAll("tbody tr")].map((r) => r.textContent ?? "");
        for (const bg of ["danger-hover", "danger-pressed"]) {
          // The table binds «на» to the role before it with a no-break space.
          const row = rows.find((r) => /surface-200\s+на\s+/.test(r) && r.includes(bg));
          if (design === "v2") expect(row, bg).toContain("Проходить");
          else expect(row, bg).toBeUndefined();
        }
      }
      cleanup();
    }
  });

  it("DS-07@ds FR 16: the dark v2 contrast table checks every asset colour on its own tone, all passing; the light one has no such row", () => {
    document.documentElement.setAttribute(DESIGN_ATTRIBUTE, "v2");
    const { container } = renderGallery(<ContrastSection />);
    const [light, dark] = frames(container).map((f) =>
      [...f.querySelectorAll("tbody tr")].map((r) => r.textContent ?? ""),
    );
    for (const name of assets.filter((n) => !n.endsWith("-tint"))) {
      expect(
        dark!.find((r) => r.includes(`${name} на ${name}-tint`)),
        name,
      ).toContain("Проходить");
      expect(
        light!.some((r) => r.includes(`${name} на ${name}-tint`)),
        name,
      ).toBe(false);
    }
  });

  it("DS-09@ds FR 3: in v2 the radius scale shows radius-control, radius-card and radius-banner in order; v1 does not", () => {
    for (const design of DESIGNS) {
      document.documentElement.setAttribute(DESIGN_ATTRIBUTE, design);
      window.location.hash = "#/gallery/tokens";
      render(<App />);
      const names = [...document.querySelectorAll('section[aria-labelledby="g-radii"] code')].map(
        (c) => c.textContent,
      );
      expect(names).toEqual(
        design === "v2"
          ? [
              "radius-none",
              "radius-sm",
              "radius-md",
              "radius-control",
              "radius-lg",
              "radius-xl",
              "radius-card",
              "radius-banner",
              "radius-pill",
            ]
          : ["radius-none", "radius-sm", "radius-md", "radius-lg", "radius-xl", "radius-pill"],
      );
      cleanup();
    }
  });
});
