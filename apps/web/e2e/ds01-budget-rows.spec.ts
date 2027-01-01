import { expect, test, type Page } from "@playwright/test";
import { ownerQuery } from "../../api/test/e2e-support.ts";
import { eur, dayOf, monthOf, shiftMonth, World } from "./world.ts";
import { worldToday } from "./today.ts";

/**
 * DS-01@poc AC18 and AC22 in a real browser at 1280 px, on the real API with synthetic data built relative to today
 * (M — this month by the space's day):
 * - AC18 compares a finished month (M-1): the running month says «триває» instead of a difference with an average
 *   (BUD-06@poc FR 12). «Продукти» 620 € on the 1st of each of M-4 … M-2 (the average of 3 months — 620 €) and 580 €
 *   on the 1st of M-1; income «Зарплата» 5 000 € + «Фриланс» 600 € on the 1st of M-1 against the income plan 5 600 €;
 * - «Кафе і ресторани» limit 500 €, 430 € spent in M — «майже вичерпано · 86 %».
 * Colours are compared with the colour a probe takes from the token, never with a literal; the overlap is measured on
 * the boxes of the bar and of every text in the row. The screenshots go to `WS_SHOT_DIR` (default `test-results/`).
 */
test.describe.configure({ mode: "serial" });

let world: World;
let p: Page;
let account: string;
const month = monthOf(worldToday());
const shotDir = process.env["WS_SHOT_DIR"] ?? "test-results";

test.beforeAll(async ({ browser }) => {
  test.setTimeout(180_000);
  world = await World.create(browser);
  p = world.page;
  const accountId = await world.account({
    kind: "current",
    name: "Поточний",
    balance: eur("20000.00"),
    balanceDate: dayOf(shiftMonth(month, -5), 1),
  });
  const [groceries, cafes] = await Promise.all(
    ["Продукти", "Кафе і ресторани"].map((name) => world.categoryId(name)),
  );
  account = accountId;
  await world.budgetSince(shiftMonth(month, -3), {
    incomePlan: eur("5600.00"),
    limits: [
      { categoryId: groceries, amount: eur("700.00") },
      { categoryId: cafes, amount: eur("500.00") },
    ],
  });
  const finished = shiftMonth(month, -1);
  for (const back of [4, 3, 2])
    await world.transaction(accountId, "-620.00", dayOf(shiftMonth(month, -back), 1), "Продукти");
  await world.transaction(accountId, "-580.00", dayOf(finished, 1), "Продукти");
  await world.transaction(accountId, "-430.00", dayOf(month, 1), "Кафе і ресторани");
  await world.transaction(accountId, "5000.00", dayOf(finished, 1), "Зарплата");
  await world.transaction(accountId, "600.00", dayOf(finished, 1), "Фриланс");
});
test.afterAll(async () => {
  await world?.close();
});

const main = () => p.locator("main");
const plain = (s: string | null | undefined) => (s ?? "").replace(/\s+/g, " ").trim();

/** The computed colour of the element and the colour a probe takes from `--ws-<token>`. */
async function colourAndToken(locator: ReturnType<Page["locator"]>, token: string) {
  return locator.evaluate((el, name) => {
    const probe = document.createElement("span");
    probe.style.color = `var(--ws-${name})`;
    document.body.append(probe);
    const want = getComputedStyle(probe).color;
    probe.remove();
    return { got: getComputedStyle(el).color, want };
  }, token);
}

