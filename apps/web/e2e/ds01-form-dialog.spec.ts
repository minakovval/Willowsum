import type { Locator, Page } from "@playwright/test";
import { answerSession, expect, test } from "./fixtures.ts";

test.beforeEach(({ page }) => answerSession(page));

/**
 * DS-01@poc b) (wave 3, row 18) in a real browser on the smallest supported desktop window, 1280 × 720 px: the real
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

// A saved goal with every field valid and a long name, for «Змінити ціль» (AC33).
const SAVED = {
  achieved: false,
  canContribute: true,
  collected: eur("500.00"),
  contributedThisMonth: eur("0"),
  contributions: [],
  createdOn: "2026-07-14",
  emergencyMonths: null,
  forecastDate: null,
  id: "a0000000-0000-4000-8000-000000000001",
  name: NAME,
  overdue: false,
  overTarget: null,
  pace: null,
  part: { accountId: ACC, freeBalance: eur("4500.00"), kind: "envelope", startAmount: eur("500.00") },
  progressPercent: "33",
  requiredMonthly: eur("125"),
  spends: [],
  target: eur("1500.00"),
  targetDate: "2027-07-01",
  template: "purchase",
  version: 1,
};

async function stub(page: Page, goals: unknown[]) {
  await page.route("**/v1/goals", (route) => route.fulfill(json({ goals })));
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
}

async function openNewGoal(page: Page) {
  await stub(page, []);
  await page.getByRole("button", { name: "Нова ціль" }).first().click();
  const dialog = page.getByRole("dialog", { name: "Нова ціль" });
  await expect(dialog).toBeVisible();
  return dialog;
}

