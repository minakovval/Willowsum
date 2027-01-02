import { expect, test, type Page } from "@playwright/test";
import { runAxe } from "./a11y-v2.ts";
import { World, eur, worldToday } from "./world.ts";

/**
 * IMP-03@poc FR 28–31, S-059 «Пари» with «Очевидна пара» (every flag of the stack is on): the search says how many pairs
 * the system joined, «Підтверджені» marks them and «Роз'єднати» works, and a refund that two purchases fit is one card
 * with a list, the nearer purchase chosen and marked. Screenshots (scale 2, 1280 px and a phone) go to `WS_SHOT_DIR`; no card clips its own
 * content. Synthetic names and amounts only.
 */
const OWN = "Переказ між своїми рахунками";
const SHOP = "Крамниця «Зелена поличка»";

test("IMP-03@poc FR 29, FR 31: a system pair is marked and unpaired; a refund's suggested purchase is chosen beforehand", async ({
  browser,
}) => {
  test.setTimeout(180_000);
  const world = await World.create(browser);
  try {
    const account = (name: string) =>
      world.account({ kind: "current", name, balance: eur("5000.00"), balanceDate: "2026-01-01" });
    const card = await account("Картка");
    const savings = await account("Ощадний");
    const day = (ago: number) =>
      new Date(Date.parse(`${worldToday()}T00:00:00Z`) - ago * 86_400_000).toISOString().slice(0, 10);
    // The system reads the words of a transfer in the description alone (FR 25), not in the counterparty.
    const add = async (
      accountId: string,
      amount: string,
      ago: number,
      counterparty: string,
      description?: string,
    ) =>
      (
        await world.api<{ id: string }>("POST", "/v1/transactions", {
          accountId,
          amount: eur(amount),
          date: day(ago),
          counterparty,
          ...(description ? { description } : {}),
        })
      ).id;
    // Confirmed by a person.
    const out = await add(card, "-200.00", 9, "Олена Синтетична");
    const into = await add(savings, "200.00", 9, "Олена Синтетична");
    await world.api("POST", `/v1/transactions/${out}/transfer`, { counterpartId: into });
    // Obvious: the search joins it.
    await add(card, "-500.00", 3, "Олена Синтетична", OWN);
    await add(savings, "500.00", 3, "Олена Синтетична", OWN);
    // Two purchases fit one refund.
    await add(card, "-80.00", 20, SHOP);
    await add(card, "-80.00", 12, SHOP);
    await add(card, "80.00", 5, SHOP);

    const shots = process.env["WS_SHOT_DIR"] ?? "test-results";
    const open = async (width: number, height: number) => {
      const context = await browser.newContext({
        baseURL: world.baseUrl,
        ignoreHTTPSErrors: true,
        locale: "uk-UA",
        timezoneId: "Europe/Kyiv",
        colorScheme: "light",
        viewport: { width, height },
        deviceScaleFactor: 2,
        storageState: await world.context.storageState(),
      });
      const p = await context.newPage();
      await p.goto("/#/money/transactions/pairs");
      return { context, p };
    };
    const clipped = (p: Page) =>
      p.evaluate(
        () =>
          [...document.querySelectorAll(".pairs-table td, .pairs-side, .pairs-choice")].filter(
            (e) => e.scrollWidth > e.clientWidth,
          ).length,
      );
    const part = (p: Page, name: RegExp) => p.getByRole("radio", { name }).check({ force: true });

    const first = await open(1280, 900);
    await first.p.getByRole("button", { name: "Шукати пари знову" }).first().click();
    await expect(first.p.getByText("Пар поєднано системою: 1")).toBeVisible();
    await expect(first.p.locator(".pairs-table tbody tr")).toHaveCount(1);
    // FR 34: the joined pair left the total of the proposals; the refund with two purchases counts once.
    await expect(first.p.locator(".pairs-total")).toHaveText(/Загальна сума80,00.€/);
    await first.p.screenshot({ path: `${shots}/joined-message-desktop.png`, fullPage: true });
    await first.context.close();

    for (const [width, height, size] of [
      [1280, 900, "desktop"],
      [390, 844, "phone"],
    ] as const) {
      const { context, p } = await open(width, height);
      const refund = p.getByRole("row", { name: /^Повернення/ });
      await expect(refund.getByRole("radio")).toHaveCount(2);
      await expect(refund.getByRole("radio").first()).toBeChecked();
      await expect(refund.getByRole("radio", { name: /Найімовірніша/ })).toBeChecked();
      await expect(refund.getByText("Найімовірніша")).toHaveCount(1);
      // The words are seen, not only in the DOM: the row's own styles once pushed a badge's label out of its plate.
      // Both rectangles in one read: the page may shift between two.
      const box = await refund.locator(".ws-badge", { hasText: "Найімовірніша" }).evaluate((plate) => ({
        plate: plate.getBoundingClientRect().bottom,
        words: plate.querySelector(".ws-badge-label")!.getBoundingClientRect().bottom,
      }));
      expect(box.words).toBeLessThanOrEqual(box.plate + 1);
      await expect(refund.getByRole("button", { name: "Підтвердити" })).not.toHaveAttribute(
        "aria-disabled",
        "true",
      );
      expect(await clipped(p)).toBe(0);
      expect(await runAxe(p)).toEqual([]);
      await p.screenshot({ path: `${shots}/refund-choice-${size}.png`, fullPage: true });
      await part(p, /^Підтверджені/);
      await expect(p.locator(".pairs-table tbody tr")).toHaveCount(2);
      await expect(p.getByText("Поєднала система")).toHaveCount(1);
      await expect(p.locator(".pairs-total")).toHaveText(/Загальна сума700,00.€/);
      expect(await clipped(p)).toBe(0);
      expect(await runAxe(p)).toEqual([]);
      await p.screenshot({ path: `${shots}/screen-mark-${size}.png`, fullPage: true });
      await context.close();
    }

    const { context, p } = await open(1280, 900);
    await part(p, /^Підтверджені/);
    const system = p.locator(".pairs-table tbody tr").filter({ hasText: "Поєднала система" });
    await system.getByRole("button", { name: "Роз'єднати" }).click();
    await expect(p.getByText("Поєднала система")).toHaveCount(0);
    await expect(p.locator(".pairs-table tbody tr")).toHaveCount(1);
    await expect(p.locator(".pairs-total")).toHaveText(/Загальна сума200,00.€/);
    await part(p, /^Пропозиції/);
    await expect(p.locator(".pairs-total")).toHaveText(/Загальна сума580,00.€/);
    const refund = p.getByRole("row", { name: /^Повернення/ });
    await refund.getByRole("radio").nth(1).check();
    await expect(refund.getByRole("radio", { name: /Найімовірніша/ })).not.toBeChecked();
    await expect(refund.getByRole("button", { name: "Підтвердити" })).not.toHaveAttribute(
      "aria-disabled",
      "true",
    );
    await expect(refund.getByText(/упевненість ·/)).toHaveCount(0);
    await p.screenshot({ path: `${shots}/refund-choice-chosen-desktop.png`, fullPage: true });
    await refund.getByRole("button", { name: "Підтвердити" }).click();
    await expect(p.getByRole("row", { name: /^Повернення/ })).toHaveCount(0);
    await context.close();
  } finally {
    await world.close();
  }
});