test("DS-01@poc AC18: «Продукти» 580 € against the average 620 € is «▼ 40 €» in green; income 5 600 € on the plan 5 600 € is «без змін» in the blue `brand`", async () => {
  expect(p.viewportSize()?.width).toBe(1280);
  await p.goto(`/#/planning/budget/compare?type=month&period=${shiftMonth(month, -1)}&base=avg3`);
  const expenses = main().getByRole("table", { name: "Витрати" });
  const groceries = expenses.getByRole("row", { name: /^Продукти/ });
  // Columns: 0 category, 1 the period, 2 plan, 3 ± plan, 4 the average, 5 the difference with it.
  const diff = groceries.locator("td").nth(5).locator(".cmp-tone");
  await expect.poll(async () => plain(await diff.textContent()), { timeout: 15_000 }).toMatch(/^▼ 40 €/);
  const green = await colourAndToken(diff, "gain-soft");
  expect(green.got).toBe(green.want);
  const red = await colourAndToken(diff, "loss-soft");
  expect(green.got).not.toBe(red.want);

  const income = main().getByRole("table", { name: "Доходи" });
  const total = income.getByRole("row", { name: /^Усього доходів/ });
  const planDiff = total.locator("td").nth(3).locator(".cmp-tone");
  await expect(planDiff).toHaveText("без змін");
  const blue = await colourAndToken(planDiff, "brand");
  expect(blue.got).toBe(blue.want);
  await p.screenshot({ path: `${shotDir}/ds01-ac18-compare-1280.png`, fullPage: true });
});

test("DS-01@poc AC22: the row «Кафе і ресторани» at 1280 px — the bar has its own row, no text overlaps it, «майже вичерпано · 86 %» stands in its own row", async () => {
  expect(p.viewportSize()?.width).toBe(1280);
  await p.goto(`/#/planning/budget?period=${month}`);
  const row = main().getByRole("row", { name: /Кафе і ресторани/ });
  const usage = row.locator(".ws-usage");
  await expect(usage).toHaveAttribute("data-state", "almost", { timeout: 15_000 });
  await expect(usage.locator(".ws-status")).toContainText(/майже вичерпано\s·\s86\s%/);
  const geometry = await row.evaluate((tr) => {
    const track = tr.querySelector(".ws-usage-track")!.getBoundingClientRect();
    const status = tr.querySelector(".ws-usage .ws-status")!.getBoundingClientRect();
    type Text = { text: string; top: number; bottom: number; left: number; right: number };
    const textsOf = (root: Element) => {
      const out: Text[] = [];
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        const text = (n.textContent ?? "").trim();
        // Text a screen reader hears but nobody sees (clipped to 1 px) is not on the bar.
        if (!text || n.parentElement?.closest(".ws-visually-hidden")) continue;
        const range = document.createRange();
        range.selectNodeContents(n);
        for (const r of range.getClientRects())
          if (r.width > 1 && r.height > 1)
            out.push({ text, top: r.top, bottom: r.bottom, left: r.left, right: r.right });
      }
      return out;
    };
    const cell = tr.querySelector(".ws-usage-track")!.closest("th, td")!;
    const box = (r: DOMRect) => ({
      top: r.top,
      bottom: r.bottom,
      left: r.left,
      right: r.right,
      width: r.width,
    });
    return { track: box(track), status: box(status), texts: textsOf(tr), cellTexts: textsOf(cell) };
  });
  const { track, status, texts, cellTexts } = geometry;
  expect(track.width).toBeGreaterThan(40);
  // No text box intersects the bar.
  const overlapping = texts.filter(
    (t) => t.left < track.right && t.right > track.left && t.top < track.bottom && t.bottom > track.top,
  );
  expect(overlapping).toEqual([]);
  // In the bar's cell nothing sits beside it on its line: the bar's row is its own.
  const beside = cellTexts.filter(
    (t) => t.top < track.bottom && t.bottom > track.top && (t.right <= track.left || t.left >= track.right),
  );
  expect(beside).toEqual([]);
  // The status word and percent are one line of their own, under the bar.
  expect(status.top).toBeGreaterThanOrEqual(track.bottom);
  const statusLine = cellTexts.filter((t) => t.top < status.bottom && t.bottom > status.top);
  expect(statusLine.map((t) => t.text).join(" ")).toMatch(/майже вичерпано\s·\s86\s%/);
  await row.scrollIntoViewIfNeeded();
  await p.screenshot({ path: `${shotDir}/ds01-ac22-budget-row-1280.png`, fullPage: true });
});

