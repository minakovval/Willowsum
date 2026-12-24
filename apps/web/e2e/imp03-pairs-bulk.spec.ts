import { expect, test, type Page } from "@playwright/test";
import { runAxe } from "./a11y-v2.ts";
import { World, eur, worldToday } from "./world.ts";

/**
 * IMP-03@poc FR 32–34, S-059 «Пари»: two proposals ticked, their sum, the summary with the skipped one, «Підтвердити»,
 * «Відмінити», «Підтвердити всі»; the ticked rows of «Односторонні» with money out and money in apart. Screenshots
 * (scale 2, 1280 px and a phone) go to `WS_SHOT_DIR`; nothing clips its own content. Synthetic names and amounts only.
 */
test("IMP-03@poc FR 32, FR 33, FR 34: bulk actions of «Пропозиції» and «Односторонні»", async ({
  browser,
}) => {
  test.setTimeout(180_000);
  const world = await World.create(browser);
  try {
    const account = (name: string) =>
      world.account({ kind: "current", name, balance: eur("5000.00"), balanceDate: "2026-01-01" });
    const card = await account("Картка");
    const savings = await account("Ощадний");
    const spare = await account("Запасний");
    const day = (ago: number) =>
      new Date(Date.parse(`${worldToday()}T00:00:00Z`) - ago * 86_400_000).toISOString().slice(0, 10);
    const add = (
      accountId: string,
      amount: string,
      ago: number,
      counterparty: string,
      description?: string,
    ) =>
      world.api("POST", "/v1/transactions", {
        accountId,
        amount: eur(amount),
        date: day(ago),
        counterparty,
        ...(description ? { description } : {}),
      });
    // Two unambiguous pairs and one transfer that two receipts fit.
    await add(card, "-500.00", 30, "Олена Синтетична");
    await add(savings, "500.00", 30, "Олена Синтетична");
    await add(card, "-80.00", 60, "Олена Синтетична");
    await add(savings, "80.00", 60, "Олена Синтетична");
    await add(card, "-46.00", 90, "Олена Синтетична");
    await add(savings, "46.00", 90, "Олена Синтетична");
    await add(spare, "46.00", 90, "Олена Синтетична");
    // Two one-sided transfers, money out and money in.
    await add(card, "-300.00", 120, "Банк Синтетичний", "Переказ на власний рахунок");
    await add(card, "250.00", 150, "Тарас Синтетичний", "Переказ з власного рахунку");

    // «Односторонні» are flagged by a search.
    await world.api("POST", "/v1/transfer-proposals/search");

    const shots = process.env["WS_SHOT_DIR"] ?? "test-results";
    const open = async (width: number, height: number, bulk = true) => {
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
      // The screen as it was: `data.bulk_actions` off.
      if (!bulk) await p.route("**/v1/me/features", (route) => route.fulfill({ json: { features: [] } }));
      await p.goto("/#/money/transactions/pairs");
      await expect(p.getByRole("article").first()).toBeVisible();
      await expect(p.locator(".pairs-total dd").first()).toBeVisible();
      return { context, p };
    };
    // The page is as wide as its widest part; the bar must not become that part.
    const pageWidth = (p: Page) => p.evaluate(() => document.documentElement.scrollWidth);
    const check = async (p: Page) => {
      const clipped = await p.evaluate(() =>
        [
          ...document.querySelectorAll(
            ".pairs-card, .pairs-side, .pairs-select, .pairs-selection, .ws-selection-count, .ws-selection-sum",
          ),
        ]
          .filter((e) => getComputedStyle(e).display !== "inline")
          .filter((e) => e.scrollWidth > e.clientWidth + 1 && !e.closest(".ws-visually-hidden"))
          .map((e) => `${e.className}: ${e.textContent}`),
      );
      expect(clipped).toEqual([]);
      expect(await runAxe(p)).toEqual([]);
    };
    const shot = async (p: Page, name: string, fullPage = true) => {
      if (fullPage) await p.evaluate(() => window.scrollTo(0, 0));
      await p.screenshot({ path: `${shots}/${name}.png`, fullPage });
    };
    const tick = (p: Page, name: RegExp) => p.getByRole("checkbox", { name }).check();
    const choose = async (p: Page, action: string) => {
      await p.getByRole("button", { name: /Дії з вибраними/ }).click();
      await p.getByRole("menuitem", { name: action }).click();
    };

    const before = await open(1280, 900, false);
    await expect(before.p.getByRole("checkbox")).toHaveCount(0);
    await shot(before.p, "proposals-before");
    await before.context.close();

    const { context, p } = await open(1280, 900);
    await expect(p.getByRole("article")).toHaveCount(3);
    await expect(p.getByRole("button", { name: "Підтвердити всі (2)" })).toBeVisible();
    await check(p);
    await shot(p, "proposals-idle");

    await tick(p, /500,00/);
    await tick(p, /46,00/);
    const bar = p.getByRole("toolbar", { name: "Дії з вибраними записами" }).locator("..");
    await expect(p.locator(".ws-selection-count")).toHaveText("Вибрано 2");
    await expect(bar).toContainText(/Сума\s546,00\s€/);
    // The square starts where the card's text starts, a gap from the title as in «Вибрати всі»; its target is 44 px.
    const place = await p.evaluate(() => {
      const box = (s: string) => document.querySelector(s)!.getBoundingClientRect();
      const [square, title, where] = [".pairs-pick input", ".pairs-head h3", ".pairs-side-where"].map(box);
      const [allBox, allLabel] = [
        ".pairs-select .ws-checkbox-control",
        ".pairs-select .ws-checkbox-label",
      ].map(box);
      return {
        left: square!.left - where!.left,
        gap: title!.left - square!.right - (allLabel!.left - allBox!.right),
        square: [square!.width - allBox!.width, square!.height - allBox!.height],
        target: [box(".pairs-pick").width, box(".pairs-pick").height],
      };
    });
    expect(place).toEqual({ left: 0, gap: 0, square: [0, 0], target: [44, 44] });
    // A ticked card is light blue (`brand-tint`); `check` below runs axe on its badges, links and note.
    const cards = p.getByRole("article");
    const ticked = cards.filter({ has: p.getByRole("checkbox", { checked: true }) });
    await expect(ticked).toHaveCount(2);
    const tone = await p.evaluate(() => {
      const probe = document.body.appendChild(document.createElement("i"));
      probe.style.background = "var(--ws-brand-tint)";
      const colour = getComputedStyle(probe).backgroundColor;
      probe.remove();
      return colour;
    });
    await expect(ticked.first()).toHaveCSS("background-color", tone);
    await expect(cards.filter({ has: p.getByRole("checkbox", { checked: false }) })).not.toHaveCSS(
      "background-color",
      tone,
    );
    await check(p);
    await shot(p, "proposals-selected");
    // The panel stays in view while the list scrolls.
    await p.mouse.wheel(0, 4000);
    await expect(p.getByRole("button", { name: /Дії з вибраними/ })).toBeInViewport();
    await shot(p, "proposals-selected-scrolled", false);

    // On a phone the panel's buttons are on the screen as it opens, with no sideways scroll.
    const narrow = await open(390, 844);
    // Also before the sum has come: the answer waits here until the first look is taken.
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    await narrow.p.route("**/v1/pair-totals/selection", async (route) => {
      await held;
      await route.continue();
    });
    const buttonsOnScreen = async () => {
      await narrow.p.evaluate(() => window.scrollTo(0, 0));
      for (const name of [/Дії з вибраними/, /^Зняти вибір$/]) {
        const box = (await narrow.p.getByRole("button", { name }).boundingBox())!;
        expect(box.x).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width).toBeLessThanOrEqual(390);
      }
    };
    await tick(narrow.p, /500,00/);
    await tick(narrow.p, /46,00/);
    await expect(narrow.p.locator(".ws-selection-count")).toHaveText("Вибрано 2");
    await expect(narrow.p.locator(".ws-selection-sum")).toHaveCount(0);
    await buttonsOnScreen();
    release();
    await expect(narrow.p.locator(".ws-selection-sum")).toContainText(/546,00\s€/);
    await buttonsOnScreen();
    await check(narrow.p);
    await narrow.p.evaluate(() => {
      const bar = document.querySelector(".pairs-selection")!.getBoundingClientRect();
      window.scrollTo(0, bar.top + window.scrollY - 8);
    });
    await shot(narrow.p, "proposals-selected-390", false);
    await narrow.context.close();

    await choose(p, "Підтвердити");
    const dialog = p.getByRole("dialog");
    await expect(dialog).toContainText("Буде підтверджено 1, пропущено 1: неоднозначна");
    expect(await runAxe(p)).toEqual([]);
    await shot(p, "proposals-summary", false);
    await dialog.getByRole("button", { name: "Підтвердити" }).click();
    await expect(p.getByText("Підтверджено 1 з 2")).toBeVisible();
    await expect(p.getByRole("article")).toHaveCount(2);
    await expect(p.getByRole("radio", { name: "Підтверджені · 1" })).toBeAttached();
    await check(p);
    await shot(p, "proposals-done");
    await p.getByRole("button", { name: "Відмінити" }).click();
    await expect(p.getByText(/Дію відмінено: відновлено 1/)).toBeVisible();
    await expect(p.getByRole("article")).toHaveCount(3);
    await expect(p.getByRole("radio", { name: "Підтверджені · 0" })).toBeAttached();

    await p.getByRole("button", { name: "Підтвердити всі (2)" }).click();
    await expect(dialog).toContainText("Буде підтверджено 2");
    await dialog.getByRole("button", { name: "Підтвердити" }).click();
    await expect(p.getByText("Підтверджено 2 з 2")).toBeVisible();
    await expect(p.getByRole("article")).toHaveCount(1);
    await expect(p.getByRole("button", { name: "Підтвердити всі (0)" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    await check(p);

    await p.getByRole("radio", { name: /^Односторонні/ }).check({ force: true });
    await expect(p.getByRole("article")).toHaveCount(2);
    // The report of «Пропозиції» does not stand over this list.
    await expect(p.getByText("Підтверджено 2 з 2")).toHaveCount(0);
    await tick(p, /^Вибрати всі$/);
    await expect(bar).toContainText(/Списання\s300,00\s€/);
    await expect(bar).toContainText(/Надходження\s250,00\s€/);
    await check(p);
    await shot(p, "onesided-selected");
    await context.close();

    const phone = await open(390, 844);
    await phone.p.getByRole("radio", { name: /^Односторонні/ }).check({ force: true });
    const unticked = await pageWidth(phone.p);
    await tick(phone.p, /^Вибрати всі$/);
    await expect(phone.p.getByText(/Надходження/).first()).toBeVisible();
    await expect(phone.p.locator(".ws-selection-count")).toHaveText("Вибрано 2");
    expect(await pageWidth(phone.p)).toBe(unticked);
    await check(phone.p);
    await shot(phone.p, "phone-selected");
    await phone.context.close();
  } finally {
    await world.close();
  }
});
