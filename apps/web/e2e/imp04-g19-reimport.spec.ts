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
  await expect(section.getByRole("columnheader", { name: `У ${BRAND_NAME}` })).toBeVisible();
  expect(await section.locator('[data-diff="true"]').count()).toBeGreaterThanOrEqual(5);
  await expect(section.getByRole("combobox", { name: "Взяти" })).toHaveCount(4);
  await expect(section.getByText("ваша зміна")).toBeVisible();
  await expect(section.getByText("з банку")).toBeVisible();
  await expect(section.getByRole("combobox", { name: "Взяти" }).first().locator("option")).toHaveText([
    "Оберіть…",
    "Як у таблиці",
    `Як у ${BRAND_NAME}`,
  ]);
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBe(0);
  await section.screenshot({ path: process.env["WS_SHOT"] ?? "test-results/imp04-g19-reimport-1280.png" });
});

// Guide 1.11 and 17.3 (#2736): rows are told apart by their description, and the choice shows its whole name.
test("IMP-04@main-flows FR 4: at 1280 px no description and no chosen «Взяти» is cut", async ({ page }) => {
  await page.goto("/#/gallery/tokens");
  const section = page.locator("#g-reimport").locator("xpath=ancestor::section[1]");
  await section.scrollIntoViewIfNeeded();
  await expect(section.getByRole("combobox", { name: "Взяти" })).toHaveCount(4);
  const cut = await section.evaluate((root) => {
    const clipped = [...root.querySelectorAll<HTMLElement>("tbody td, tbody td *")]
      .filter((e) => !e.closest(".ws-select, .ws-visually-hidden"))
      .filter((e) => e.clientWidth > 0 && e.scrollWidth > e.clientWidth + 1)
      .map((e) => e.textContent);
    // A native select clips its value without any overflow to measure: the longest option is measured instead.
    const canvas = document.createElement("canvas").getContext("2d")!;
    for (const select of root.querySelectorAll("select")) {
      const style = getComputedStyle(select);
      canvas.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
      const room =
        select.clientWidth -
        Number(style.paddingLeft.replace("px", "")) -
        Number(style.paddingRight.replace("px", ""));
      for (const option of select.options)
        if (canvas.measureText(option.text).width > room) clipped.push(option.text);
    }
    return clipped;
  });
  expect(cut).toEqual([]);
});

test("IMP-04@main-flows FR 3: at 1280 px every date of the comparison stands on one line", async ({
  page,
}) => {
  await page.goto("/#/gallery/tokens");
  const section = page.locator("#g-reimport").locator("xpath=ancestor::section[1]");
  await section.scrollIntoViewIfNeeded();
  const dates = section.locator(".imp-reimport-date");
  await expect(dates).toHaveCount(9);
  const lines = await dates.evaluateAll((all) =>
    all.map((e) =>
      Math.round(e.getBoundingClientRect().height / Number(getComputedStyle(e).lineHeight.replace("px", ""))),
    ),
  );
  expect(lines).toEqual(Array(9).fill(1));
});
