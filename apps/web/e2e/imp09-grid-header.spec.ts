import { expect, test } from "./fixtures.ts";
import type { Page, Route } from "@playwright/test";

/**
 * IMP-09@main-flows FR 2 (owner acceptance of main-flows, «не видно заголовку»): «Оригінал» on «Правила розбору» in a
 * real browser — while the table is scrolled, each column keeps its letter, the file's name and its role list at the
 * top, none over another, and no data row shows through above. Answered in the browser with an invented file; the
 * screenshots go to `WS_SHOT` (a folder) or `test-results/`.
 */
const BATCH = "00000000-0000-4000-8000-0000000000b1";
const F1 = "00000000-0000-4000-8000-0000000000f1";
const BASE = `/v1/import/batches/${BATCH}`;
const NAMES = [
  "Дата",
  "Опис операції",
  "Сума",
  "Валюта",
  "Дуже довга вигадана назва колонки про залишок на кінець дня",
  "Категорія",
  "Нотатка",
  "Рахунок",
  "Мітки",
  "Джерело",
  "Одержувач",
  "Коментар",
];
const ROLES = [
  "date",
  "description",
  "amount",
  "currency",
  "ignore",
  "category",
  "note",
  "account",
  "tags",
  "ignore",
  "counterparty",
  "ignore",
];
const cells = (row: number) =>
  row === 1
    ? NAMES
    : NAMES.map((_, c) =>
        c === 0 ? `${String((row % 28) + 1).padStart(2, "0")}.03.2026` : `Клітинка ${row}.${c + 1}`,
      );

async function answer(page: Page) {
  await page.route("**/v1/**", (route: Route) => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    const send = (body: unknown) =>
      route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) });
    if (path === `${BASE}/files/${F1}/review/table`) {
      const from = Number(url.searchParams.get("from") ?? "1");
      return send({
        columns: NAMES.length,
        width: NAMES.length,
        from,
        sheet: null,
        sheets: [],
        totalRows: 120,
        rows: Array.from({ length: 50 }, (_, i) => ({ row: from + i, cells: cells(from + i) })),
      });
    }
    if (path === `${BASE}/files/${F1}/reparse/rows`)
      return send({
        from: 1,
        more: false,
        rowCount: 119,
        rows: [],
        states: { ok: 119, "needs-review": 0, "needs-clarification": 0, error: 0, excluded: 0 },
        columns: NAMES.map((header, i) => ({ column: i + 1, header, role: ROLES[i], part: null })),
        unread: { count: 0, examples: [] },
      });
    if (path === BASE)
      return send({
        id: BATCH,
        name: null,
        state: "parsed",
        version: 1,
        createdAt: "2026-11-02T10:00:00Z",
        lastActionAt: "2026-11-02T10:00:00Z",
        applying: false,
        rollbackUntil: null,
        files: { accepted: 1, rejected: 0 },
        fileList: [
          {
            id: F1,
            position: 1,
            fileName: "vyhadana-tablytsia.xlsx",
            status: "accepted",
            format: "xlsx",
            sizeBytes: 1000,
            rejectionCode: null,
            rejectionDetail: null,
            createdAt: "2026-11-02T10:00:00Z",
          },
        ],
      });
    if (path === `${BASE}/parse`)
      return send({
        batch: { id: BATCH, state: "parsed" },
        progress: { pending: 0, parsed: 1, failed: 0 },
        files: [
          {
            fileId: F1,
            position: 1,
            state: "parsed",
            refusal: null,
            recipe: null,
            accountId: null,
            engineVersion: "1",
            rowCount: 119,
            checks: null,
            history: null,
            previousFileId: null,
          },
        ],
      });
    if (path === "/v1/space")
      return send({ name: "Дім", dataRegion: "eu", reportingCurrency: "EUR", timeZone: "Europe/Kyiv" });
    return send({});
  });
}