test("BUD-02@poc AC12: the open limit field shows «1 234 567,89» with the currency in full at 1280 px; the table stays inside its card and no column moves", async () => {
  expect(p.viewportSize()?.width).toBe(1280);
  await p.goto(`/#/planning/budget?period=${month}`);
  const row = main().getByRole("row", { name: /Кафе і ресторани/ });
  await expect(row).toBeVisible({ timeout: 15_000 });
  const table = row.locator("xpath=ancestor::table");
  const columns = () =>
    table.locator("thead tr:last-child > th").evaluateAll((all) =>
      all.map((th) => {
        const r = th.getBoundingClientRect();
        return { left: Math.round(r.left), width: Math.round(r.width) };
      }),
    );
  await p.evaluate(() => document.fonts.ready);
  const closed = await columns();
  await row.getByRole("button", { name: "Змінити ліміт «Кафе і ресторани»" }).click();
  const input = row.getByRole("textbox");
  // Measured before typing: «Залишок» is counted while typing and may need more room for its own number.
  const open = await columns();
  expect(open).toHaveLength(closed.length);
  for (const [i, c] of open.entries()) {
    expect(Math.abs(c.left - closed[i]!.left)).toBeLessThanOrEqual(1);
    expect(Math.abs(c.width - closed[i]!.width)).toBeLessThanOrEqual(1);
  }
  await input.fill("1 234 567,89");
  await expect(input).toHaveValue("1 234 567,89");
  const size = await input.evaluate((el) => ({ scroll: el.scrollWidth, client: el.clientWidth }));
  expect(size.scroll).toBeLessThanOrEqual(size.client);
  await expect(row.locator(".ws-field-box")).toContainText("€");
  const overflow = await table.evaluate((el) => {
    const card = el.closest("section")!;
    return card.scrollWidth - card.clientWidth;
  });
  expect(overflow).toBeLessThanOrEqual(0);
  await input.press("Escape");
  await expect(row.getByRole("textbox")).toHaveCount(0);
});

test("BUD-02@poc AC34: «перевитрата менше 1 €» and «майже вичерпано» at 1280 px leave the table inside the card's padding", async () => {
  expect(p.viewportSize()?.width).toBe(1280);
  await world.transaction(account, "-700.40", dayOf(month, 1), "Продукти");
  await p.goto("about:blank");
  await p.goto(`/#/planning/budget?period=${month}`);
  const row = main().getByRole("row", { name: /^Продукти/ });
  await expect(row.locator('td[data-col="remaining"]')).toHaveText(/перевитрата\s+менше\s1\s€/, {
    timeout: 15_000,
  });
  await expect(main().locator('.ws-usage[data-state="almost"]')).toHaveCount(1);
  await p.evaluate(() => document.fonts.ready);
  const past = () =>
    row.locator("xpath=ancestor::table").evaluate((table) => {
      const card = table.closest(".ws-card")!;
      const style = getComputedStyle(card);
      const px = (value: string) => Number(value.replace("px", ""));
      const inner = card.getBoundingClientRect().right - px(style.paddingRight) - px(style.borderRightWidth);
      return table.getBoundingClientRect().right - inner;
    });
  expect(await past()).toBeLessThanOrEqual(0.5);

  // The longest names a category may have (60 characters): words, and one word without a space.
  const names = {
    Продукти: "Продукти".padEnd(60, "довгеслово"),
    "Кафе і ресторани": "Кафе і ресторани з друзями та родиною у вихідні й на свята 12",
  };
  for (const [name, long] of Object.entries(names))
    await ownerQuery(world.databaseUrl, "UPDATE categories.categories SET name = $2 WHERE id = $1", [
      await world.categoryId(name),
      [...long].slice(0, 60).join(""),
    ]);
  await p.goto("about:blank");
  await p.goto(`/#/planning/budget?period=${month}`);
  await expect(main().getByRole("row", { name: /^Продуктидовгеслово/ })).toBeVisible({ timeout: 15_000 });
  await p.evaluate(() => document.fonts.ready);
  expect(await past()).toBeLessThanOrEqual(0.5);
  await p.screenshot({ path: `${shotDir}/ds01-ac37-small-overspend-1280.png`, fullPage: true });
});
