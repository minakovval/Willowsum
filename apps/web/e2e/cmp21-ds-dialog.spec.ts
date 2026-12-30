import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./fixtures.ts";

/**
 * Release ds, CMP-21@ds: the geometry of the design v2 dialogs in a real browser at 1280 px, on the gallery's synthetic
 * cases. Lengths are compared with the token custom properties of the page, never with numbers written here.
 */
test.use({ viewport: { width: 1280, height: 720 } });

async function openCase(page: Page, name: string): Promise<Locator> {
  await page.goto("about:blank"); // a fresh page per case: a hash-only navigation would keep the open dialog
  await page.goto("/?design=v2#/gallery/tokens");
  const opener = page.locator(`button[data-case="${name}"]`);
  await opener.scrollIntoViewIfNeeded();
  await opener.click();
  const dialog = page.locator("dialog.ws-dialog[open]");
  await expect(dialog).toBeVisible();
  return dialog;
}

/** The dialog's box, its buttons (as they are drawn) and the tokens the requirement names, in px. */
function measure(dialog: Locator) {
  return dialog.evaluate((d) => {
    // A token's length as the browser resolves it (a custom property may hold `calc()`).
    const token = (name: string) => {
      const probe = document.createElement("div");
      probe.style.width = `var(--ws-${name})`;
      d.append(probe);
      const width = probe.getBoundingClientRect().width;
      probe.remove();
      return width;
    };
    const rect = (el: Element) => {
      const r = el.getBoundingClientRect();
      return { left: r.left, right: r.right, top: r.top, width: r.width, height: r.height };
    };
    const row = d.querySelector(".ws-dialog-actions")!;
    const close = d.querySelector(".ws-dialog-close");
    return {
      box: rect(d),
      row: rect(row),
      gapAbove:
        row.getBoundingClientRect().top -
        d.querySelector(".ws-dialog-body")!.lastElementChild!.getBoundingClientRect().bottom,
      line: getComputedStyle(d.querySelector(".ws-dialog-foot")!).borderTopWidth,
      layout: row.getAttribute("data-layout"),
      title: rect(d.querySelector(".ws-dialog-title")!),
      close: close ? rect(close) : null,
      buttons: [...row.querySelectorAll("button")].map((b) => ({
        name: b.textContent,
        ...rect(b),
        bordered: !getComputedStyle(b).borderTopColor.endsWith(", 0)"),
        wraps: b.scrollWidth > b.clientWidth + 1,
      })),
      token: {
        confirm: token("dialog-width-confirm"),
        width: token("dialog-width"),
        split: token("dialog-width-split"),
        wide: token("dialog-width-wide"),
        space3: token("space-3"),
        space5: token("space-5"),
        space6: token("space-6"),
        touchTarget: token("touch-target"),
      },
    };
  });
}

/** Sub-pixel layout: two edges are the same within half a pixel. */
const same = (a: number, b: number) => expect(Math.abs(a - b)).toBeLessThan(0.5);

test("CMP-21@ds AC1, AC6: a confirmation is `dialog-width-confirm` wide, left-aligned, its buttons at the right at their own width; «✕» is space-6", async ({
  page,
}) => {
  const m = await measure(await openCase(page, "delete"));
  same(m.box.width, m.token.confirm);
  same(m.title.left - m.box.left, m.token.space5);
  same(m.gapAbove, m.token.space5);
  expect(m.line).toBe("0px");
  const [cancel, remove] = m.buttons;
  same(m.box.right - remove!.right, m.token.space5);
  same(remove!.left - cancel!.right, m.token.space3);
  expect(cancel!.bordered).toBe(true);
  expect(cancel!.width).toBeLessThan(remove!.width);
  same(remove!.height, m.token.touchTarget);
  same(m.close!.width, m.token.space6);
  same(m.close!.height, m.token.space6);
});

test("CMP-21@ds AC6: «✕» takes presses in a 44 × 44 px square around its centre", async ({ page }) => {
  const dialog = await openCase(page, "delete");
  const hits = await dialog.locator(".ws-dialog-close").evaluate((close) => {
    const r = close.getBoundingClientRect();
    const half =
      Number(getComputedStyle(close).getPropertyValue("--ws-touch-target").replace("px", "")) / 2 - 1; // inside
    return [-half, half].flatMap((dx) =>
      [-half, half].map((dy) =>
        close.contains(document.elementFromPoint(r.left + r.width / 2 + dx, r.top + r.height / 2 + dy)),
      ),
    );
  });
  expect(hits).toEqual([true, true, true, true]);
});