/** The boxes of a column's three header parts and of the first data cell that is visible in the scroll box. */
const measure = (page: Page, column: number) =>
  page.evaluate((c) => {
    const box = (e: Element) => e.getBoundingClientRect();
    const scroll = document.querySelector(".imr-grid")!.closest(".imp-orig-scroll")!;
    const th = document.querySelectorAll(".imr-grid thead tr:first-child th")[c]!;
    const head = box(document.querySelector(".imr-grid thead")!);
    // What is painted at points of the header block: anything but the header there is a see-through strip.
    const through: string[] = [];
    const view = box(scroll);
    // Inside the box's rounded corners.
    for (let x = view.left + 12; x < view.left + scroll.clientWidth - 12; x += 40)
      for (let y = view.top + 2; y < head.bottom - 1; y += 3) {
        const hit = document.elementFromPoint(x, y);
        if (!hit?.closest(".imr-grid thead")) through.push(`${Math.round(x)}:${Math.round(y)}`);
      }
    return {
      view: { top: view.top, left: view.left },
      head: { top: head.top, bottom: head.bottom },
      letter: box(th.querySelector(".imr-col-letter")!).toJSON() as DOMRect,
      name: box(th.querySelector(".imr-col-name")!).toJSON() as DOMRect,
      select: box(
        document.querySelectorAll(".imr-grid thead .imr-role .ws-select-control")[c - 1]!,
      ).toJSON() as DOMRect,
      corner: box(document.querySelector(".imr-grid thead .imp-orig-corner")!).toJSON() as DOMRect,
      through,
    };
  }, column);

const shot = (name: string) => `${process.env["WS_SHOT"] ?? "test-results"}/imp09-grid-${name}.png`;

for (const width of [1280, 768]) {
  test(`IMP-09@main-flows FR 2: at ${width} px the letter, the file's name and the role list stay at the top of the scrolled table`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 800 });
    await answer(page);
    await page.goto(`/#/import/${BATCH}/rules/${F1}`);
    const region = page.getByRole("region", { name: "Таблиця файлу" });
    await expect(region.getByText("Клітинка 2.2")).toBeVisible();
    // The names come with the reading, after the rows.
    await expect(region.getByRole("columnheader", { name: /Опис операції/ })).toBeVisible();
    const scroll = (top: number, left: number) =>
      region.evaluate((e, to) => e.scrollTo(to[0]!, to[1]!), [left, top]);
    for (const [label, top, left, column] of [
      ["down", 600, 0, 2],
      ["sideways", 600, 500, 5],
    ] as const) {
      await region.scrollIntoViewIfNeeded();
      await scroll(top, left);
      const m = await measure(page, column);
      expect(Math.abs(m.head.top - m.view.top), `${label}: the header is at the top`).toBeLessThanOrEqual(2);
      expect(m.letter.bottom, `${label}: the letter is above the name`).toBeLessThanOrEqual(m.name.top + 0.5);
      expect(m.name.bottom, `${label}: the name is above the role list`).toBeLessThanOrEqual(
        m.select.top + 0.5,
      );
      expect(m.select.bottom, `${label}: the role list is whole`).toBeLessThanOrEqual(m.head.bottom + 0.5);
      expect(m.through, `${label}: no row shows through the header`).toEqual([]);
      if (left > 0)
        expect(Math.abs(m.corner.left - m.view.left), "the corner stays at the left").toBeLessThanOrEqual(2);
      await page.screenshot({ path: shot(`${label}-${width}`) });
    }

    // A row's mark focused from below the header is scrolled into the open, not left under it.
    const mark = region.getByRole("radio", { name: "Позначити рядок 3", exact: true });
    await scroll(600, 0);
    await mark.focus();
    const under = await mark.evaluate(
      (e) =>
        document.querySelector(".imr-grid thead")!.getBoundingClientRect().bottom -
        e.closest("th")!.getBoundingClientRect().top,
    );
    expect(under, "the focused row is below the header").toBeLessThanOrEqual(1);

    // The next page of rows: the same names, from the reading and not from the rows shown.
    await scroll(0, 0);
    await page.getByRole("button", { name: "Наступні рядки" }).click();
    await expect(region.getByText("Клітинка 51.2")).toBeVisible();
    await expect(region.getByRole("columnheader", { name: /Опис операції/ })).toBeVisible();
  });
}

