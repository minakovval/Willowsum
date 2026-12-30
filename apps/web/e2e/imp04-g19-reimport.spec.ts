import { expect, test } from "./fixtures.ts";
import { BRAND_NAME } from "../../../packages/i18n/src/brand.generated.ts";

/**
 * IMP-04@main-flows FR 3, FR 4 (G19 part 2) in a real browser at 1280 px: the comparison of a re-imported table (gallery
 * section «g-reimport», synthetic data with long names): the pills with counts, «У таблиці тепер» / «У Willowsum», the
 * differing amount marked, «Взяти» of each row, and no horizontal scroll of the page; the screenshot goes to `WS_SHOT`.
 */
test.use({ viewport: { width: 1280, height: 900 } });

test("IMP-04@main-flows FR 4: the comparison of a re-imported table fits 1280 px, the differing field is marked and every changed row has «Взяти»", async ({
  page,
}) => {
  await page.goto("/#/gallery/tokens");
  const section = page.locator("#g-reimport").locator("xpath=ancestor::section[1]");
  await section.scrollIntoViewIfNeeded();
  await expect(section.getByRole("tab", { name: "Змінені, 3" })).toBeVisible();
  await expect(section.getByText("У таблиці тепер")).toBeVisible();
  await expect(section.getByText(`У ${BRAND_NAME}`)).toBeVisible();
  expect(await section.locator('[data-diff="true"]').count()).toBeGreaterThanOrEqual(5);
  await expect(section.getByRole("combobox", { name: "Взяти" })).toHaveCount(4);
  await expect(section.getByText("ваша зміна")).toBeVisible();
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBe(0);
  await section.screenshot({ path: process.env["WS_SHOT"] ?? "test-results/imp04-g19-reimport-1280.png" });
});