test("CMP-21@ds AC10: «Зберегти зміни?» is 560 px with the quiet «Редагувати далі» at the left and two buttons at the right, in one row", async ({
  page,
}) => {
  const m = await measure(await openCase(page, "unsaved"));
  same(m.box.width, m.token.width);
  expect(m.layout).toBe("row");
  const [edit, discard, save] = m.buttons;
  expect([edit!.name, discard!.name, save!.name]).toEqual(["Редагувати далі", "Не зберігати", "Зберегти"]);
  same(edit!.left - m.box.left, m.token.space5);
  same(m.box.right - save!.right, m.token.space5);
  same(save!.left - discard!.right, m.token.space3);
  expect(discard!.left - edit!.right).toBeGreaterThan(m.token.space3);
  expect(edit!.bordered).toBe(false);
  expect(discard!.bordered).toBe(true);
  expect(new Set(m.buttons.map((b) => b.top)).size).toBe(1);
});

test("CMP-21@ds AC13, AC14: a form with two actions has bordered «Скасувати» next to the main one; with three, «Скасувати» is quiet at the left", async ({
  page,
}) => {
  const two = await measure(await openCase(page, "short"));
  same(two.box.width, two.token.width);
  const [cancel, submit] = two.buttons;
  expect(two.buttons).toHaveLength(2);
  expect(two.line).not.toBe("0px");
  expect(cancel!.bordered).toBe(true);
  same(submit!.left - cancel!.right, two.token.space3);
  same(two.box.right - submit!.right, two.token.space5);

  const three = await measure(await openCase(page, "form"));
  same(three.buttons[0]!.left - three.box.left, three.token.space5);
  expect(three.buttons[0]!.bordered).toBe(false);
});

test("CMP-21@ds AC15, EC2: labels that do not fit 560 px stack full width, the main action on top, none wraps", async ({
  page,
}) => {
  const m = await measure(await openCase(page, "column"));
  same(m.box.width, m.token.width);
  expect(m.layout).toBe("column");
  expect(m.buttons[0]!.name).toMatch(/^Імпортувати\s+всі\s+128\s+транзакцій$/);
  for (const b of m.buttons) {
    same(b.width, m.row.width);
    expect(b.wraps).toBe(false);
  }
});

test("CMP-21@ds FR 4: a label that grows after opening stacks the buttons inside the dialog, without page errors", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const dialog = await openCase(page, "delete");
  expect((await measure(dialog)).layout).toBe("row");
  await dialog
    .locator(".ws-dialog-action-label")
    .first()
    .evaluate((label) => (label.textContent = `${label.textContent} `.repeat(5).trim()));
  await expect(dialog.locator(".ws-dialog-actions")).toHaveAttribute("data-layout", "column");
  const m = await measure(dialog);
  for (const b of m.buttons) same(b.width, m.row.width);
  expect(errors).toEqual([]);
});

test("CMP-21@ds AC25: 640 px for the split, 900 px for the receipt size, 560 px for a form", async ({
  page,
}) => {
  for (const [name, key] of [
    ["split", "split"],
    ["wide", "wide"],
    ["form", "width"],
  ] as const) {
    const m = await measure(await openCase(page, name));
    same(m.box.width, m.token[key]);
  }
});

test("CMP-21@ds AC16, AC24, FR 8: «Нова ціль» in three steps is at most the window minus 96 px, keeps one height and bar position, and nothing scrolls", async ({
  page,
}) => {
  const dialog = await openCase(page, "form");
  await dialog.getByLabel(/^Назва/).fill("Відпустка");
  await dialog.getByLabel(/^Цільова сума/).fill("3000");
  await dialog.getByLabel(/^Бажана дата/).focus();
  const state = () =>
    dialog.evaluate((d) => {
      const body = d.querySelector<HTMLElement>(".ws-dialog-body")!;
      return {
        height: d.getBoundingClientRect().height,
        barTop: d.querySelector(".ws-dialog-actions")!.getBoundingClientRect().top,
        scrolls: body.scrollHeight > body.clientHeight + 0.5,
      };
    });
  const first = await state();
  expect(first.height).toBeLessThanOrEqual(720 - 2 * 48);
  expect(first.scrolls).toBe(false);
  for (const step of [2, 3]) {
    await dialog.getByRole("button", { name: "Далі" }).click();
    await expect(dialog.locator(`.ws-form-step[data-step="${step - 1}"]`)).not.toHaveAttribute("inert");
    expect(await state()).toEqual(first);
  }
});

test("CMP-21@ds FR 11: the dialog stands in the middle of the window and, with reduced motion, appears without sliding or scaling", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const dialog = await openCase(page, "delete");
  const m = await dialog.evaluate((d) => {
    const r = d.getBoundingClientRect();
    return {
      dx: r.left - (innerWidth - r.right),
      dy: r.top - (innerHeight - r.bottom),
      moving: d
        .getAnimations({ subtree: true })
        .flatMap((a) => (a.effect as KeyframeEffect).getKeyframes())
        .filter((k) => "transform" in k || "translate" in k || "scale" in k).length,
    };
  });
  same(m.dx, 0);
  same(m.dy, 0);
  expect(m.moving).toBe(0);
});
