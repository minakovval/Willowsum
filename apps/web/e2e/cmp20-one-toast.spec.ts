import type { Locator, Page } from "@playwright/test";
import { answerSession, expect, test } from "./fixtures.ts";

test.beforeEach(({ page }) => answerSession(page));

/**
 * CMP-20@ds FR 4, 5 and #2719 in a real browser at 1280 px (jsdom has no layout): «Ціль збережено» is still on the
 * screen when «Внести» of the goal opens over the place of the message, and the popover's button takes the press.
 * Synthetic data, answered in the browser.
 */
test.use({ viewport: { width: 1280, height: 720 } });

const eur = (amount: string) => ({ amount, currency: "EUR" });
const GOAL = "a0000000-0000-4000-8000-000000000001";
const ACC = "b0000000-0000-4000-8000-000000000001";
const json = (body: unknown) => ({
  status: 200,
  contentType: "application/json",
  body: JSON.stringify(body),
});

async function answer(page: Page) {
  let created = false;
  const goal = {
    achieved: false,
    canContribute: true,
    collected: eur("2100.00"),
    contributedThisMonth: eur("0"),
    contributions: [],
    createdOn: "2026-07-14",
    emergencyMonths: null,
    forecastDate: null,
    id: GOAL,
    name: "Відпустка в Італії",
    overdue: false,
    overTarget: null,
    pace: null,
    part: {
      accountId: ACC,
      freeBalance: eur("3500.00"),
      kind: "envelope",
      startAmount: eur("1000.00"),
    },
    progressPercent: "52.5",
    requiredMonthly: null,
    spends: [],
    target: eur("4000.00"),
    targetDate: null,
    template: "travel",
    version: 1,
  };
  await page.route("**/v1/goals", (route) => {
    if (route.request().method() === "POST") {
      created = true;
      return route.fulfill({ ...json(goal), status: 201 });
    }
    return route.fulfill(json({ goals: created ? [goal] : [] }));
  });
  await page.route("**/v1/accounts**", (route) =>
    route.fulfill(
      json({
        items: [
          {
            id: ACC,
            name: "Ощадний",
            kind: "savings",
            group: "cash",
            status: "active",
            number: { last4: "5106", masked: "··5106" },
            currencies: [
              {
                currency: "EUR",
                amount: eur("5000.00"),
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
}

const box = async (locator: Locator) => (await locator.boundingBox())!;

test("CMP-20@ds FR 5 (issue 2719): right after a goal is created, «Внести» in the popover takes the press under the message", async ({
  page,
}) => {
  await answer(page);
  // The timers stand still, so the message stays on the screen for as long as the test looks at it.
  await page.clock.install();
  await page.goto("/#/planning/goals");
  await page.getByRole("button", { name: "Нова ціль" }).first().click();
  const dialog = page.getByRole("dialog", { name: "Нова ціль" });
  await dialog.getByRole("textbox", { name: /^Назва/ }).fill("Відпустка в Італії");
  await dialog.getByRole("textbox", { name: /^Цільова сума/ }).fill("4000");
  await dialog.getByRole("button", { name: "Далі" }).click();
  await dialog.getByRole("combobox", { name: /^Де лежать гроші/ }).selectOption("envelope");
  await dialog.getByRole("combobox", { name: /^Рахунок/ }).selectOption(ACC);
  await page.clock.pauseAt(Date.now() + 60_000);
  await dialog.getByRole("button", { name: "Створити ціль" }).click();

  const toast = page.locator(".ws-toast").filter({ hasText: "Ціль збережено" });
  await expect(toast).toBeVisible();
  const open = page.getByRole("button", { name: "Внести" });
  await open.click();
  const popover = page.getByRole("dialog", { name: /^Внести/ });
  const submit = popover.getByRole("button", { name: "Внести" });
  // A window just low enough for the message to lie where the button of the popover is.
  const button = await box(submit);
  await page.setViewportSize({ width: 1280, height: Math.round(button.y + button.height + 32) });
  await expect(toast).toBeVisible();
  const message = await box(toast);
  const at = await box(submit);
  expect(message.y).toBeLessThan(at.y + at.height);
  expect(message.y + message.height).toBeGreaterThan(at.y);
  expect(message.x).toBeLessThan(at.x + at.width);
  expect(message.x + message.width).toBeGreaterThan(at.x);

  // Playwright refuses a press that another element would take («intercepts pointer events»).
  await submit.click({ timeout: 5_000 });
  await expect(popover).toContainText("Обов’язкове поле");
});
