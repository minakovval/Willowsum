import { expect, test } from "./fixtures.ts";
import type { Locator, Page, Route } from "@playwright/test";

/**
 * The pinned action bar (DS-14@accounts FR 12, SCR-02 «Майстер») in a real browser on a long step «Рахунки» of 25 synthetic
 * accounts, answered in the browser: at 1280 and 390 px the primary action is on screen at once, the last row is
 * clear at the end, a focused element never goes under the bar, a low window does not pin it and a toast stands above
 * it. The screenshots go to `WS_SHOT` (a folder) or `test-results/`.
 */
const BATCH = "00000000-0000-4000-8000-0000000000b1";
const F1 = "00000000-0000-4000-8000-0000000000f1";

const batch = {
  id: BATCH,
  name: null,
  state: "parsed",
  version: 3,
  createdAt: "2026-11-02T09:00:00Z",
  lastActionAt: "2026-11-02T09:14:00Z",
  applying: false,
  rollbackUntil: null,
  files: { accepted: 1, rejected: 0 },
  fileList: [],
};
const LONG =
  "Дуже довга назва рахунку з файлу синтетичної родини зі словом БезЖодногоПропускуІБезПробілівУНазві";
const accounts = Array.from({ length: 25 }, (_, i) => ({
  parts: [{ fileId: F1, key: `a${i}` }],
  name: i === 24 ? LONG : `Синтетичний рахунок ${i + 1}`,
  source: "column",
  currency: "UAH",
  period: { from: "2023-01-10", to: "2025-11-20" },
  rowCount: 1000 - i,
  decision: null,
  accountId: null,
  into: null,
  awaitsConfirmation: false,
  balances: [],
  suggestedBalance: null,
  mergedRows: 0,
  mergedFrom: [],
  reissuedOf: [],
  balanceMissing: false,
}));

async function open(page: Page) {
  await page.route("**/v1/**", (route: Route) => {
    const path = new URL(route.request().url()).pathname;
    const send = (body: unknown) =>
      route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) });
    if (path === `/v1/import/batches/${BATCH}/accounts`) return send({ accounts });
    if (path === `/v1/import/batches/${BATCH}/transactions`)
      return send({ items: [], nextCursor: null, count: 170, from: "2026-10-01", to: "2026-10-30" });
    if (path === `/v1/import/batches/${BATCH}/pairs`) return send({ items: [], more: false });
    if (path === `/v1/import/batches/${BATCH}/parse`) return send({ files: [] });
    if (path === `/v1/import/batches/${BATCH}`) return send(batch);
    if (path === "/v1/accounts") return send({ items: [], nextCursor: null });
    if (path === "/v1/me/permissions") return send({ permissions: ["accounts.create"] });
    if (path === "/v1/space")
      return send({ name: "Дім", dataRegion: "eu", reportingCurrency: "EUR", timeZone: "Europe/Kyiv" });
    return send({});
  });
  await page.goto(`/?design=v2#/import/${BATCH}/accounts`);
  await expect(page.getByRole("combobox", { name: /Що зробити з рахунком/ })).toHaveCount(25);
}

const box = async (locator: Locator) => (await locator.boundingBox())!;
const bar = (page: Page) => page.locator(".ws-action-bar");
const primary = (page: Page) => page.getByRole("button", { name: /^Далі: / });
const toEnd = (page: Page) => page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
const shot = (name: string) => `${process.env["WS_SHOT"] ?? "test-results"}/action-bar-${name}.png`;

