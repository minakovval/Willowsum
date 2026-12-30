import { expect, test } from "./fixtures.ts";

/**
 * CMP-22@poc AC5 in a real browser at 1280 px: in the gallery a list swaps between its skeleton and its content;
 * the list heading and the neighbouring block below keep their vertical position to the pixel.
 */
test("CMP-22@poc AC5: the skeleton is replaced by its content without moving the heading or the next block", async ({
  page,
}) => {
  await page.goto("/#/gallery/tokens");
  const swap = page.locator('[data-case="swap"]');
  await swap.scrollIntoViewIfNeeded();
  await expect(swap.locator(".ws-skeleton-row")).toHaveCount(3);
  const top = (selector: string) => swap.locator(selector).evaluate((e) => e.getBoundingClientRect().top);
  const before = { heading: await top("h3"), next: await top(".gallery-skeleton__neighbour") };

  await swap.getByRole("button", { name: "Показати вміст" }).click();
  await expect(swap.locator("li")).toHaveCount(3);
  await expect(swap.locator("[aria-busy]")).toHaveCount(0);
  expect({ heading: await top("h3"), next: await top(".gallery-skeleton__neighbour") }).toEqual(before);

  await swap.getByRole("button", { name: "Показати скелетон" }).click();
  await expect(swap.locator(".ws-skeleton-row")).toHaveCount(3);
  expect({ heading: await top("h3"), next: await top(".gallery-skeleton__neighbour") }).toEqual(before);
});

test("CMP-22@poc AC5: «Ще завантажується…» after 10 s moves neither the heading nor the next block", async ({
  page,
}) => {
  await page.clock.install();
  await page.goto("/#/gallery/tokens");
  const swap = page.locator('[data-case="swap"]');
  await swap.scrollIntoViewIfNeeded();
  const top = (selector: string) => swap.locator(selector).evaluate((e) => e.getBoundingClientRect().top);
  const before = { heading: await top("h3"), next: await top(".gallery-skeleton__neighbour") };
  await page.clock.runFor(10_100);
  await expect(swap.locator(".ws-skeleton-slow")).toBeVisible();
  expect({ heading: await top("h3"), next: await top(".gallery-skeleton__neighbour") }).toEqual(before);
  await swap.getByRole("button", { name: "Показати вміст" }).click();
  expect({ heading: await top("h3"), next: await top(".gallery-skeleton__neighbour") }).toEqual(before);
});

test("CMP-22@poc AC: the slow line of a loading row lies whole in its gallery card and moves nothing", async ({
  page,
}) => {
  await page.clock.install();
  await page.goto("/?design=v2#/gallery/tokens");
  const cards = ["list-row-loading", "tx-loading"].map((name) => page.locator(`[data-case="${name}"]`));
  const height = (card: (typeof cards)[number]) => card.evaluate((e) => e.getBoundingClientRect().height);
  for (const card of cards) await expect(card.locator(".ws-skeleton-region")).toBeVisible();
  const before = await Promise.all(cards.map(height));
  await page.clock.runFor(10_100);
  for (const [i, card] of cards.entries()) {
    const line = card.locator(".ws-skeleton-slow");
    await expect(line).toBeVisible();
    const gap = await card.evaluate(
      (e) =>
        e.getBoundingClientRect().bottom -
        e.querySelector(".ws-skeleton-slow")!.getBoundingClientRect().bottom,
    );
    expect(gap).toBeGreaterThanOrEqual(0);
    expect(await height(card)).toBe(before[i]);
  }
});
