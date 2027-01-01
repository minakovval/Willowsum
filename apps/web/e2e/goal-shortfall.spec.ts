import type { Page } from "@playwright/test";
import { answerSession, expect, test } from "./fixtures.ts";

test.beforeEach(({ page }) => answerSession(page));

/**
 * BUD-05@poc EC1 (owner decision 2026-11-30, (а); board PocPlanGoalCardShortfall) in a real browser at 1280 px: the
 * envelopes of «Ощадний» exceed its balance, so the goal card shows the warning with the shortfall and «Зменшити
 * конверт»; with two goals on the account the user picks the goal to take the difference from, and «Змінити ціль» of
 * that goal opens on step 2 with the reduced start amount. Long names (60+ characters, one word without spaces) and a
 * long amount check that nothing overflows. The API is answered in the browser with synthetic goals and accounts.
 */
test.use({ viewport: { width: 1280, height: 1040 }, deviceScaleFactor: 2 });

const eur = (amount: string) => ({ amount, currency: "EUR" });
const GOAL_A = "a0000000-0000-4000-8000-000000000001";
const GOAL_B = "a0000000-0000-4000-8000-000000000002";
const ACC = "b0000000-0000-4000-8000-000000000001";
const LONG = "Відпустка всією родиною в Італії наступного літа з поїздками до Риму, Флоренції та Венеції";
const WORD = "Новийдиванувітальнюзпідйомниммеханізмомідодатковимиподушками";
const ACCOUNT = "Ощадний рахунок родини для великих покупок і подорожей";
const json = (body: unknown) => ({
  status: 200,
  contentType: "application/json",
  body: JSON.stringify(body),
});

const goal = (id: string, name: string, start: string) => ({
  achieved: false,
  canContribute: true,
  collected: eur(start),
  contributedThisMonth: eur("0"),
  contributions: [],
  createdOn: "2026-07-14",
  emergencyMonths: null,
  forecastDate: null,
  id,
  name,
  overdue: false,
  overTarget: null,
  pace: null,
  part: { accountId: ACC, freeBalance: eur("-1234567.89"), kind: "envelope", startAmount: eur(start) },
  progressPercent: "25",
  requiredMonthly: null,
  spends: [],
  target: eur("4000000.00"),
  targetDate: null,
  template: "travel",
  version: 1,
});

async function answer(
  page: Page,
  goals = [goal(GOAL_A, LONG, "1000000.00"), goal(GOAL_B, WORD, "2500000.00")],
) {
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
                amount: eur("2265432.11"),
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

test("BUD-05@poc EC1: the warning with the shortfall and «Зменшити конверт» fit the card at 1280 px with long names; the choice among two goals opens «Змінити ціль» with the reduced start", async ({
  page,
}) => {
  await answer(page);
  await page.goto("/#/planning/goals");
  const card = page.getByRole("region", { name: LONG });
  const note = card.locator(".envelope-shortfall");
  await expect(note).toContainText("Сума конвертів перевищує залишок рахунку на 1 234 567,89");
  await expect(note).toContainText(`«${ACCOUNT} ··5106»`);
  const m = await card.evaluate((c) => {
    const r = (el: Element) => el.getBoundingClientRect();
    const n = c.querySelector(".envelope-shortfall")!;
    const b = n.querySelector("button")!;
    return {
      overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      noteRight: r(n).right,
      cardRight: r(c).right,
      buttonRight: r(b).right,
      buttonHeight: r(b).height,
      textLeft: r(n.querySelector("p")!).left,
      noteLeft: r(n).left,
    };
  });
  await page.screenshot({ path: process.env["WS_SHOT"] ?? "test-results/envelope-shortfall-1280.png" });
  expect(m.overflow).toBe(0);
  expect(m.noteRight).toBeLessThanOrEqual(m.cardRight);
  expect(m.buttonRight).toBeLessThanOrEqual(m.noteRight);
  // CMP-01@poc AC10: an `md` button is 36 px high visible (its 44 px hit area is an invisible extension).
  expect(m.buttonHeight).toBeGreaterThanOrEqual(36);
  expect(m.textLeft).toBeGreaterThan(m.noteLeft);

  await note.getByRole("button", { name: "Зменшити конверт" }).click();
  const chooser = page.getByRole("dialog", { name: "Зменшити конверт" });
  await expect(chooser).toContainText("З якої цілі зняти різницю 1 234 567,89");
  await expect(chooser.getByRole("radio")).toHaveCount(2);
  // The second goal covers the whole difference, so it is preselected (owner 2027-01-01).
  await expect(chooser.getByRole("radio").nth(1)).toBeChecked();
  // The first goal gives 1 000 000 € of the 1 234 567,89 € short; the second covers all of it.
  await expect(chooser.locator(".envelope-shortfall-choice").first()).toContainText(
    /Ще бракуватиме 234\s567,89\s€: зніміть їх з іншої цілі/,
  );
  await expect(chooser.locator(".envelope-shortfall-choice").nth(1)).not.toContainText("бракуватиме");
  await page.screenshot({
    path: process.env["WS_SHOT_CHOICE"] ?? "test-results/envelope-shortfall-choice-1280.png",
  });
  await chooser.getByRole("button", { name: "Далі" }).click();
  const edit = page.getByRole("dialog", { name: "Змінити ціль" });
  const start = edit.getByRole("textbox", { name: /^Стартова сума/ });
  await expect(start).toBeFocused();
  await expect(start).toHaveValue(/1\s?265\s?432,11/);
  await expect(edit.locator("ins")).toContainText(/1\s265\s432,11/);
  await expect(edit).toContainText("Стартову суму зменшено на 1 234 567,89");
  await page.screenshot({
    path: process.env["WS_SHOT_EDIT"] ?? "test-results/envelope-shortfall-edit-1280.png",
  });
});

test("BUD-05@poc EC1: with one goal to take from, «Змінити ціль» says what will still be missing after the step", async ({
  page,
}) => {
  await answer(page, [goal(GOAL_A, LONG, "1000000.00")]);
  await page.goto("/#/planning/goals");
  await page.getByRole("region", { name: LONG }).getByRole("button", { name: "Зменшити конверт" }).click();
  const edit = page.getByRole("dialog", { name: "Змінити ціль" });
  const line = edit.getByText(/Ще бракуватиме 234\s567,89\s€: поповніть рахунок\./);
  await expect(line).toBeVisible();
  await expect(edit).not.toContainText("інший конверт");
  await page.screenshot({
    path: process.env["WS_SHOT_ONE"] ?? "test-results/envelope-shortfall-one-1280.png",
  });
});