for (const [width, height] of [
  [1280, 800],
  [390, 844],
] as const) {
  test.describe(`${width}x${height}`, () => {
    test.use({ viewport: { width, height } });

    test(`DS-14@accounts AC10: at ${width} px the primary action is on screen at once and the last row is clear at the end`, async ({
      page,
    }) => {
      await open(page);
      await expect(primary(page)).toBeInViewport({ ratio: 1 });
      expect((await box(bar(page))).y + (await box(bar(page))).height).toBeCloseTo(height, 0);
      await page.screenshot({ path: shot(`${width}-top`) });
      await toEnd(page);
      const last = page.getByRole("combobox", { name: /Що зробити з рахунком/ }).last();
      const note = await box(page.getByText(/Перекази між цими рахунками/));
      expect((await box(last)).y).toBeLessThan(note.y);
      expect(note.y + note.height).toBeLessThanOrEqual((await box(bar(page))).y);
      await page.screenshot({ path: shot(`${width}-end`) });
    });

    test(`DS-14@accounts AC11: at ${width} px an element focused by Tab near the bottom edge is not under the bar`, async ({
      page,
    }) => {
      await open(page);
      await page
        .getByRole("combobox", { name: /Що зробити з рахунком/ })
        .first()
        .focus();
      // Far enough to walk several rows past the bottom edge.
      for (let i = 0; i < 24; i += 1) {
        await page.keyboard.press("Tab");
        const focused = await box(page.locator(":focus"));
        expect(focused.y + focused.height, `Tab ${i + 1}`).toBeLessThanOrEqual((await box(bar(page))).y);
      }
    });

    test(`DS-14@accounts AC13: at ${width} px a toast stands above the bar, pinned and at the end`, async ({
      page,
    }) => {
      await open(page);
      // No action of this step raises a toast: the shared stylesheet is checked on the toast's own markup.
      await page.evaluate(() => {
        const stack = document.createElement("div");
        stack.className = "ws-toast-stack";
        stack.innerHTML = '<div class="ws-toast"><span class="ws-toast-text">Збережено</span></div>';
        document.body.append(stack);
      });
      const toast = page.locator(".ws-toast");
      for (const scrolled of [false, true]) {
        if (scrolled) await toEnd(page);
        await expect
          .poll(async () => (await box(toast)).y + (await box(toast)).height - (await box(bar(page))).y)
          .toBeLessThanOrEqual(0);
      }
    });
  });
}

test.describe("a narrow window", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("SCR-02 «Майстер»: at 390 px the bar is at most 100 px — the status line, then «Назад» and the next step in one row, read in the same order as before", async ({
    page,
  }) => {
    await open(page);
    expect((await box(bar(page))).height).toBeLessThanOrEqual(100);
    const status = await box(page.locator(".ws-wizard-bar-status"));
    const back = page.getByRole("button", { name: "Назад", exact: true });
    expect((await box(back)).y).toBeGreaterThanOrEqual(status.y + status.height);
    expect((await box(back)).y).toBeCloseTo((await box(primary(page))).y, 0);
    expect((await box(back)).x).toBeLessThan((await box(primary(page))).x);
    await back.focus();
    await page.keyboard.press("Tab");
    await expect(primary(page)).toBeFocused();
  });
});

test.describe("a low window", () => {
  test.use({ viewport: { width: 1280, height: 300 } });

  test("DS-14@accounts AC12: in a window lower than 320 px the bar is not pinned", async ({ page }) => {
    await open(page);
    await expect(bar(page)).toHaveCSS("position", "static");
    await expect(primary(page)).not.toBeInViewport();
  });
});

/**
 * «Результат» — «Готово»: the same bar with links and a status line (`WizardBarFrame`). The list is long by 30 synthetic
 * files with a button «файл помилок» each: the history cannot be read, so every accepted file of the batch gets one.
 */
const FILES = Array.from({ length: 30 }, (_, i) => ({
  id: `00000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`,
  position: i + 1,
  fileName: `vyhadanyi-fail-${i + 1}.csv`,
  status: "accepted",
  format: "csv",
  sizeBytes: 1000,
  rejectionCode: null,
  rejectionDetail: null,
  createdAt: "2026-11-02T09:00:00Z",
}));
const applied = {
  ...batch,
  state: "applied",
  rollbackUntil: "2099-01-01T00:00:00Z",
  files: { accepted: FILES.length, rejected: 0 },
  fileList: FILES,
};
const result = {
  batch: applied,
  result: {
    counts: {
      import: 170,
      repeat: 0,
      merge: 0,
      "possible-duplicate": 0,
      replace: 0,
      duplicate: 0,
      "already-imported": 0,
    },
  },
  appliedAt: "2026-11-02T11:00:00Z",
  followUp: { cardPaymentTransfers: 0, transferProposals: { count: 0, more: false }, uncategorized: 9 },
};

