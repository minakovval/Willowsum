import { expect, test, type Page } from "@playwright/test";
import { World, eur, worldToday } from "./world.ts";

/**
 * IMP-03@poc FR 35, S-059 «Пари»: each side of a pair says which operation it is and opens it, Back returns to the
 * tab, and the import banner above the tab keeps a gap from the text under it. The stack is real; only the import batch of
 * the banner is answered in the browser. Screenshots (scale 2, 1280 px and a phone) go to `WS_SHOT_DIR`; the page must not
 * scroll sideways. Synthetic names and amounts only.
 */
const LONG =
  "Переказ власних коштів між рахунками за призначенням платежу без ПДВ REF-SYNTHETIC-000000000000000000001";
const BATCH = "b4000000-0000-4000-8000-0000000000b4";

test("IMP-03@poc FR 35: a pair's sides are recognisable, open their operation and Back returns", async ({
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
    const purchase = await add(
      card,
      "-80.00",
      20,
      "Синтетичний маркет «Зелена поличка»",
      "SYNTHETIC MARKET 001",
    );
    const refunded = await add(card, "80.00", 5, "Синтетичний маркет «Зелена поличка»");
    const out = await add(card, "-200.00", 3, "Олена Синтетична", LONG);
    const into = await add(savings, "200.00", 3, "Олена Синтетична", LONG.replace("Переказ", "Зарахування"));
    await world.api("PUT", `/v1/transactions/${purchase}/category`, {
      categoryId: await world.categoryId("Продукти"),
    });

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
      const batch = {
        id: BATCH,
        name: "synthetic.csv",
        state: "applied",
        version: 3,
        createdAt: "2026-11-02T10:00:00Z",
        lastActionAt: "2026-11-02T10:00:00Z",
        applying: false,
        rollbackUntil: "2099-01-01T00:00:00Z",
        files: { accepted: 1, rejected: 0 },
      };
      await p.route("**/v1/import/batches?*", (r) =>
        r.fulfill({ json: { items: [batch], nextCursor: null } }),
      );
      await p.route(`**/v1/import/batches/${BATCH}/result`, (r) =>
        r.fulfill({
          json: {
            batch,
            result: { counts: { import: 12, replace: 0, failed: 0 } },
            appliedAt: "2026-11-02T11:00:00Z",
            followUp: {
              cardPaymentTransfers: 0,
              transferProposals: { count: 2, more: false },
              uncategorized: 3,
            },
          },
        }),
      );
      return { context, p };
    };
    // Where and name of the two sides of every row stand line to line, and their equal sum stands once.
    const rows = (p: Page) =>
      p.evaluate(() =>
        [...document.querySelectorAll(".pairs-table tbody tr")].flatMap((row) => [
          ...["where", "open"].map((line) => {
            const [a, b] = [...row.querySelectorAll(`.pairs-side-${line}`)].map(
              (e) => e.getBoundingClientRect().top,
            );
            return Math.abs(a! - b!);
          }),
          row.querySelectorAll(".pairs-cell-amount .pairs-sum").length - 1,
        ]),
      );
    for (const [width, height, name] of [
      [1280, 900, "card-desktop"],
      [390, 844, "card-phone"],
    ] as const) {
      const { context, p } = await open(width, height);
      await p.goto("/#/money/transactions/pairs");
      await expect(p.locator(".pairs-table tbody tr")).toHaveCount(2);
      const refund = p.getByRole("row", { name: /^Повернення/ });
      await expect(refund.getByText("SYNTHETIC MARKET 001")).toBeVisible();
      await expect(refund.getByText("Продукти")).toHaveCount(1);
      await expect(p.getByText("Лишилось вирішити після імпорту")).toBeVisible();
      const gap = await p.evaluate(() => {
        const banner = document.querySelector("#tx-panel > .ws-banner")!;
        return banner.nextElementSibling!.getBoundingClientRect().top - banner.getBoundingClientRect().bottom;
      });
      expect(gap).toBeGreaterThanOrEqual(12);
      await expect(p.getByText(/Комісія/)).toHaveCount(0);
      if (width === 1280) expect(await rows(p)).toEqual(Array(6).fill(0));
      // The app's shell is built for 1280 px (П-25); on the phone the check is that no card clips its own content.
      if (width === 1280)
        expect(
          await p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
        ).toBe(0);
      expect(
        await p.evaluate(() =>
          [...document.querySelectorAll(".pairs-table td, .pairs-side")]
            .filter((e) => e.scrollWidth > e.clientWidth + 1)
            .map((e) => e.textContent),
        ),
      ).toEqual([]);
      await p.screenshot({ path: `${shots}/${name}.png`, fullPage: true });

      const link = refund.getByRole("link", { name: /^Відкрити транзакцію: Покупка/ });
      await link.focus();
      await p.keyboard.press("Enter");
      await expect(p).toHaveURL(new RegExp(`#/money/transactions/${purchase}$`));
      await p.goBack();
      await expect(p).toHaveURL(/#\/money\/transactions\/pairs$/);
      await expect(p.locator(".pairs-table tbody tr")).toHaveCount(2);
      await context.close();
    }

    await world.api("POST", "/v1/refund-pairs", { purchaseId: purchase, refundId: refunded });
    await world.api("POST", `/v1/transactions/${out}/transfer`, { counterpartId: into });
    const { context, p } = await open(1280, 900);
    await p.goto("/#/money/transactions/pairs");
    await p.getByRole("radio", { name: /^Підтверджені/ }).check({ force: true });
    await expect(p.locator(".pairs-table tbody tr")).toHaveCount(2);
    await expect(p.getByText(/Комісія/)).toHaveCount(0);
    expect(await rows(p)).toEqual(Array(6).fill(0));
    await p.screenshot({ path: `${shots}/confirmed-desktop.png`, fullPage: true });
    await context.close();
  } finally {
    await world.close();
  }
});
