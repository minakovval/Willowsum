import { breakpoints } from "@willowsum/ui/tokens";
import { expect, test } from "./fixtures.ts";

/**
 * DAT-01@accounts FR 2, FR 4, FR 7, FR 12, AC1, EC2 and CMP-32@accounts AC2 in a real browser at 1280 px, on the gallery's
 * universal list (synthetic records with a long name): cards by default, the table, the panel «Фільтри», saving a
 * view (the badge «Незбережені зміни» goes away), cards in a container narrower than 520 px, the states. The screenshots
 * go to `WS_SHOT_DIR` (default `test-results`).
 */
test.use({ viewport: { width: 1280, height: 900 } });
const dir = process.env["WS_SHOT_DIR"] ?? "test-results";

test("DAT-01@accounts FR 2, FR 4, FR 7, FR 12, AC1: cards, table, filters, a saved view and cards below 520 px", async ({
  page,
}) => {
  await page.goto("/#/gallery/tokens");
  const demo = page.locator('[data-case="datalist"]');
  await demo.scrollIntoViewIfNeeded();
  const main = demo.locator("> .ws-datalist").first();
  await expect(main.locator(".ws-datalist__cards")).toBeVisible();
  await main.screenshot({ path: `${dir}/dat01b-cards-1280.png` });

  await main.getByRole("button", { name: "Параметри" }).click();
  await main.getByRole("menuitemradio", { name: "Таблиця" }).click();
  await expect(main.getByRole("table")).toBeVisible();
  await main.screenshot({ path: `${dir}/dat01b-table-1280.png` });

  await main.getByRole("button", { name: /Фільтри/ }).click();
  const panel = main.getByRole("dialog");
  await panel.getByRole("button", { name: /Вид/ }).click();
  await panel.getByRole("option", { name: "Вино" }).click();
  await main.screenshot({ path: `${dir}/dat01b-filters-1280.png` });
  // Escape closes the drop-down of the row only, the panel stays
  await page.keyboard.press("Escape");
  await panel.getByRole("button", { name: /Показати/ }).click();
  await expect(main.getByRole("button", { name: /Фільтри.*1/ })).toBeVisible();
  await expect(main.getByText("Портрет невідомої")).toHaveCount(0);

  // the pairs of CMP-32 AC2: the unsaved state is flagged only when a view is open or the state differs
  await main.getByRole("button", { name: "Збережені вигляди" }).click();
  await main.screenshot({ path: `${dir}/dat01b-views-menu-1280.png` });
  await page.keyboard.press("Escape");
  const save = main.getByRole("button", { name: "Зберегти вигляд" });
  await expect(main.getByText("Незбережені зміни")).toBeVisible();
  await save.click();
  await page.getByLabel(/Назва вигляду/).fill("Вина до продажу");
  await page.screenshot({ path: `${dir}/dat01b-save-dialog-1280.png` });
  await page.getByRole("dialog").getByRole("button", { name: "Зберегти вигляд" }).click();
  await expect(main.getByText("Незбережені зміни")).toHaveCount(0);
  await expect(main.getByText("Вина до продажу", { exact: true })).toBeVisible();
  await main.screenshot({ path: `${dir}/dat01b-saved-1280.png` });

  // FR 12: the same list in a container narrower than `table-stack-below` (as narrow as the smallest screen) shows
  // cards, not a table
  await main.getByRole("button", { name: "Параметри" }).click();
  await main.getByRole("menuitemradio", { name: "Таблиця" }).click();
  await demo.evaluate((el, width) => {
    el.style.width = width;
  }, `${breakpoints.min}px`);
  const row = main.locator("tbody tr").first();
  expect(await row.evaluate((r) => getComputedStyle(r).display)).not.toBe("table-row");
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
  ).toBe(0);
  await main.screenshot({ path: `${dir}/dat01b-narrow-${breakpoints.min}.png` });
});

test("DAT-01@accounts EC2: a deleted attribute shows the warning; loading, error and empty are drawn", async ({
  page,
}) => {
  await page.goto("/#/gallery/tokens");
  const dropped = page.locator('[data-case="datalist-dropped"]');
  await dropped.scrollIntoViewIfNeeded();
  await expect(dropped.getByText("Частину умов вимкнено")).toBeVisible();
  await dropped.screenshot({ path: `${dir}/dat01b-dropped-1280.png` });
  for (const name of ["loading", "error", "empty"])
    await page
      .locator(`[data-case="datalist-${name}"]`)
      .screenshot({ path: `${dir}/dat01b-${name}-1280.png` });
  await expect(page.locator('[data-case="datalist-error"]').getByRole("button")).toBeVisible();
});