const SIDE = {
  accounts: { keep: [], remove: [] },
  categories: { keep: [], remove: [] },
  groups: { keep: [], remove: [] },
  wallets: { keep: [], remove: [] },
};
const rollback = {
  transactions: 170,
  changed: 0,
  transfers: 0,
  skippedLater: 0,
  pairs: 0,
  removal: { keepChanged: SIDE, all: SIDE },
};

async function openDone(page: Page) {
  await page.route("**/v1/**", (route: Route) => {
    const path = new URL(route.request().url()).pathname;
    const send = (body: unknown, status = 200) =>
      route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
    if (path === `/v1/import/batches/${BATCH}`) return send(applied);
    if (path === `/v1/import/batches/${BATCH}/result`) return send(result);
    if (path === `/v1/import/batches/${BATCH}/rollback`) return send({ batch: applied, rollback });
    if (path === `/v1/import/batches/${BATCH}/created-accounts`) return send({ accounts: [] });
    if (path === `/v1/import/batches/${BATCH}/created-categories`) return send({ categories: [] });
    if (path === `/v1/import/batches/${BATCH}/transactions`)
      return send({ items: [], nextCursor: null, count: 170, from: "2026-10-01", to: "2026-10-30" });
    if (path === `/v1/import/batches/${BATCH}/pairs`) return send({ items: [], more: false });
    if (path === `/v1/import/batches/${BATCH}/parse`) return send({ files: [] });
    if (path === "/v1/category-rule-derivations") return send({ items: [] });
    if (path === "/v1/import/history") return send({}, 500);
    if (path === "/v1/duplicate-proposals") return send({ count: 0, items: [] });
    if (path === "/v1/accounts") return send({ items: [], nextCursor: null });
    if (path === "/v1/me/permissions") return send({ permissions: ["accounts.create"] });
    if (path === "/v1/space")
      return send({ name: "Дім", dataRegion: "eu", reportingCurrency: "EUR", timeZone: "Europe/Kyiv" });
    // The row of steps reads more of the batch; refused, as during the apply, it keeps the steps as passed.
    if (path.startsWith("/v1/import/")) return send({}, 404);
    return send({});
  });
  await page.goto(`/?design=v2#/import/${BATCH}/result`);
  // Five files are listed at once; the rest open on request, and the page goes back to its start.
  await page.getByRole("button", { name: "Показати всі (30)" }).click();
  await expect(page.getByRole("button", { name: /^Завантажити файл помилок/ })).toHaveCount(30);
  await page.evaluate(() => window.scrollTo(0, 0));
}

test.describe("«Готово», 1280x800", () => {
  const next = (page: Page) => page.getByRole("button", { name: /^Далі: / });

  test("DS-14@accounts AC10: «Готово» shows its buttons at once and the last row is clear at the end", async ({
    page,
  }) => {
    await openDone(page);
    await expect(next(page)).toBeInViewport({ ratio: 1 });
    await page.screenshot({ path: shot("done-top") });
    await toEnd(page);
    const last = page.locator(".ws-action-bar").locator("xpath=preceding-sibling::*[1]");
    const end = await box(last);
    expect(end.y + end.height).toBeLessThanOrEqual((await box(bar(page))).y);
    await page.screenshot({ path: shot("done-end") });
  });

  test("DS-14@accounts AC11: on «Готово» an element focused by Tab near the bottom edge is not under the bar", async ({
    page,
  }) => {
    await openDone(page);
    const files = page.locator(".imp-result-errors button");
    await files.first().focus();
    for (let i = 0; i < 24; i += 1) {
      await page.keyboard.press("Tab");
      const focused = await box(page.locator(":focus"));
      expect(focused.y + focused.height, `Tab ${i + 1}`).toBeLessThanOrEqual((await box(bar(page))).y);
    }
  });
});