test("DS-01@poc AC29: in a real browser Tab walks from «Назва» through the fields of step 1 to the inactive «Далі»; Enter there keeps step 1 and the focus", async ({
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

/** The measures of the dialog that AC26 limits: its height and whether the body or the page can scroll. */
async function measure(page: Page) {
  return page.evaluate(() => {
    const d = document.querySelector<HTMLDialogElement>("dialog.ws-dialog[open]")!;
    const body = d.querySelector<HTMLElement>(".ws-dialog-body")!;
    const root = document.scrollingElement!;
    return {
      width: d.getBoundingClientRect().width,
      height: d.getBoundingClientRect().height,
      bodyOverflow: body.scrollHeight - body.clientHeight,
      pageScroll: root.scrollTop,
    };
  });
}

test("DS-01@poc AC26: at 1280 × 720 «Нова ціль» is at most 624 px high on both steps and neither its body nor the page under it scrolls; the required fields are on step 1 and the type description is inside the select (owner decision 2026-12-04, option а)", async ({
  page,
}) => {
  const dialog = await openNewGoal(page);
  // Long texts: the longest name the field takes and the longest type with its description.
  await dialog.getByLabel(/^Шаблон/).selectOption("purchase");
  await dialog.getByLabel(/^Назва/).fill(NAME);
  await dialog.getByLabel(/^Цільова сума/).fill("987654321");
  await dialog.getByLabel(/^Цільова сума/).blur();
  for (const name of [/^Шаблон/, /^Назва/, /^Цільова сума/]) {
    const control = dialog.getByLabel(name);
    await expect(control).toBeVisible();
    expect(await control.evaluate((el) => el.closest(".ws-form-step")?.getAttribute("data-step"))).toBe("0");
  }
  const step1 = await measure(page);
  expect(Math.round(step1.width)).toBe(560);
  expect(step1.height).toBeLessThanOrEqual(720 - 2 * 48);
  expect(step1.bodyOverflow).toBeLessThanOrEqual(0);
  await page.mouse.move(640, 360);
  await page.mouse.wheel(0, 800);
  expect((await measure(page)).bodyOverflow).toBeLessThanOrEqual(0);
  await page.screenshot({ path: process.env["WS_SHOT1"] ?? "test-results/ds01-new-goal-step1-1280x720.png" });

  await dialog.getByRole("button", { name: "Далі" }).click();
  await expect(dialog.locator('.ws-form-step[data-step="1"]')).not.toHaveAttribute("inert");
  await dialog.getByLabel(/^Де лежать гроші/).selectOption("account");
  await dialog.getByLabel(/^Рахунок/).selectOption(ACC);
  const step2 = await measure(page);
  expect(step2.height).toBeLessThanOrEqual(720 - 2 * 48);
  expect(step2.bodyOverflow).toBeLessThanOrEqual(0);
  // The height does not change between the steps (the tallest step), so the bar stays in place.
  expect(Math.abs(step2.height - step1.height)).toBeLessThanOrEqual(1);
  expect(step2.pageScroll).toBe(0);
  await page.screenshot({ path: process.env["WS_SHOT2"] ?? "test-results/ds01-new-goal-step2-1280x720.png" });
});

for (const [from, to, hint] of [
  ["2025-07-01", "2025-12-31", "за липень–грудень 2025"],
  ["2025-09-01", "2026-02-28", "за вересень 2025 – лютий 2026"],
] as const)
  test(`DS-01@poc AC26, BUD-05@poc AC16: at 1280 × 720 «Подушка безпеки» of an old history with approximate rates (${hint}) fits 624 px without scrolling`, async ({
    page,
  }) => {
    await page.route("**/v1/goals/emergency-average**", (route) =>
      route.fulfill(
        json({
          currency: "EUR",
          average: eur("123456.78"),
          months: 6,
          from,
          to,
          outdated: true,
          approximate: true,
          unavailableCount: 0,
        }),
      ),
    );
    const dialog = await openNewGoal(page);
    await dialog.getByLabel(/^Шаблон/).selectOption("emergency");
    await expect(dialog.getByText(/^середні витрати — приблизно/)).toContainText(hint);
    const m = await measure(page);
    expect(m.height).toBeLessThanOrEqual(720 - 2 * 48);
    expect(m.bodyOverflow).toBeLessThanOrEqual(0);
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

// The computed colours of two tokens, read through a probe element (colour literals live only in the tokens).
const tokenColours = (page: Page, color: string, background: string) =>
  page.evaluate(
    ([c, b]) => {
      const probe = document.createElement("span");
      probe.style.color = `var(${c})`;
      probe.style.backgroundColor = `var(${b})`;
      document.body.append(probe);
      const s = getComputedStyle(probe);
      const out = { color: s.color, background: s.backgroundColor };
      probe.remove();
      return out;
    },
    [color, background] as const,
  );
const mark = (step: Locator) =>
  step.locator(".ws-stepper-mark").evaluate((el) => {
    const s = getComputedStyle(el);
    return { color: s.color, background: s.backgroundColor };
  });

test("DS-01@poc AC30: at 1280 px with «Новий диван» and 1 500,00 € on step 1 «Далі» and «Створити ціль» are active, no line of explanation, step 2 is «доступний» (number ink-muted on surface-300) and opens from the indicator", async ({
  page,
}) => {
  const dialog = await openNewGoal(page);
  await dialog.getByLabel(/^Назва/).fill("Новий диван");
  await dialog.getByLabel(/^Цільова сума/).fill("1500");
  await dialog.getByLabel(/^Цільова сума/).blur();
  await expect(dialog.getByLabel(/^Цільова сума/)).toHaveValue(/^1\s?500,00$/);
  for (const name of ["Далі", "Створити ціль"]) {
    const b = dialog.getByRole("button", { name, exact: true });
    await expect(b).not.toHaveAttribute("aria-disabled", "true");
    await expect(b).not.toHaveAttribute("aria-describedby");
  }
  await expect(dialog.locator(".ws-dialog-note:not([data-empty])")).toHaveCount(0);
  await expect(dialog).not.toContainText("Щоб продовжити");
  const step2 = dialog.locator(".ws-stepper-step").nth(1);
  await expect(step2).toHaveAttribute("data-state", "available");
  await expect(step2).not.toHaveAttribute("aria-disabled");
  // ink-muted on surface-300 (light theme, П-25); main keeps the number in `ink`, so this fails there.
  expect(await mark(step2)).toEqual(await tokenColours(page, "--ws-ink-muted", "--ws-surface-300"));
  await page.screenshot({
    path: process.env["WS_SHOT_AC30"] ?? "test-results/ds01-ac30-step2-available-1280x720.png",
    animations: "disabled",
  });
  await step2.click();
  await expect(dialog.locator('.ws-form-step[data-step="1"]')).not.toHaveAttribute("inert");
  await expect(dialog.getByLabel(/^Де лежать гроші/)).toBeVisible();
});

test("DS-01@poc AC33: at 1280 px in «Змінити ціль» clearing «Назва» and leaving it makes «Зберегти» and «Далі» inactive with «Щоб продовжити, заповніть: Назва» and step 2 unavailable; a new name brings «Зберегти» back and step 2 opens", async ({
  page,
}) => {
  await stub(page, [SAVED]);
  const card = page.locator("section").filter({ has: page.getByRole("heading", { level: 2, name: NAME }) });
  await card.getByRole("button", { name: "Змінити ціль" }).click();
  const dialog = page.getByRole("dialog", { name: "Змінити ціль" });
  await expect(dialog).toBeVisible();
  const name = dialog.getByLabel(/^Назва/);
  await expect(name).toHaveValue(NAME);
  await name.fill("");
  await name.blur();
  const line = "Щоб продовжити, заповніть: Назва";
  for (const label of ["Зберегти", "Далі"]) {
    const b = dialog.getByRole("button", { name: label, exact: true });
    await expect(b).toHaveAttribute("aria-disabled", "true");
    await expect(b).toHaveAccessibleDescription(line);
  }
  await expect(dialog.locator(".ws-dialog-note:not([data-empty])")).toHaveText(line);
  const step2 = dialog.locator(".ws-stepper-step").nth(1);
  await expect(step2).toHaveAttribute("data-state", "unavailable");
  await expect(step2).toHaveAttribute("aria-disabled", "true");
  await step2.click({ force: true });
  await expect(dialog.locator('.ws-form-step[data-step="0"]')).not.toHaveAttribute("inert");
  await page.screenshot({
    path: process.env["WS_SHOT_AC33"] ?? "test-results/ds01-ac33-edit-name-cleared-1280x720.png",
    animations: "disabled",
  });

  await name.fill("Новий диван у вітальню");
  await expect(dialog.getByRole("button", { name: "Зберегти", exact: true })).not.toHaveAttribute(
    "aria-disabled",
    "true",
  );
  await expect(dialog.locator(".ws-dialog-note:not([data-empty])")).toHaveCount(0);
  await expect(step2).toHaveAttribute("data-state", "done");
  await step2.click();
  await expect(dialog.locator('.ws-form-step[data-step="1"]')).not.toHaveAttribute("inert");
});
