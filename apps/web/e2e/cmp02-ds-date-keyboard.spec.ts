import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./fixtures.ts";

/**
 * CMP-02@ds FR 7 in a real browser (#2322): a calendar opened from the keyboard takes the focus into its grid, in design
 * v1 and v2. jsdom focuses an element inside a `visibility: hidden` layer, a browser refuses it, so only a browser shows
 * the defect. The fields of the gallery; «сьогодні» there is 2026-11-02, the month field holds March 2027.
 */
test.use({ viewport: { width: 1280, height: 900 } });

async function dateSection(page: Page, design: "v1" | "v2"): Promise<Locator> {
  await page.goto(`/?design=${design}#/gallery/tokens`);
  const section = page.locator("section", { has: page.locator("#g-date") }).first();
  await section.scrollIntoViewIfNeeded();
  return section;
}

/** The optional date: empty, with no last allowed day. */
const dayField = (section: Locator) => section.getByRole("textbox", { name: "Дата завершення" }).first();
const monthField = (section: Locator) =>
  section.getByRole("button", { name: /^Місяць разового платежу/ }).first();
const dayCell = (page: Page, iso: string) => page.getByRole("dialog").locator(`[data-day="${iso}"]`);
const monthCell = (page: Page, month: string) => page.getByRole("dialog").locator(`[data-month="${month}"]`);

for (const design of ["v1", "v2"] as const) {
  test(`CMP-02@ds FR 7 (${design}): Alt+↓ moves the focus into the days; arrows, PageDown, PageUp and Enter work`, async ({
    page,
  }) => {
    const field = dayField(await dateSection(page, design));
    await field.focus();
    await page.keyboard.press("Alt+ArrowDown");
    await expect(dayCell(page, "2026-11-02")).toBeFocused();
    for (const [key, day] of [
      ["ArrowRight", "2026-11-03"],
      ["ArrowDown", "2026-11-10"],
      ["ArrowLeft", "2026-11-09"],
      ["ArrowUp", "2026-11-02"],
      ["PageDown", "2026-12-02"],
      ["PageUp", "2026-11-02"],
      ["ArrowRight", "2026-11-03"],
    ] as const) {
      await page.keyboard.press(key);
      await expect(dayCell(page, day)).toBeFocused();
    }
    await page.keyboard.press("Enter");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(field).toBeFocused();
    await expect(field).toHaveValue(/^3 /);
  });

  test(`CMP-02@ds FR 7 (${design}): Esc closes the calendar and gives the focus back to the field; ↓ returns to the grid`, async ({
    page,
  }) => {
    const field = dayField(await dateSection(page, design));
    await field.focus();
    await page.keyboard.press("Alt+ArrowDown");
    await expect(dayCell(page, "2026-11-02")).toBeFocused();
    // Back to the field by Shift+Tab (past the two arrows and the month title), then ↓ enters the open grid again.
    for (let i = 0; i < 4; i++) await page.keyboard.press("Shift+Tab");
    await expect(field).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(dayCell(page, "2026-11-02")).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(field).toBeFocused();
  });

  test(`CMP-02@ds FR 7 (${design}): a press leaves the focus in the field, typing works, ↓ enters the grid`, async ({
    page,
  }) => {
    const section = await dateSection(page, design);
    const field = dayField(section);
    await field.click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await expect(field).toBeFocused();
    await page.keyboard.type("05122026");
    await expect(field).toHaveValue("05.12.2026");
    await expect(field).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(dayCell(page, "2026-12-05")).toBeFocused();

    // v1: the chevron opens the calendar with a press and the focus does not go into the grid, not even after «›».
    if (design === "v1") {
      await page.keyboard.press("Escape");
      await field.locator("xpath=..").getByRole("button", { name: "Відкрити календар" }).click();
      await expect(page.getByRole("dialog")).toBeVisible();
      await page.getByRole("button", { name: "Наступний місяць" }).click();
      await expect(page.getByRole("dialog").locator(":focus")).toHaveCount(0);
    }
  });

  test(`CMP-02@ds FR 7 (${design}): the month field takes the focus into the months after Enter and Alt+↓`, async ({
    page,
  }) => {
    const field = monthField(await dateSection(page, design));
    await field.focus();
    await page.keyboard.press("Enter");
    await expect(monthCell(page, "2027-03")).toBeFocused();
    await page.keyboard.press("ArrowRight");
    await expect(monthCell(page, "2027-04")).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(field).toBeFocused();
    await expect(page.getByRole("dialog")).toHaveCount(0);

    await page.keyboard.press("Alt+ArrowDown");
    await expect(monthCell(page, "2027-03")).toBeFocused();
    await page.keyboard.press("PageDown");
    await expect(monthCell(page, "2028-03")).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(field).toBeFocused();
    await expect(field).toContainText("2028");
  });

  test(`CMP-02@ds FR 7 (${design}): a press on the month field leaves the focus on it`, async ({ page }) => {
    const field = monthField(await dateSection(page, design));
    await field.click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await expect(field).toBeFocused();
  });

  test(`CMP-02@ds FR 7 (${design}): after a press Tab enters the grid; arrows, PageDown and Esc work there`, async ({
    page,
  }) => {
    const section = await dateSection(page, design);
    const month = monthField(section);
    await month.click();
    for (let i = 0; i < 3; i++) await page.keyboard.press("Tab");
    await expect(monthCell(page, "2027-03")).toBeFocused();
    await page.keyboard.press("ArrowRight");
    await expect(monthCell(page, "2027-04")).toBeFocused();
    await page.keyboard.press("PageDown");
    await expect(monthCell(page, "2028-04")).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(month).toBeFocused();

    const field = dayField(section);
    await field.click();
    for (let i = 0; i < 4; i++) await page.keyboard.press("Tab");
    await expect(dayCell(page, "2026-11-02")).toBeFocused();
    await page.keyboard.press("PageDown");
    await expect(dayCell(page, "2026-12-02")).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(field).toBeFocused();
  });

  test(`CMP-02@ds FR 7 (${design}): a date typed after Shift+Tab from the grid leaves the focus in the field`, async ({
    page,
  }) => {
    const field = dayField(await dateSection(page, design));
    await field.focus();
    await page.keyboard.press("Alt+ArrowDown");
    await expect(dayCell(page, "2026-11-02")).toBeFocused();
    for (let i = 0; i < 4; i++) await page.keyboard.press("Shift+Tab");
    await page.keyboard.type("05122026");
    await expect(dayCell(page, "2026-12-05")).toBeVisible();
    await expect(field).toBeFocused();
  });
}
