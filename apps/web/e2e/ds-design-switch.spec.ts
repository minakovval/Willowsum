import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";
import {
  buildTokensCss,
  colors,
  colorValue,
  COLOR_TOKEN_NAMES,
  DEFAULT_DESIGN,
  DESIGN_ATTRIBUTE,
  designTokens,
  radii,
  type DesignSource,
} from "@willowsum/ui/tokens";

/**
 * Release ds, row B2, criterion «перемикач `data-design`»: the generated stylesheet switches versions in a real
 * browser cascade (root element, chosen and system theme, themed subtree, gallery frame, print). A made-up v2 whose
 * values are other tokens' values (no design value is invented); no app, no server.
 */
const SAMPLE: DesignSource = {
  v1: {},
  v2: { colors: { brand: colors["brand-2"] }, radii: { "radius-md": radii["radius-lg"] } },
};

async function load(page: Page, css: string): Promise<void> {
  await page.setContent(`<!doctype html><html><head><style>${css}</style></head><body>
    <div id="subtree" data-theme="dark"></div>
    <div id="frame-v1" ${DESIGN_ATTRIBUTE}="v1" data-theme="dark"></div>
    <div id="frame-v2" ${DESIGN_ATTRIBUTE}="v2" data-theme="light"></div>
  </body></html>`);
}

/** Sets the root attributes (null removes) and reads a custom property of an element. */
async function read(
  page: Page,
  root: { design?: string | null; theme?: string | null },
  selector: string,
  name: string,
): Promise<string> {
  return page.evaluate(
    ({ root, selector, name, attribute }) => {
      const html = document.documentElement;
      for (const [attr, value] of [
        [attribute, root.design],
        ["data-theme", root.theme],
      ] as const) {
        if (value) html.setAttribute(attr, value);
        else html.removeAttribute(attr);
      }
      const el = document.querySelector(selector) as Element;
      return getComputedStyle(el).getPropertyValue(`--ws-${name}`).trim();
    },
    { root, selector, name, attribute: DESIGN_ATTRIBUTE },
  );
}

test.describe("B2 criterion «перемикач data-design»", () => {
  test.beforeEach(async ({ page }) => {
    await page.emulateMedia({ colorScheme: "light", media: "screen" });
    await load(page, buildTokensCss(SAMPLE));
  });

  test("B2: without the attribute the default version v2 applies; v1 is asked for by name", async ({
    page,
  }) => {
    expect(await read(page, {}, "html", "brand")).toBe(colors["brand-2"].light);
    expect(await read(page, {}, "html", "radius-md")).toBe(`${radii["radius-lg"]}px`);
    expect(await read(page, { design: "v1" }, "html", "brand")).toBe(colors.brand.light);
    expect(await read(page, { design: "v1" }, "html", "radius-md")).toBe(`${radii["radius-md"]}px`);
  });

  test("B2: data-design on the root element switches the version, in the chosen light and dark theme", async ({
    page,
  }) => {
    expect(await read(page, { design: "v2" }, "html", "brand")).toBe(colors["brand-2"].light);
    expect(await read(page, { design: "v2", theme: "light" }, "html", "brand")).toBe(colors["brand-2"].light);
    expect(await read(page, { design: "v2", theme: "dark" }, "html", "brand")).toBe(colors["brand-2"].dark);
    expect(await read(page, { design: "v2" }, "html", "radius-md")).toBe(`${radii["radius-lg"]}px`);
    expect(await read(page, { design: "v1", theme: "dark" }, "html", "brand")).toBe(colors.brand.dark);
  });

  test("B2 / DS-11@ds FR 4: with «Як у системі» the version follows the system scheme", async ({ page }) => {
    await page.emulateMedia({ colorScheme: "dark" });
    expect(await read(page, { design: "v2" }, "html", "brand")).toBe(colors["brand-2"].dark);
    expect(await read(page, { design: "v2", theme: "light" }, "html", "brand")).toBe(colors["brand-2"].light);
  });

  test("B2: a themed subtree keeps the root's version, and values derived from a colour follow it", async ({
    page,
  }) => {
    expect(await read(page, { design: "v2" }, "#subtree", "brand")).toBe(colors["brand-2"].dark);
    // DS-07 item 4: chart step 1 is `brand`, computed on the subtree.
    expect(await read(page, { design: "v2" }, "#subtree", "chart-1")).toBe(colors["brand-2"].dark);
    expect(await read(page, { design: "v1" }, "#subtree", "chart-1")).toBe(colors.brand.dark);
    expect(await read(page, {}, "#subtree", "chart-1")).toBe(colors["brand-2"].dark);
  });

  test("B2: a gallery frame with its own version and theme shows that version under either root", async ({
    page,
  }) => {
    for (const design of [null, "v1", "v2"]) {
      expect(await read(page, { design }, "#frame-v2", "brand")).toBe(colors["brand-2"].light);
      expect(await read(page, { design }, "#frame-v2", "radius-md")).toBe(`${radii["radius-lg"]}px`);
      expect(await read(page, { design }, "#frame-v1", "brand")).toBe(colors.brand.dark);
      expect(await read(page, { design }, "#frame-v1", "radius-md")).toBe(`${radii["radius-md"]}px`);
    }
  });

  test("B2 / DS-11@ds edge case «Друк»: every version prints in its light theme", async ({ page }) => {
    await page.emulateMedia({ media: "print", colorScheme: "dark" });
    expect(await read(page, { design: "v2", theme: "dark" }, "html", "brand")).toBe(colors["brand-2"].light);
    expect(await read(page, { design: "v2" }, "#subtree", "brand")).toBe(colors["brand-2"].light);
    expect(await read(page, { design: "v1" }, "#frame-v1", "brand")).toBe(colors.brand.light);
    // A frame keeps its own version in print under a root of the other version.
    expect(await read(page, { design: "v2" }, "#frame-v1", "brand")).toBe(colors.brand.light);
    expect(await read(page, { design: "v1" }, "#frame-v2", "brand")).toBe(colors["brand-2"].light);
  });
});

test("B2 criterion «tokens.css для обох» / C1: with the committed tokens.css each version draws its own colours and radii; a v1 frame under a v2 root has none of the v2-only tokens", async ({
  page,
}) => {
  const path = fileURLToPath(new URL("../../../packages/ui/src/styles/tokens.css", import.meta.url));
  await load(page, readFileSync(path, "utf8"));
  const v2 = designTokens("v2");
  const added = [...Object.keys(v2.addedColors), ...Object.keys(v2.addedRadii)];
  for (const theme of ["light", "dark"] as const) {
    for (const design of [null, "v1", "v2"] as const) {
      const tokens = designTokens(design ?? DEFAULT_DESIGN);
      for (const name of [...COLOR_TOKEN_NAMES, ...Object.keys(v2.addedColors)])
        // The v2-only tokens are in the version's own block: a root without the attribute has none (the app's root
        // always carries it, index.html).
        expect(await read(page, { design, theme }, "html", name), `${design} ${theme} ${name}`).toBe(
          design === null && name in v2.addedColors ? "" : (colorValue(tokens, name, theme) ?? ""),
        );
      for (const [name, px] of Object.entries(v2.addedRadii))
        expect(await read(page, { design, theme }, "html", name)).toBe(design === "v2" ? `${px}px` : "");
    }
    // The v1 frame is dark; a v2 root in either theme must not leak its own tokens into it.
    for (const name of added)
      expect(await read(page, { design: "v2", theme }, "#frame-v1", name), name).toBe("");
  }
});
