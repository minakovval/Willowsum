import type { Page } from "@playwright/test";
import { answerSession, expect, test } from "./fixtures.ts";

test.beforeEach(({ page }) => answerSession(page));

/**
 * DS-01@poc FR 11 in a real browser at 1280 × 720 px: the keyboard shortcuts of the app shell over «Цілі» (synthetic
 * data, a long account name). Real keys for the English layout; the Ukrainian layout is a keydown with the same
 * physical `code` and the Cyrillic `key`, as the browser sends it. The screenshot of the «?» list goes to `WS_SHOT`.
 */
test.use({ viewport: { width: 1280, height: 720 } });

const json = (body: unknown) => ({
  status: 200,
  contentType: "application/json",
  body: JSON.stringify(body),
});

async function openGoals(page: Page) {
  await page.route("**/v1/goals", (route) => route.fulfill(json({ goals: [] })));
  await page.route("**/v1/accounts**", (route) => route.fulfill(json({ items: [], nextCursor: null })));
  await page.route("**/v1/space", (route) =>
    route.fulfill(
      json({
        name: "Домашній простір родини з дуже довгою назвою для перевірки",
        dataRegion: "eu",
        reportingCurrency: "EUR",
        timeZone: "Europe/Kyiv",
      }),
    ),
  );
  await page.goto("/#/planning/goals");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Цілі");
  // The heading shows before the space's date is known; then the page is built anew, and a field put in it is gone.
  await expect(page.locator("main").getByRole("button", { name: "Нова ціль", exact: true })).toBeVisible();
}

/** A keydown on the focused element with the physical key and the character of the Ukrainian layout. */
const cyrillic = (page: Page, code: string, key: string) =>
  page.evaluate(
    ([c, k]) => {
      const target = document.activeElement ?? document.body;
      target.dispatchEvent(
        new KeyboardEvent("keydown", { code: c, key: k, bubbles: true, cancelable: true }),
      );
    },
    [code, key] as const,
  );

test("DS-01@poc FR 11: «?» lists every shortcut in a window; Esc closes it (screenshot at 1280 px)", async ({
  page,
}) => {
  await openGoals(page);
  await page.keyboard.press("Shift+Slash");
  const dialog = page.getByRole("dialog", { name: "Клавіатурні скорочення" });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("row")).toHaveText([
    "?Список скорочень",
    "/Пошук",
    "NДодати",
    "GTПерейти до «Транзакції»",
    "GBПерейти до «Бюджет»",
    "GGПерейти до «Цілі»",
    "GAПерейти до «Рахунки»",
  ]);
  await page.screenshot({ path: process.env["WS_SHOT"] ?? "test-results/ds01-shortcuts-1280.png" });
  // With the list open, «G» «T» belongs to the window: nothing navigates.
  await page.keyboard.press("g");
  await page.keyboard.press("t");
  await expect(page).toHaveURL(/#\/planning\/goals$/);
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
});

test("DS-01@poc FR 11: «N» opens «Додати» with the focus on its first item", async ({ page }) => {
  await openGoals(page);
  await page.keyboard.press("n");
  const menu = page.getByRole("menu", { name: "Додати" });
  await expect(menu).toBeVisible();
  await expect(menu.getByRole("menuitem").first()).toBeFocused();
});

test("DS-01@poc FR 11: Cyrillic layout — code KeyG with key «п», then KeyT with «е» opens «Транзакції»", async ({
  page,
}) => {
  await openGoals(page);
  await cyrillic(page, "KeyG", "п");
  await cyrillic(page, "KeyT", "е");
  await expect(page).toHaveURL(/#\/money\/transactions$/);
});

test("DS-01@poc FR 11: with the focus in a field «G» «T» and «N» are typed, nothing opens", async ({
  page,
}) => {
  await openGoals(page);
  await page.evaluate(() => {
    const input = document.createElement("input");
    input.setAttribute("aria-label", "Поле для перевірки");
    document.querySelector("main")!.prepend(input);
    input.focus();
  });
  await page.keyboard.type("gtn?");
  await expect(page.getByLabel("Поле для перевірки")).toHaveValue("gtn?");
  await expect(page).toHaveURL(/#\/planning\/goals$/);
  await expect(page.getByRole("menu", { name: "Додати" })).toHaveCount(0);
  await expect(page.getByRole("dialog")).toHaveCount(0);
});
