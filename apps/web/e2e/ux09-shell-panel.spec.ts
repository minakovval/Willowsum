import { expect, type Locator } from "@playwright/test";
import { test } from "./fixtures.ts";
import { World, worldToday } from "./world.ts";

/**
 * UX-09@ds at 1280 px in a real browser, what the text of the stylesheets cannot show: neither the open detail panel
 * nor the top menu lies over a control. A click at the centre of each one reaches it (synthetic data).
 */
test.use({ viewport: { width: 1280, height: 800 } });

/** The controls among `controls` whose centre is covered by something else. */
const covered = (controls: Locator) =>
  controls.evaluateAll((elements) =>
    elements.flatMap((el) => {
      const r = el.getBoundingClientRect();
      const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      return el.contains(hit) ? [] : [(el.getAttribute("aria-label") ?? el.textContent ?? "").trim()];
    }),
  );

test("UX-09@ds FR 16, FR 17, AC14, CMP-69@ds FR 5: at 1280 px the open detail panel hides no action of the header, and the top menu does not hide the stuck heading of the detail page", async ({
  browser,
}) => {
  const world = await World.create(browser);
  try {
    const p = world.page;
    const today = worldToday();
    const wallet = await world.account({
      kind: "cash",
      name: "Гаманець",
      balance: { amount: "800.00", currency: "EUR" },
      balanceDate: today,
    });
    const id = await world.transaction(wallet, "-25.00", today, "Продукти");

    await p.goto("/#/money/transactions");
    await p.getByRole("link", { name: /Синтетичний продавець/ }).click();
    const panel = p.locator(".txd-panel");
    await expect(panel.getByRole("button", { name: "Змінити отримувача" })).toBeVisible();
    const header = p.locator(".ws-header");
    // The mark, five sections, three tools, «+ Додати» and the space block.
    await expect(header.locator("a:visible, button:visible")).toHaveCount(11);
    expect(await covered(header.locator("a:visible, button:visible"))).toEqual([]);

    await p.setViewportSize({ width: 1280, height: 360 });
    await p.goto(`/#/money/transactions/${id}`);
    const head = p.locator(".txd-head");
    await expect(head.getByRole("button", { name: "Змінити отримувача" })).toBeVisible();
    await expect(panel).toHaveCount(0);
    await p.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    const menuHeight = (await header.boundingBox())!.height;
    await expect.poll(async () => (await head.boundingBox())!.y).toBe(menuHeight);
    expect(await covered(head.getByRole("button"))).toEqual([]);
  } finally {
    await world.close();
  }
});