test("IMP-06@main-flows FR 1: the role list shows the chosen part of the date whole", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await answer(page);
  await page.route(`**${BASE}/files/${F1}/reparse/rows`, (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        from: 1,
        more: false,
        rowCount: 119,
        rows: [],
        states: { ok: 119, "needs-review": 0, "needs-clarification": 0, error: 0, excluded: 0 },
        columns: ["day", "month", "year"].map((part, i) => ({
          column: i + 1,
          header: NAMES[i],
          role: "ignore",
          part,
        })),
        unread: { count: 0, examples: [] },
      }),
    }),
  );
  await page.goto(`/#/import/${BATCH}/rules/${F1}`);
  const select = page.getByRole("combobox", { name: "Роль колонки B" });
  await expect(select).toHaveValue("part-month");
  const cut = await select.evaluate((e) => {
    const s = e as HTMLSelectElement;
    const whole = s.cloneNode(false) as HTMLSelectElement;
    whole.append(s.options[s.selectedIndex]!.cloneNode(true));
    whole.style.cssText = "position:absolute;width:auto";
    s.parentElement!.append(whole);
    const short = whole.offsetWidth - s.offsetWidth;
    whole.remove();
    return short;
  });
  expect(cut, "pixels of the selected role that do not fit").toBeLessThanOrEqual(1);
  const over = await select.evaluate(
    (e) => e.getBoundingClientRect().right - e.closest("th, td")!.getBoundingClientRect().right,
  );
  expect(over, "pixels the role list runs out of its column").toBeLessThanOrEqual(0);
  await page.screenshot({ path: shot("part-1280") });
});

/**
 * DS-14@accounts FR 12, SCR-02 «Майстер»: the buttons of «Правила розбору» stand in the pinned action bar on a long
 * page (the table of this file, the panels and the preview), at 1280 × 800.
 */
test("DS-14@accounts AC10: «Правила розбору» shows its buttons at once, and at the end the last row is clear", async ({
  page,
}) => {
  await answer(page);
  await page.goto(`/?design=v2#/import/${BATCH}/rules/${F1}`);
  await expect(page.getByRole("columnheader", { name: /Опис операції/ })).toBeVisible();
  const bar = page.locator(".ws-action-bar");
  await expect(page.getByRole("button", { name: "Перевірити на всьому файлі" })).toBeInViewport({ ratio: 1 });
  await page.screenshot({ path: shot("bar-top") });
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  const last = (await bar.locator("xpath=preceding-sibling::*[1]").boundingBox())!;
  expect(last.y + last.height).toBeLessThanOrEqual((await bar.boundingBox())!.y);
  await page.screenshot({ path: shot("bar-end") });
});

test("DS-14@accounts AC11: on «Правила розбору» an element focused by Tab is not under the bar", async ({
  page,
}) => {
  await answer(page);
  await page.goto(`/?design=v2#/import/${BATCH}/rules/${F1}`);
  await expect(page.getByRole("columnheader", { name: /Опис операції/ })).toBeVisible();
  const bar = page.locator(".ws-action-bar");
  // From the table's own scroll box on: the fields of the panels below it, up to the bar's own buttons.
  await page.getByRole("region", { name: "Таблиця файлу" }).focus();
  let inside = false;
  for (let i = 0; i < 40 && !inside; i += 1) {
    await page.keyboard.press("Tab");
    const focused = page.locator(":focus");
    inside = await focused.evaluate((e) => e.closest(".ws-action-bar") !== null);
    if (inside) break;
    const box = (await focused.boundingBox())!;
    expect(box.y + box.height, `Tab ${i + 1}`).toBeLessThanOrEqual((await bar.boundingBox())!.y);
  }
  expect(inside, "Tab reaches the bar").toBe(true);
});

test("SCR-02 «Майстер»: at 390 px the bar of «Правила розбору» is two rows, «Скасувати» beside the first action", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await answer(page);
  await page.goto(`/?design=v2#/import/${BATCH}/rules/${F1}`);
  await expect(page.getByRole("columnheader", { name: /Опис операції/ })).toBeVisible();
  const bar = page.locator(".ws-action-bar");
  const box = async (name: string) => (await bar.getByText(name, { exact: true }).boundingBox())!;
  const [cancel, save, check] = [
    await box("Скасувати"),
    await box("Зберегти як шаблон"),
    await box("Перевірити на всьому файлі"),
  ];
  expect(Math.abs(cancel.y + cancel.height / 2 - (save.y + save.height / 2))).toBeLessThanOrEqual(2);
  expect(check.y).toBeGreaterThan(save.y);
  expect((await bar.boundingBox())!.height).toBeLessThanOrEqual(130);
});
