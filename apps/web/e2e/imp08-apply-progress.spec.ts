import { expect, test } from "./fixtures.ts";
import type { Page, Route } from "@playwright/test";

/**
 * IMP-08@main-flows FR 13: the bar of the running write in a real browser. Every request is answered here, so nothing
 * depends on how fast a server writes. Invented batch and numbers; the screenshots go to `WS_SHOT` or `test-results/`.
 */
const BATCH = "00000000-0000-4000-8000-0000000000d1";
const PATH = `/v1/import/batches/${BATCH}`;
const batch = {
  id: BATCH,
  name: null,
  state: "parsed",
  version: 3,
  createdAt: "2026-11-02T09:00:00Z",
  lastActionAt: "2026-11-02T09:14:00Z",
  applying: false,
  rollbackUntil: null,
  files: { accepted: 0, rejected: 0 },
  fileList: [],
};
const applied = {
  batch: { ...batch, state: "applied" },
  result: { counts: { import: 1200 } },
  appliedAt: "2026-11-02T11:00:00Z",
  followUp: null,
};
const shot = (name: string) => `${process.env["WS_SHOT"] ?? "test-results"}/apply-progress-${name}.png`;

/** `read` — the batch as the next read finds it; the apply answers after `finish`. */
async function serve(page: Page) {
  let now: Record<string, unknown> = {};
  let finish: () => void = () => undefined;
  const answered = new Promise<void>((r) => (finish = r));
  let applies = 0;
  await page.route("**/v1/**", async (route: Route) => {
    const path = new URL(route.request().url()).pathname;
    const send = (body: unknown) =>
      route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) });
    if (path === `${PATH}/apply`) {
      applies += 1;
      await answered;
      return send({ ...applied, first: true });
    }
    if (path === PATH) return send({ ...batch, ...now });
    if (path === `${PATH}/result`) return send(applied);
    if (path === `${PATH}/rollback`) return send({ batch: applied.batch, rollback: null });
    if (path === "/v1/import/history") return send({ items: [], nextCursor: null });
    if (path === `${PATH}/readiness`) return send({ ready: true, refusals: [] });
    if (path === `${PATH}/created-accounts`) return send({ accounts: [] });
    if (path === `${PATH}/created-categories`) return send({ categories: [] });
    if (path === `${PATH}/error-rows`) return send({ rowCount: 0, files: [], accounts: [] });
    if (path === `${PATH}/transactions`)
      return send({ items: [], nextCursor: null, count: 0, from: null, to: null });
    if (path === `${PATH}/accounts`) return send({ accounts: [] });
    if (path === `${PATH}/pairs`) return send({ items: [], more: false });
    if (path === `${PATH}/parse`) return send({ files: [] });
    if (path === "/v1/duplicate-proposals") return send({ count: 0, items: [] });
    if (path === "/v1/accounts") return send({ items: [], nextCursor: null });
    if (path === "/v1/me/permissions") return send({ permissions: [] });
    if (path === "/v1/space")
      return send({ name: "Дім", dataRegion: "eu", reportingCurrency: "EUR", timeZone: "Europe/Kyiv" });
    return send({});
  });
  return {
    read: (state: string, over: Record<string, unknown>) => (now = { state, ...over }),
    finish: () => finish(),
    applies: () => applies,
  };
}
const writing = (done: number) => ({ applying: true, applyProgress: { done, rows: 1200 } });
const bar = (page: Page) => page.getByRole("progressbar", { name: "Застосовуємо імпорт" });

for (const [width, height] of [
  [1280, 800],
  [390, 844],
] as const) {
  test.describe(`${width}x${height}`, () => {
    test.use({ viewport: { width, height }, deviceScaleFactor: 2 });

    test(`IMP-08@main-flows FR 13: at ${width} px the bar fills as the reads answer and «Готово» opens by itself`, async ({
      page,
    }) => {
      const server = await serve(page);
      await page.goto(`/?design=v2#/import/${BATCH}/result`);
      await page.getByRole("button", { name: "Застосувати" }).click();
      await expect(bar(page)).not.toHaveAttribute("aria-valuenow");
      if (width === 1280) await page.screenshot({ path: shot("2-start-no-number"), animations: "disabled" });
      server.read("applied", writing(540));
      await expect(page.getByText(/Опрацьовано 540\sз 1\s200\sрядків/)).toBeVisible();
      await expect(bar(page)).toHaveAttribute("aria-valuenow", "540");
      await page.screenshot({ path: shot(width === 1280 ? "1-middle" : "4-narrow"), animations: "disabled" });
      server.read("applied", writing(1200));
      await expect(page.getByText(/Усі рядки опрацьовано, завершуємо імпорт/)).toBeVisible();
      if (width === 1280) await page.screenshot({ path: shot("3-finishing"), animations: "disabled" });
      server.finish();
      await expect(page.getByRole("heading", { name: /^Застосовано/ })).toBeVisible();
      expect(server.applies()).toBe(1);
    });
  });
}

test("IMP-08@main-flows FR 13: reloaded while the batch is being written — the same progress, no apply of its own", async ({
  page,
}) => {
  const server = await serve(page);
  server.read("applied", writing(300));
  await page.goto(`/?design=v2#/import/${BATCH}/result`);
  await expect(page.getByText(/Опрацьовано 300\sз 1\s200\sрядків/)).toBeVisible();
  await page.reload();
  await expect(page.getByText(/Опрацьовано 300\sз 1\s200\sрядків/)).toBeVisible();
  server.read("applied", {});
  await expect(page.getByRole("heading", { name: /^Застосовано/ })).toBeVisible();
  expect(server.applies()).toBe(0);
});
