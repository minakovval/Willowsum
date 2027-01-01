import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures.ts";
import { answerApi, ID } from "./rules-api.ts";

/**
 * BUD-14@poc FR 4 with WCAG 2.2 AA 2.4.3: «Вище» / «Нижче» of S-197 «Правила категорій», items of the row's «Ще дії»,
 * keep the keyboard focus on «Ще дії» of the same rule after the table is read again. jsdom does not move focus when React re-inserts a row,
 * so this is measured in Chromium and WebKit. The API is answered in the browser with synthetic data and a stateful
 * order, as in `new-transaction.spec.ts`.
 */
test.use({ viewport: { width: 1280, height: 900 } });

const active = (page: Page) =>
  page.evaluate(() => ({
    rule: document.activeElement?.closest("tr")?.id ?? null,
    name: document.activeElement?.getAttribute("aria-label") ?? document.activeElement?.tagName ?? null,
  }));

/** Opens «Ще дії» of the focused row by keyboard and runs the item with Enter. */
async function choose(page: Page, item: "Вище" | "Нижче") {
  await page.keyboard.press("Enter");
  await page.getByRole("menuitem", { name: item }).focus();
  await page.keyboard.press("Enter");
}

test.describe("BUD-14@poc FR 4: the order by keyboard keeps the focus", () => {
  test("BUD-14@poc FR 4: «Нижче» then «Вище» on one rule leave the focus on «Ще дії» of that rule", async ({
    page,
  }) => {
    await answerApi(page);
    await page.goto("/#/money/transactions/rules");
    const row = page.locator(`#rule-${ID(2)}`);
    await expect(row).toBeVisible();
    const kept = { rule: `rule-${ID(2)}`, name: "Ще дії" };
    await row.getByRole("button", { name: "Ще дії" }).focus();
    await choose(page, "Нижче");
    await expect(page.locator("tbody tr").nth(2)).toHaveAttribute("id", `rule-${ID(2)}`);
    await expect.poll(() => active(page)).toEqual(kept);
    await choose(page, "Нижче");
    await expect(page.locator("tbody tr").nth(3)).toHaveAttribute("id", `rule-${ID(2)}`);
    await expect.poll(() => active(page)).toEqual(kept);
    // The last place: «Нижче» is inactive now, «Вище» moves the rule back.
    await page.keyboard.press("Enter");
    await expect(page.getByRole("menuitem", { name: "Нижче" })).toHaveAttribute("aria-disabled", "true");
    await page.keyboard.press("Escape");
    await choose(page, "Вище");
    await expect(page.locator("tbody tr").nth(2)).toHaveAttribute("id", `rule-${ID(2)}`);
    await expect.poll(() => active(page)).toEqual(kept);
  });

  test("BUD-14@poc FR 4: at the first place «Вище» is inactive in the menu and the focus stays on «Ще дії» of the same rule", async ({
    page,
  }) => {
    await answerApi(page);
    await page.goto("/#/money/transactions/rules");
    const row = page.locator(`#rule-${ID(2)}`);
    await expect(row).toBeVisible();
    await row.getByRole("button", { name: "Ще дії" }).focus();
    await choose(page, "Вище");
    await expect(page.locator("tbody tr").nth(0)).toHaveAttribute("id", `rule-${ID(2)}`);
    await expect.poll(() => active(page)).toEqual({ rule: `rule-${ID(2)}`, name: "Ще дії" });
    await page.keyboard.press("Enter");
    await expect(page.getByRole("menuitem", { name: "Вище" })).toHaveAttribute("aria-disabled", "true");
  });
});
