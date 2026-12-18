import { expect, test, type Page } from "@playwright/test";
import { eur, dayOf, monthOf, shiftMonth, World } from "./world.ts";
import { worldToday } from "./today.ts";

/**
 * BUD-02@PoC FR 26, AC24, AC25, AC27 in a real browser at 1280 px on the real API (synthetic data): the «…» menu of a
 * group on «Бюджет» — «Перейменувати групу» (a long name; a taken name stays beside the field) and «Змінити порядок»
 * (a group moved up with «Вгору», the same order after the page is loaded again). Screenshots go to `WS_SHOT_DIR`.
 */
test.describe.configure({ mode: "serial" });

let world: World;
let p: Page;
const month = monthOf(worldToday());
const shotDir = process.env["WS_SHOT_DIR"] ?? "test-results";
const LONG = "Харчування, кафе, ресторани і щоденні витрати родини";

test.beforeAll(async ({ browser }) => {
  test.setTimeout(180_000);
  world = await World.create(browser);
  p = world.page;
  const accountId = await world.account({
    kind: "current",
    name: "Поточний",
    balance: eur("20000.00"),
    balanceDate: dayOf(shiftMonth(month, -4), 1),
  });
  const names = ["Продукти", "Кафе і ресторани", "Транспорт", "Підписки"];
  const ids = await Promise.all(names.map((name) => world.categoryId(name)));
  await world.budgetSince(shiftMonth(month, -3), {
    incomePlan: eur("5600.00"),
    limits: ids.map((categoryId) => ({ categoryId, amount: eur("300.00") })),
  });
  await world.transaction(accountId, "-100.00", dayOf(month, 1), "Продукти");
});
test.afterAll(async () => {
  await world?.close();
});

const headings = () => p.locator(".bud-table tbody[data-group] tr.bud-group th");
const groupNames = async () => (await headings().allTextContents()).map((t) => t.replace(/\s+/g, " ").trim());

test.setTimeout(120_000);
test("BUD-02@PoC AC24, AC25: «Перейменувати групу» — a long name is saved; a taken name stays beside the field", async () => {
  expect(p.viewportSize()?.width).toBe(1280);
  await p.goto(`/#/planning/budget`);
  // The hash is the same as the page World left: a reload reads the budget built after it.
  await p.reload();
  await expect(p.locator(".bud-table")).toBeVisible({ timeout: 30_000 });
  const before = (await groupNames()).filter((n) => !n.startsWith("Поза планом"));
  expect(before.length).toBeGreaterThanOrEqual(2);
  await p.getByRole("button", { name: `Ще дії: ${before[0]}` }).click();
  await expect(p.getByRole("menuitem", { name: "Перейменувати групу" })).toBeVisible();
  await expect(p.getByRole("menuitem", { name: "Змінити порядок" })).toBeVisible();
  await p.screenshot({ path: `${shotDir}/bud02-group-menu-1280.png` });
  await p.getByRole("menuitem", { name: "Перейменувати групу" }).click();
  const dialog = p.getByRole("dialog", { name: `Перейменувати «${before[0]}»` });
  await dialog.getByRole("textbox", { name: /Назва/ }).fill(before[1]!);
  await dialog.getByRole("button", { name: "Зберегти" }).click();
  await expect(dialog.getByText(/Така назва вже існує/)).toBeVisible();
  await p.screenshot({ path: `${shotDir}/bud02-group-rename-taken-1280.png` });
  await dialog.getByRole("textbox", { name: /Назва/ }).fill(LONG);
  await dialog.getByRole("button", { name: "Зберегти" }).click();
  await expect(dialog).toBeHidden();
  await expect.poll(groupNames).toContain(LONG);
  await p.screenshot({ path: `${shotDir}/bud02-group-rename-long-1280.png` });
});

test("BUD-02@PoC AC27: «Змінити порядок» — the last group goes first with «Вгору»; the order stays after a reload", async () => {
  await p.goto(`/#/planning/budget`);
  // The hash is the same as the page World left: a reload reads the budget built after it.
  await p.reload();
  await expect(p.locator(".bud-table")).toBeVisible({ timeout: 30_000 });
  const before = (await groupNames()).filter((n) => !n.startsWith("Поза планом"));
  const last = before.at(-1)!;
  await p.getByRole("button", { name: `Ще дії: ${before[0]}` }).click();
  await p.getByRole("menuitem", { name: "Змінити порядок" }).click();
  const dialog = p.getByRole("dialog", { name: "Порядок груп" });
  // By keyboard (no dragging): the tooltip of the button under the pointer would cover the next one.
  for (let i = 1; i < before.length; i++) {
    await dialog.getByRole("button", { name: `Вгору: ${last}` }).focus();
    await p.keyboard.press("Enter");
  }
  await p.screenshot({ path: `${shotDir}/bud02-group-order-1280.png` });
  await dialog.getByRole("button", { name: "Зберегти" }).click();
  await expect(dialog).toBeHidden();
  const expected = [last, ...before.slice(0, -1)];
  await expect.poll(async () => (await groupNames()).slice(0, expected.length)).toEqual(expected);
  await p.reload();
  await expect(p.locator(".bud-table")).toBeVisible({ timeout: 30_000 });
  await expect.poll(async () => (await groupNames()).slice(0, expected.length)).toEqual(expected);
});

test("BUD-02@PoC FR 26: in «Змінити порядок» the keyboard focus stays on «Вниз» of the moved group, so Enter can move it again", async () => {
  await p.goto(`/#/planning/budget`);
  await p.reload();
  await expect(p.locator(".bud-table")).toBeVisible({ timeout: 30_000 });
  const before = (await groupNames()).filter((n) => !n.startsWith("Поза планом"));
  expect(before.length).toBeGreaterThanOrEqual(2);
  await p.getByRole("button", { name: `Ще дії: ${before[0]}` }).click();
  await p.getByRole("menuitem", { name: "Змінити порядок" }).click();
  const dialog = p.getByRole("dialog", { name: "Порядок груп" });
  const items = dialog.getByRole("listitem");
  const order = await items.allTextContents();
  const i = order.findIndex((t) => t.includes(before[0]!));
  expect(i).toBeGreaterThanOrEqual(0);
  expect(i).toBeLessThan(order.length - 1);
  const down = dialog.getByRole("button", { name: `Вниз: ${before[0]}` });
  await down.focus();
  await p.keyboard.press("Enter");
  await expect(down).toBeFocused();
  const swapped = [...order];
  [swapped[i], swapped[i + 1]] = [swapped[i + 1]!, swapped[i]!];
  await expect.poll(() => items.allTextContents()).toEqual(swapped);
  await expect(down).toBeFocused();
  // The focused «Вниз» shows its tooltip: the first Esc closes the tooltip, the second one the dialog.
  await p.keyboard.press("Escape");
  await p.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
});
