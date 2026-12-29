import { expect, test } from "./fixtures.ts";
import type { Page, Route } from "@playwright/test";

/**
 * G15 part 2 (release-main-flows) in a real browser at 1280 px: the step «Категорії» with long synthetic names, a
 * label that means a transfer, a similar one and new ones; then the same step after «Імпортувати без категорій»
 * (IMP-08@main-flows FR 9–11, AC35, AC38, AC40). Answered in the browser; the screenshots go to `WS_SHOT` (a folder) or
 * `test-results/`.
 */
test.use({ viewport: { width: 1280, height: 800 } });

const BATCH = "00000000-0000-4000-8000-0000000000b1";
const F1 = "00000000-0000-4000-8000-0000000000f1";
const G_FOOD = "00000000-0000-4000-8000-0000000000a1";
const G_SVC = "00000000-0000-4000-8000-0000000000a9";
const C_CAFE = "00000000-0000-4000-8000-0000000000c2";
const C_TRANSFER = "00000000-0000-4000-8000-0000000000c4";
const LONG = "Дуже довга назва категорії з файлу синтетичної родини БезЖодногоПропускуІБезПробілівУНазві";

const batch = {
  id: BATCH,
  name: null,
  state: "needs-review",
  version: 3,
  createdAt: "2026-11-02T10:00:00Z",
  lastActionAt: "2026-11-02T10:00:00Z",
  applying: false,
  rollbackUntil: null,
  files: { accepted: 1, rejected: 0 },
  fileList: [
    {
      id: F1,
      fileName: "Моно 2025.csv",
      status: "accepted",
      format: "csv",
      position: 0,
      rejectionCode: null,
      sizeBytes: 100,
      createdAt: "2026-11-02T10:00:00Z",
      rejectionDetail: null,
    },
  ],
};
const cat = (id: string, name: string, kind: string, systemKey: string | null) => ({
  id,
  name,
  kind,
  groupId: kind === "service" ? G_SVC : G_FOOD,
  color: "blue",
  icon: "tag",
  iconTone: "white",
  hidden: false,
  deletable: true,
  essential: null,
  renamed: false,
  systemKey,
});
const tree = {
  groups: [
    {
      id: G_FOOD,
      name: "Їжа",
      kind: "expense",
      renamed: false,
      systemKey: null,
      tone: "blue",
      categories: [cat(C_CAFE, "Кафе та ресторани", "expense", null)],
    },
    {
      id: G_SVC,
      name: "Службові",
      kind: "service",
      renamed: false,
      systemKey: "service",
      tone: "grey",
      categories: [cat(C_TRANSFER, "Переказ між рахунками", "service", "transfer")],
    },
  ],
};
const target = (id: string, name: string, groupName: string) => ({ categoryId: id, name, groupName });
const list = (mode: "carry" | "none") => ({
  applicable: true,
  version: 4,
  mode,
  summary: {
    transactions: 2840,
    withCategory: 2727,
    carried: mode === "none" ? 0 : 2727,
    withoutCategory: mode === "none" ? 2840 : 113,
    fileCategories: 21,
    spaceCategories: 30,
    existing: 19,
    newCategories: mode === "none" ? 0 : 2,
    newGroups: 1,
    transfers: 214,
  },
  unchanged: [
    { key: "інше", label: "Інше", count: 300, category: target(C_CAFE, "Кафе та ресторани", "Їжа") },
  ],
  items: [
    {
      key: "переказ",
      label: "Переказ",
      count: 214,
      status: "same",
      transfer: true,
      suggestion: { action: "map", category: target(C_TRANSFER, "Переказ між рахунками", "Службові") },
      decision: null,
      duplicate: null,
    },
    {
      key: "кафе",
      label: "Кафе і ресторани",
      count: 120,
      status: "similar",
      transfer: false,
      suggestion: { action: "map", category: target(C_CAFE, "Кафе та ресторани", "Їжа") },
      decision: null,
      duplicate: null,
    },
    {
      key: "довга",
      label: LONG,
      count: 60,
      status: "none",
      transfer: false,
      suggestion: { action: "create", name: LONG },
      decision: null,
      duplicate: null,
    },
  ],
});

async function answer(page: Page) {
  let mode: "carry" | "none" = "carry";
  await page.route("**/v1/**", (route: Route) => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    const send = (status: number, body: unknown) =>
      route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
    if (path === `/v1/import/batches/${BATCH}/decisions` && route.request().method() === "POST") {
      const sent = JSON.parse(route.request().postData() ?? "{}") as {
        decisions?: { kind: string; mode?: string }[];
      };
      for (const d of sent.decisions ?? [])
        if (d.kind === "file-categories") mode = d.mode as "carry" | "none";
      return send(200, { version: 5 });
    }
    if (path === `/v1/import/batches/${BATCH}/files/${F1}/categories`) return send(200, list(mode));
    // ENG-08@engine FR 16: the step reads the files first; none of them has to be read again.
    if (path === `/v1/import/batches/${BATCH}/parse`) return send(200, { batch, files: [] });
    if (path === "/v1/categories") return send(200, tree);
    if (path === `/v1/import/batches/${BATCH}`) return send(200, batch);
    if (path === "/v1/space")
      return send(200, { name: "Дім", dataRegion: "eu", reportingCurrency: "EUR", timeZone: "Europe/Kyiv" });
    return send(200, {});
  });
}

const shot = (name: string) => `${process.env["WS_SHOT"] ?? "test-results"}/g15-${name}-1280.png`;
const noSideways = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

test("IMP-08@main-flows AC38: the step «Категорії» lists the labels with counts, a transfer is marked, long names wrap", async ({
  page,
}) => {
  await answer(page);
  await page.goto(`/#/import/${BATCH}/categories`);
  await expect(page.getByRole("heading", { name: "Ваші категорії" })).toBeVisible();
  await expect(page.getByText("Перекази між рахунками не рахуються у витратах.")).toBeVisible();
  await expect(page.getByText(LONG).first()).toBeVisible();
  expect(await noSideways(page)).toBe(0);
  await page.screenshot({ path: shot("categories"), fullPage: true });
});

test("IMP-08@main-flows FR 11: «Імпортувати без категорій» turns the carrying off and the step says so", async ({
  page,
}) => {
  await answer(page);
  await page.goto(`/#/import/${BATCH}/categories`);
  await page.getByRole("button", { name: "Імпортувати без категорій" }).click();
  await expect(page.getByRole("button", { name: "Повернути перенесення" })).toBeVisible();
  expect(await noSideways(page)).toBe(0);
  await page.screenshot({ path: shot("categories-off"), fullPage: true });
});
