import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures.ts";
import { expectFormStepsFit } from "./form-steps.ts";

/**
 * CMP-21@poc b) in a real browser on the smallest supported desktop window, 1280 × 720 px: the gallery's form
 * dialogs never scroll and are not taller than the window minus 2 × 48 px (624 px); a form split into steps keeps one
 * height on every step, so the action bar does not move. Synthetic values only.
 */
test.use({ viewport: { width: 1280, height: 720 } });

const LIMIT = 720 - 2 * 48;

async function box(page: Page) {
  return page.locator("dialog.ws-dialog[open]").evaluate((d) => {
    const body = d.querySelector<HTMLElement>(".ws-dialog-body")!;
    const bar = d.querySelector<HTMLElement>(".ws-dialog-actions")!;
    return {
      height: d.getBoundingClientRect().height,
      scrolls: body.scrollHeight > body.clientHeight + 0.5 || d.scrollHeight > d.clientHeight + 0.5,
      barTop: bar.getBoundingClientRect().top,
    };
  });
}

async function openCase(page: Page, name: string, design = "") {
  await page.goto(`/${design}#/gallery/tokens`);
  const opener = page.locator(`button[data-case="${name}"]`);
  await opener.scrollIntoViewIfNeeded();
  await opener.click();
  await expect(page.locator("dialog.ws-dialog[open]")).toBeVisible();
}

test("CMP-21@poc AC13, AC21: «Нова ціль» in three steps — at most 624 px, no scrolling, the same height and bar position on every step", async ({
  page,
}) => {
  await openCase(page, "form");
  const dialog = page.getByRole("dialog", { name: "Нова ціль" });
  await expect(dialog.getByRole("list", { name: "Кроки форми" }).locator("li")).toHaveCount(3);
  await dialog.getByLabel(/^Назва/).fill("Відпустка");
  await dialog.getByLabel(/^Цільова сума/).fill("3000");
  await dialog.getByLabel(/^Бажана дата/).focus();
  const first = await box(page);
  expect(first.height).toBeLessThanOrEqual(LIMIT);
  expect(first.scrolls).toBe(false);
  for (const step of [2, 3]) {
    await dialog.getByRole("button", { name: "Далі" }).click();
    await expect(dialog.locator(`.ws-form-step[data-step="${step - 1}"]`)).not.toHaveAttribute("inert");
    expect(await box(page)).toEqual(first);
  }
  await dialog.getByRole("button", { name: "Назад" }).click();
  expect(await box(page)).toEqual(first);
});

test("CMP-21@poc AC22: a group that would make a 700 px step is split into two steps, each at most 624 px; «Додатково» opened, nothing scrolls", async ({
  page,
}) => {
  await openCase(page, "form");
  const goal = page.getByRole("dialog", { name: "Нова ціль" });
  // «Внески» and «Додатково» of «Нова ціль» as one step would be taller than the window allows (about 710 px)…
  const m = await expectFormStepsFit(page);
  expect(m.steps).toHaveLength(3);
  const merged = m.chrome + m.steps[1]! + m.gap + m.steps[2]!;
  expect(merged).toBeGreaterThan(m.limit);
  // …so they are two steps, each within 624 px, and the dialog shows each of them without scrolling.
  expect(m.limit).toBe(624);
  await goal.getByLabel(/^Назва/).fill("Відпустка");
  await goal.getByLabel(/^Цільова сума/).fill("3000");
  for (let step = 0; step < 3; step++) {
    if (step > 0) await goal.getByRole("button", { name: "Далі" }).click();
    const shown = await box(page);
    expect(shown.height).toBeLessThanOrEqual(m.limit);
    expect(shown.scrolls).toBe(false);
  }

  // A form without steps with «Додатково» open fits as well. The typed values make Esc ask «Зберегти зміни?» (AC24).
  await page.keyboard.press("Escape");
  await page
    .getByRole("alertdialog", { name: "Зберегти зміни?" })
    .getByRole("button", { name: "Не зберігати" })
    .click();
  await expect(page.locator("dialog.ws-dialog[open]")).toHaveCount(0);
  await openCase(page, "short");
  const rule = page.getByRole("dialog", { name: "Правило категорії" });
  await expectFormStepsFit(page);
  await rule.getByRole("button", { name: "Додатково: нотатка" }).click();
  await expect(rule.getByLabel("Нотатка")).toBeVisible();
  const opened = await box(page);
  expect(opened.height).toBeLessThanOrEqual(m.limit);
  expect(opened.scrolls).toBe(false);
});

for (const design of ["v1", "v2"] as const) {
  test(`CMP-21@poc AC24 and CMP-21@poc AC27 (${design}): closing «Нова ціль» with typed values asks «Зберегти зміни?» in the same dialog; «Редагувати далі» keeps the values; a form left empty closes at once`, async ({
    page,
  }) => {
    await openCase(page, "form", `?design=${design}`);
    const goal = page.getByRole("dialog", { name: "Нова ціль" });
    await goal.getByRole("button", { name: "Скасувати" }).click();
    await expect(page.locator("dialog.ws-dialog[open]")).toHaveCount(0);

    await openCase(page, "form", `?design=${design}`);
    const form = page.getByRole("dialog", { name: "Нова ціль" });
    await form.getByLabel(/^Назва/).fill("Відпустка");
    await form.getByLabel(/^Цільова сума/).fill("3000");
    const before = await box(page);
    await page.keyboard.press("Escape");
    const question = page.getByRole("alertdialog", { name: "Зберегти зміни?" });
    await expect(question).toBeVisible();
    await expect(page.locator("dialog.ws-dialog[open]")).toHaveCount(1);
    const buttons = question.locator(".ws-dialog-action");
    await expect(buttons).toHaveText(["Редагувати далі", "Не зберігати", "Зберегти"]);
    const sizes = await buttons.evaluateAll((all) =>
      all.map((b) => Math.round(b.getBoundingClientRect().width)),
    );
    // Equal widths are the @poc look (design v1); v2 gives each button its own width (board DS14).
    if (design === "v1") expect(new Set(sizes).size).toBe(1);
    else expect(new Set(sizes).size).toBeGreaterThan(1);
    expect((await box(page)).height).toBeLessThanOrEqual(Math.max(before.height, 0) + 1);
    await question.getByRole("button", { name: "Редагувати далі" }).click();
    await expect(page.getByRole("dialog", { name: "Нова ціль" }).getByLabel(/^Назва/)).toHaveValue(
      "Відпустка",
    );
  });
}

test("CMP-21@poc AC24: the focus is never on <body> — on «Редагувати далі» when the question opens, on the first field of the form after «Редагувати далі»", async ({
  page,
}) => {
  const active = () =>
    page.evaluate(() => {
      const a = document.activeElement as HTMLElement | null;
      return {
        tag: a?.tagName ?? "none",
        text: a?.textContent?.trim() ?? "",
        inDialog: Boolean(a?.closest("dialog")),
      };
    });
  await openCase(page, "form");
  const goal = page.getByRole("dialog", { name: "Нова ціль" });
  await goal.getByLabel(/^Назва/).fill("Відпустка");
  await goal.getByLabel(/^Цільова сума/).fill("3000");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("alertdialog", { name: "Зберегти зміни?" })).toBeVisible();
  expect(await active()).toEqual({ tag: "BUTTON", text: "Редагувати далі", inDialog: true });
  await page.getByRole("button", { name: "Редагувати далі" }).click();
  await expect(page.getByRole("dialog", { name: "Нова ціль" })).toBeVisible();
  const after = await active();
  expect(after.tag).toBe("INPUT");
  expect(after.inDialog).toBe(true);
});
