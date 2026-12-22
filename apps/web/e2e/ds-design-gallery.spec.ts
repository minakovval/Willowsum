import { colors, DESIGN_ATTRIBUTE } from "@willowsum/ui/tokens";
import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures.ts";

/**
 * Release ds, row B2, criterion «галерея і знімки для обох», in a real browser at 1280 px: `?design=` opens the app in
 * that design version with the attribute on the root before the first paint (as a screenshot run needs), the gallery
 * frames carry both `data-design` and `data-theme` and draw their own theme, and the version links switch the version.
 * v2 is the default (row B2 part 4): without `?design=`, or with an unknown value, the app opens in it.
 */
test.use({ viewport: { width: 1280, height: 900 } });

/** The root's `data-design` at the first animation frame, which runs before the first paint. */
async function designAtFirstFrame(page: Page, url: string): Promise<string | null> {
  await page.addInitScript(() => {
    const w = window as unknown as { __firstFrameDesign?: string | null };
    requestAnimationFrame(() => {
      w.__firstFrameDesign = document.documentElement.getAttribute("data-design");
    });
  });
  await page.goto(url);
  await page.waitForFunction(() => "__firstFrameDesign" in window);
  return page.evaluate(() => (window as unknown as { __firstFrameDesign: string | null }).__firstFrameDesign);
}

test("B2: ?design=v2 puts v2 on the root before the first paint; every gallery frame carries v2 and its theme", async ({
  page,
}) => {
  expect(await designAtFirstFrame(page, "/?design=v2#/gallery/tokens")).toBe("v2");
  await expect(page.locator(".gallery-theme-panel").first()).toBeVisible();
  const frames = await page.locator(".gallery-theme-panel").evaluateAll(
    (all, attribute) =>
      all.map((f) => ({
        design: f.getAttribute(attribute),
        theme: f.getAttribute("data-theme"),
        nested: f.querySelectorAll("[data-theme], [data-design]").length,
        brand: getComputedStyle(f).getPropertyValue("--ws-brand").trim().toUpperCase(),
      })),
    DESIGN_ATTRIBUTE,
  );
  expect(frames.length).toBeGreaterThanOrEqual(10);
  for (const f of frames) {
    expect(f.design).toBe("v2");
    expect(f.nested).toBe(0);
    expect(f.brand).toBe(colors.brand[f.theme as "light" | "dark"].toUpperCase());
  }
  expect(new Set(frames.map((f) => f.theme))).toEqual(new Set(["light", "dark"]));
});

test("B2: without ?design= the app opens in v2 from the first frame; ?design=v1 still opens v1", async ({
  page,
}) => {
  expect(await designAtFirstFrame(page, "/#/gallery/tokens")).toBe("v2");
  await expect(page.locator(".gallery-theme-panel").first()).toHaveAttribute(DESIGN_ATTRIBUTE, "v2");
  await page.goto("/?design=v1#/gallery/tokens");
  await expect(page.locator("html")).toHaveAttribute(DESIGN_ATTRIBUTE, "v1");
  await expect(page.locator(".gallery-theme-panel").first()).toHaveAttribute(DESIGN_ATTRIBUTE, "v1");
});

test("B2: an unknown ?design= value leaves the default version; the version links switch the gallery", async ({
  page,
}) => {
  expect(await designAtFirstFrame(page, "/?design=v9#/gallery/tokens")).toBe("v2");
  const group = page.getByRole("group", { name: "Версія дизайну" });
  await expect(group.getByRole("link", { name: "v2" })).toHaveAttribute("aria-current", "page");
  await group.getByRole("link", { name: "v1" }).click();
  await expect(page).toHaveURL(/\?design=v1#\/gallery\/tokens$/);
  await expect(page.locator("html")).toHaveAttribute(DESIGN_ATTRIBUTE, "v1");
  await expect(group.getByRole("link", { name: "v1" })).toHaveAttribute("aria-current", "page");
  await group.getByRole("link", { name: "v2" }).click();
  await expect(page).toHaveURL(/\?design=v2#\/gallery\/tokens$/);
  await expect(page.locator("html")).toHaveAttribute(DESIGN_ATTRIBUTE, "v2");
  await expect(group.getByRole("link", { name: "v2" })).toHaveAttribute("aria-current", "page");
  await expect(page.locator(".gallery-theme-panel").first()).toHaveAttribute(DESIGN_ATTRIBUTE, "v2");
  // The gallery controls with the version links and the colour frames of v2, for the reviewer.
  await page.locator("section.gallery-controls").screenshot({
    path: process.env["WS_SHOT"] ?? "test-results/ds-design-gallery-1280.png",
  });
  await page.locator("#g-colors").evaluate((h) => h.closest("section")!.scrollIntoView());
  await page.screenshot({ path: "test-results/ds-design-gallery-colors-v2-1280.png" });
});
