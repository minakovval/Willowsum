import { expect, test } from "@playwright/test";
import { eur, worldToday, World } from "./world.ts";

/**
 * BUD-06@poc FR 11 in a real browser at 1280 px: the year table is wider than the page, so it stays a table that
 * scrolls in its own box with the categories in place; the month amounts are visible and the page does not scroll
 * sideways. Real stack, synthetic data with 7-digit amounts and a long name; screenshots go to `WS_SHOT_DIR`.
 */
test.use({ viewport: { width: 1280, height: 900 } });

const LONG = "Ремонт і облаштування родинного дому";

test("BUD-06@poc FR 11: at 1280 px the year table shows its month amounts and keeps the category column", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  // The finished year before this one: its January and February are in the past on any day the test runs.
  const year = String(Number(worldToday().slice(0, 4)) - 1);
  const world = await World.create(browser);
  try {
    const { page } = world;
    const account = await world.account({
      kind: "current",
      name: "Поточний",
      balance: eur("9000000.00"),
      balanceDate: `${year}-01-01`,
    });
    await world.budgetSince(`${year}-01`, { incomePlan: eur("7000000.00") });
    const tree = await world.api<{ groups: { id: string; kind: string }[] }>("GET", "/v1/categories");
    const expense = tree.groups.find((g) => g.kind === "expense")!;
    await world.api("POST", "/v1/categories", { name: LONG, groupId: expense.id });
    await world.transaction(account, "-1234567.89", `${year}-01-15`, LONG);
    await world.transaction(account, "-2345678.00", `${year}-02-15`, null);
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`/#/planning/budget/compare?view=year&period=${year}-12`);
    await page.reload();
    const box = page.getByRole("region", { name: new RegExp(`${year} · план і факт`) });
    const table = box.getByRole("table");
    await expect(table).toBeVisible({ timeout: 40_000 });
    const january = table
      .getByRole("row", { name: /^Усього витрат/ })
      .getByRole("cell")
      .nth(1);
    await expect(january).toContainText("1 234 568");

    const measure = () =>
      box.evaluate((el) => {
        const r = (e: Element) => e.getBoundingClientRect();
        const row = [...el.querySelectorAll("tbody tr")].at(-1)!;
        const [first, jan] = [...row.querySelectorAll("td")];
        const hit = document.elementFromPoint(r(jan!).x + r(jan!).width / 2, r(jan!).y + r(jan!).height / 2);
        return {
          box: { left: r(el).left, right: r(el).right },
          first: r(first!).left,
          name: r(first!).width,
          beyondFrame: r(el.querySelector("table")!).right - r(el.querySelector(".ws-dtable-frame")!).right,
          january: { left: r(jan!).left, right: r(jan!).right },
          januaryShown: jan!.contains(hit),
          cut: [...el.querySelectorAll("td.ws-dtable-end")].filter((c) => c.scrollWidth > c.clientWidth + 1)
            .length,
          page: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        };
      });
    await january.scrollIntoViewIfNeeded();
    const atStart = await measure();
    expect(atStart.january.left).toBeGreaterThanOrEqual(atStart.box.left);
    expect(atStart.january.right).toBeLessThanOrEqual(Math.min(atStart.box.right, 1280));
    expect(atStart.januaryShown).toBe(true);
    expect(atStart.cut).toBe(0);
    expect(atStart.page).toBe(0);
    // The long name keeps its room: the months do not squeeze it into broken words.
    expect(atStart.name).toBeGreaterThanOrEqual(200);
    const dir = process.env["WS_SHOT_DIR"] ?? "test-results";
    await box.screenshot({ path: `${dir}/year-table-left-1280.png` });

    await box.evaluate((el) => (el.scrollLeft = el.scrollWidth));
    const atEnd = await measure();
    // Within the 1 px border of the frame the column does not move.
    expect(Math.abs(atEnd.first - atStart.first)).toBeLessThanOrEqual(1);
    expect(atEnd.page).toBe(0);
    expect(atEnd.beyondFrame).toBeLessThanOrEqual(0);
    await box.screenshot({ path: `${dir}/year-table-right-1280.png` });

    // Below the card threshold the rows are cards and take the box's width: no minimum width is left on them.
    await page.setViewportSize({ width: 480, height: 900 });
    await january.scrollIntoViewIfNeeded();
    const narrow = await measure();
    expect(narrow.januaryShown).toBe(true);
    expect(narrow.january.right).toBeLessThanOrEqual(480);
  } finally {
    await world.close();
  }
});
