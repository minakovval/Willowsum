import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures.ts";

/**
 * DS-01@PoC b) (wave 3, row 18) in a real browser on the smallest supported desktop window, 1280 × 720 px: the real
 * S-138 «Нова ціль» over answers given in the browser (synthetic accounts, long names). The keyboard walk of AC29
 * needs real `inert` and real Enter on a button, which jsdom lacks; the page under the dialog must not scroll.
 */
test.use({ viewport: { width: 1280, height: 720 } });

const eur = (amount: string) => ({ amount, currency: "EUR" });
const ACC = "b0000000-0000-4000-8000-000000000001";
const ACCOUNT = "Накопичувальний рахунок для відпустки всією родиною з дуже довгою назвою у банку";
const NAME = "Відпустка всією родиною в Італії наступного літа з поїздками";
const json = (body: unknown) => ({
  status: 200,
  contentType: "application/json",
  body: JSON.stringify(body),
});

async function openNewGoal(page: Page) {
  await page.route("**/v1/goals", (route) => route.fulfill(json({ goals: [] })));
  await page.route("**/v1/accounts**", (route) =>
    route.fulfill(
      json({
        items: [
          {
            id: ACC,
            name: ACCOUNT,
            kind: "savings",
            group: "cash",
            status: "active",
            number: { last4: "5106", masked: "··5106" },
            currencies: [
              {
                currency: "EUR",
                amount: eur("123456789.00"),
                approximate: false,
                equivalent: null,
                rateDate: null,
                restricted: false,
              },
            ],
          },
        ],
        nextCursor: null,
      }),
    ),
  );
  await page.route("**/v1/space", (route) =>
    route.fulfill(json({ name: "Дім", dataRegion: "eu", reportingCurrency: "EUR", timeZone: "Europe/Kyiv" })),
  );
  await page.goto("/#/planning/goals");
  await page.getByRole("button", { name: "Нова ціль" }).first().click();
  const dialog = page.getByRole("dialog", { name: "Нова ціль" });
  await expect(dialog).toBeVisible();
  return dialog;
}

test("DS-01@PoC AC29: in a real browser Tab walks from «Назва» through the fields of step 1 to the inactive «Далі»; Enter there keeps step 1 and the focus", async ({
  page,
}) => {
  const dialog = await openNewGoal(page);
  await dialog.getByLabel(/^Назва/).fill(NAME);
  const next = dialog.getByRole("button", { name: "Далі" });
  // Only the fields of the shown step and the bar are in the focus order (the hidden step is inert).
  let reached = false;
  for (let i = 0; i < 12 && !reached; i++) {
    await page.keyboard.press("Tab");
    const inHidden = await page.evaluate(() =>
      Boolean(document.activeElement?.closest(".ws-form-step[inert]")),
    );
    expect(inHidden).toBe(false);
    reached = await next.evaluate((el) => el === document.activeElement);
  }
  expect(reached).toBe(true);
  await expect(next).toHaveAttribute("aria-disabled", "true");
  const described = await next.getAttribute("aria-describedby");
  expect(described).toBeTruthy();
  await expect(page.locator(`[id="${described}"]`)).toHaveText("Щоб продовжити, заповніть: Цільова сума");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Space");
  await expect(dialog.locator('.ws-form-step[data-step="0"]')).not.toHaveAttribute("inert");
  await expect(dialog.locator('.ws-form-step[data-step="1"]')).toHaveAttribute("inert");
  expect(await next.evaluate((el) => el === document.activeElement)).toBe(true);
});

test("DS-01 b): the page under an open «Нова ціль» does not scroll on the wheel over the scrim; the dialog is 560 px wide and within 624 px", async ({
  page,
}) => {
  const dialog = await openNewGoal(page);
  await dialog.getByLabel(/^Назва/).fill(NAME);
  const before = await page.evaluate(() => document.scrollingElement!.scrollTop);
  await page.mouse.move(100, 400);
  await page.mouse.wheel(0, 800);
  await page.mouse.move(1200, 600);
  await page.mouse.wheel(0, 800);
  await expect.poll(() => page.evaluate(() => document.scrollingElement!.scrollTop)).toBe(before);
  const box = await dialog.evaluate((d) => d.closest("dialog")!.getBoundingClientRect());
  expect(Math.round(box.width)).toBe(560);
  expect(box.height).toBeLessThanOrEqual(720 - 2 * 48);
  await page.screenshot({ path: process.env["WS_SHOT"] ?? "test-results/ds01-new-goal-1280x720.png" });
});
