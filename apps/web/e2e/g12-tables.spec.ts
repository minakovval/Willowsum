import { expect, test, type Locator, type Page } from "@playwright/test";
import { dayOf, eur, monthOf, shiftMonth, World } from "./world.ts";
import { worldToday } from "./today.ts";

/**
 * ux-guide 1.4 and 13.6 (#2736, group 12), BUD-17@poc and DAT-01@poc in a real browser at 1280 px (synthetic data): scrolled down, the column headings of «План на
 * 12 місяців» and of «Транзакції» stay under the app header, opaque; the keyboard focus is never under them; the row
 * checkboxes are hit on 44 × 44 px; the tables show our tooltip, never the system one. Screenshots go to `WS_SHOT_DIR`,
 * their names start with `WS_SHOT_PREFIX`.
 */
test.describe.configure({ mode: "serial" });

let world: World;
let p: Page;
const month = monthOf(worldToday());
const shotDir = process.env["WS_SHOT_DIR"] ?? "test-results";
const prefix = process.env["WS_SHOT_PREFIX"] ?? "";
const LONG = "Харчування, кафе, ресторани і щоденні витрати";

test.beforeAll(async ({ browser }) => {
  test.setTimeout(180_000);
  world = await World.create(browser);
  p = world.page;
  const account = await world.account({
    kind: "current",
    name: "Поточний",
    balance: eur("20000.00"),
    balanceDate: dayOf(shiftMonth(month, -1), 1),
  });
  const tree = await world.api<{ groups: { id: string; kind: string }[] }>("GET", "/v1/categories");
  const expense = tree.groups.find((g) => g.kind === "expense")!;
  await world.api("POST", "/v1/categories", { name: LONG, groupId: expense.id });
  const ids = await Promise.all(
    ["Продукти", "Кафе і ресторани", "Транспорт", "Підписки", LONG].map((n) => world.categoryId(n)),
  );
  await world.api("POST", "/v1/budget", {
    firstPeriod: month,
    incomePlan: eur("5600.00"),
    limits: ids.map((categoryId) => ({ categoryId, amount: eur("300.45") })),
  });
  await world.transaction(account, "-10.00", dayOf(month, 1), LONG, "Синтетичний продавець 0");
  for (let i = 1; i < 30; i++)
    await world.transaction(account, `-${i}.50`, dayOf(month, 1), "Продукти", `Синтетичний продавець ${i}`);
});
test.afterAll(async () => {
  await world?.close();
});

async function open(path: string, ready: Locator) {
  await p.goto(path);
  await p.reload();
  await expect(ready).toBeVisible({ timeout: 30_000 });
}

/** The heading cells stand right under the app header, over the rows, on an opaque ground. */
async function headingsStay(table: Locator) {
  const state = await table.evaluate((el) => {
    const header = document.querySelector(".ws-header")!.getBoundingClientRect().bottom;
    return [...el.querySelectorAll<HTMLElement>("thead th")]
      .filter((th) => th.getBoundingClientRect().right <= window.innerWidth)
      .map((th) => {
        const box = th.getBoundingClientRect();
        const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
        const ground = getComputedStyle(th).backgroundColor;
        return {
          offset: Math.abs(box.top - header),
          onTop: th.contains(hit),
          opaque: !/^rgba\(.*,\s*0(\.\d+)?\)$|transparent/.test(ground),
        };
      });
  });
  expect(state.length).toBeGreaterThan(3);
  for (const th of state) {
    expect(th.offset).toBeLessThanOrEqual(1);
    expect(th.onTop).toBe(true);
    expect(th.opaque).toBe(true);
  }
}

/** Focus put on a control that is under the sticky headings brings it out from under them. */
async function focusStaysVisible(table: Locator, target: Locator) {
  await target.evaluate((el) => {
    const head = el.closest("table")!.querySelector("thead th")!.getBoundingClientRect();
    window.scrollBy(0, el.getBoundingClientRect().top - head.top);
    (el as HTMLElement).focus();
  });
  const head = (await table.locator("thead th").first().boundingBox())!;
  const box = (await target.boundingBox())!;
  expect(box.y).toBeGreaterThanOrEqual(head.y + head.height - 1);
}

const noNativeTitles = (table: Locator) => expect(table.locator("[title]")).toHaveCount(0);

test("BUD-17@poc FR 1 (ux-guide 1.4): «План на 12 місяців» — the headings stay under the app header", async () => {
  const table = p.locator(".plan-table");
  await open("/#/planning/budget/plan", table);
  await p.mouse.move(640, 500);
  await p.mouse.wheel(0, 500);
  await expect.poll(() => p.evaluate(() => window.scrollY)).toBeGreaterThan(300);
  await p.screenshot({ path: `${shotDir}/${prefix}plan.png` });
  await headingsStay(table);
  await focusStaysVisible(table, table.locator("tbody input.plan-cell").nth(14));
  await noNativeTitles(table);
});

test("GRID-00@poc FR 17, FR 19: a cut row name and a rounded cell of the plan show our tooltip", async () => {
  const table = p.locator(".plan-table");
  await open("/#/planning/budget/plan", table);
  const name = table.getByText(LONG);
  await name.hover();
  await expect(p.getByRole("tooltip").filter({ hasText: LONG })).toBeVisible();
  const cell = table.getByRole("textbox", { name: /^Продукти, / }).first();
  await cell.hover();
  await expect(p.getByRole("tooltip").filter({ hasText: "300,45" })).toBeVisible();
  await p.screenshot({ path: `${shotDir}/${prefix}tooltip.png` });
});

test("DAT-01@poc FR 1 (ux-guide 1.4): «Транзакції» — the headings stay under the app header", async () => {
  const table = p.locator(".tx-table table.ws-dtable");
  await open("/#/money/transactions", table);
  await p.mouse.move(640, 500);
  await p.mouse.wheel(0, 600);
  await expect.poll(() => p.evaluate(() => window.scrollY)).toBeGreaterThan(400);
  await p.screenshot({ path: `${shotDir}/${prefix}transactions.png` });
  await headingsStay(table);
  await focusStaysVisible(table, table.locator("tbody input.ws-row-check").nth(8));
  await noNativeTitles(table);
  await table.getByRole("button", { name: /^Дата і час/ }).hover();
  await expect(p.getByRole("tooltip").filter({ hasText: "Сортувати за: дата і час" })).toBeVisible();
});

test("DS-14@ds FR 7: a row checkbox is hit on 44 × 44 px and its neighbour keeps its own", async () => {
  const table = p.locator(".tx-table table.ws-dtable");
  await open("/#/money/transactions", table);
  const boxes = table.locator("tbody input.ws-row-check");
  const probe = await boxes.nth(1).evaluate((el) => {
    // The reload may bring back the previous test's scroll: probe the row in the middle, clear of the sticky headings.
    el.scrollIntoView({ block: "center" });
    const r = el.getBoundingClientRect();
    const x = r.left + r.width / 2;
    const y = r.top + r.height / 2;
    const side = 21.5;
    return {
      size: r.width,
      own: [
        [-side, -side],
        [side, -side],
        [-side, side],
        [side, side],
      ].every(([dx, dy]) => document.elementFromPoint(x + dx!, y + dy!) === el),
    };
  });
  expect(probe).toEqual({ size: 16, own: true });
  // A press in the corner of the area ticks this row only.
  const at = (await boxes.nth(1).boundingBox())!;
  await p.mouse.click(at.x - 12, at.y - 12);
  await expect(boxes.nth(1)).toBeChecked();
  await expect(boxes.nth(0)).not.toBeChecked();
});
