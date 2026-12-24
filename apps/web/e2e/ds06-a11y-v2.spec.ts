import { appendFileSync, readFileSync } from "node:fs";
import type { Page } from "@playwright/test";
import {
  accountPath,
  AUTH_PATHS,
  CHILDREN,
  GALLERY_TOKENS_PATH,
  IMPORT_WIZARD_PATH,
  PROFILE_PATH,
  SECTIONS,
  SETTINGS_PATH,
  SPACE_SETTINGS_PATH,
  transactionPath,
} from "../src/routing/routes.ts";
import {
  compare,
  findingKeys,
  measure,
  OWNER,
  pageKey,
  runAxe,
  settle,
  stablePath,
  THEMES,
  v2Url,
  type Baseline,
  type Theme,
} from "./a11y-v2.ts";
import { expect, h1, test } from "./fixtures.ts";
import { dayOf, eur, monthOf, shiftMonth, World, worldToday } from "./world.ts";

/**
 * Release ds, row E2: every built route in design v2, light and dark theme, 1280 px, in the states «з даними» and
 * «порожній» (DS-06@ds AC2), plus the screens before sign-in: axe-core WCAG 2.2 AA serious and critical, text
 * 4.5 : 1 and interface elements 3 : 1 (NFR-08@ds FR 3), the same checks in both themes (DS-11@ds FR 10).
 * What v2 still fails is listed in a11y-v2-baseline.json with the row that fixes it (the C rows own the component
 * styles); the list only shrinks. `WS_A11Y_FOUND=<file>` appends every page's findings as JSON lines (to rewrite
 * the baseline after a fix). Design v1 is not opened here: it does not change.
 */
const BASELINE: Baseline = JSON.parse(
  readFileSync(new URL("./a11y-v2-baseline.json", import.meta.url), "utf8"),
) as Baseline;

const NOT_FOUND = "/no-such-page";
/** The routes of a signed-in person, from the app's own table (a new route is checked without editing this file). */
const SIGNED_IN: readonly string[] = [
  // «Ще» links to pages that live elsewhere («Імпорт», «Правила», «Налаштування»): one test per route.
  ...new Set([
    "/",
    ...SECTIONS.flatMap((s) => s.pages.map((p) => p.path)),
    ...CHILDREN.map((c) => c.path),
    SETTINGS_PATH,
    PROFILE_PATH,
    SPACE_SETTINGS_PATH,
    IMPORT_WIZARD_PATH,
  ]),
];
/** No session needed: the screens before sign-in, the gallery and «Сторінку не знайдено». */
const SIGNED_OUT: readonly string[] = [
  ...Object.keys(AUTH_PATHS).filter((p) => p !== "/signup/check-email"),
  GALLERY_TOKENS_PATH,
  NOT_FOUND,
];
/** The detail routes that exist only with data (their ids are the seeded ones; the key names the pattern). */
const DETAIL = { account: "/money/accounts/:id", transaction: "/money/transactions/:id" } as const;

async function verdict(page: Page, key: string): Promise<void> {
  const found = await measure(page);
  if (process.env["WS_A11Y_FOUND"])
    appendFileSync(process.env["WS_A11Y_FOUND"], JSON.stringify({ page: key, keys: found.keys }) + "\n");
  const { added, stale } = compare(found.keys, BASELINE[key]);
  expect(
    added,
    `New accessibility findings on ${key} (fix them; the baseline never grows):\n${found.detail}`,
  ).toEqual([]);
  expect(
    stale,
    `Fixed on ${key} but still in a11y-v2-baseline.json (remove these lines; the baseline only shrinks):\n${stale.join("\n")}`,
  ).toEqual([]);
}

async function openIn(page: Page, path: string, theme: Theme): Promise<void> {
  // The manual choice of DS-11 (theme-init.js applies it before the first paint); a fresh document every time.
  await page.evaluate((t) => localStorage.setItem("ws-theme", t), theme);
  await page.goto("about:blank");
  await page.goto(v2Url(path));
  await expect(h1(page).first()).toBeVisible();
  await settle(page, theme);
}

test.describe("E2 check itself", () => {
  test("DS-06@ds AC2: axe reports a serious or critical violation of the WCAG 2.2 AA sets and passes a clean page", async ({
    page,
  }) => {
    await page.setContent(`<!doctype html><html lang="uk"><head><title>t</title></head><body><main>
      <h1>Перевірка</h1><button id="nameless"></button><img src="data:image/gif;base64,R0lGODlhAQABAAAAACw=">
      <p style="color:silver;background:white">Блідий текст</p></main></body></html>`);
    const rules = (await runAxe(page)).map((v) => v.rule).sort();
    expect(rules).toEqual(["button-name", "color-contrast", "image-alt"]);
    await page.setContent(`<!doctype html><html lang="uk"><head><title>t</title></head><body><main>
      <h1>Перевірка</h1><button>Зберегти</button><p style="color:black;background:white">Текст</p>
      <span data-contrast-kind="ui" style="color:gray;background:white">Aa</span></main></body></html>`);
    // The gallery's swatch of a non-text pair (3 : 1, contrast.ts) is not judged as text by axe.
    expect(await runAxe(page)).toEqual([]);
  });

  test("NFR-08@ds FR 3: a faint control and faint text become stable keys; generated ids are dropped", () => {
    const keys = findingKeys(
      [{ rule: "color-contrast", impact: "serious", help: "", targets: ["#a"] }],
      [
        {
          kind: "ui",
          element: "main > input#«r3».ws-field",
          text: "",
          ratio: 1.5,
          required: 3,
          foreground: "",
          background: "",
        },
        {
          kind: "text",
          element: "main > p#total",
          text: "x",
          ratio: 2,
          required: 4.5,
          foreground: "",
          background: "",
        },
      ],
    );
    expect(keys).toEqual([
      "axe|color-contrast|#a",
      "contrast|text|main > p#total",
      "contrast|ui|main > input.ws-field",
    ]);
    expect(stablePath("div#:r12: > span")).toBe("div > span");
    expect(stablePath("#ws-date_r_kd_-control")).toBe("#ws-date-control");
    // A listed rule broken by another element is a new finding, not the listed one.
    const listed = { "axe|aria-allowed-attr|#ws-date-control": "дефект" };
    const found = findingKeys(
      [
        {
          rule: "aria-allowed-attr",
          impact: "critical",
          help: "",
          targets: ["#ws-date_r_kd_-control", "h1"],
        },
      ],
      [],
    );
    expect(compare(found, listed)).toEqual({ added: ["axe|aria-allowed-attr|h1"], stale: [] });
  });

  test("NFR-08@ds FR 3: the value of a disabled field is held to 4.5 : 1, its WCAG exemption does not apply", async ({
    page,
  }) => {
    await page.setContent(`<!doctype html><html lang="uk"><head><title>t</title></head><body><main>
      <h1>Перевірка</h1><label>Валюта <input disabled value="EUR" style="color:silver;background:white"></label>
      </main></body></html>`);
    expect((await measure(page)).keys).toContain("contrast|text|main > label > input");
  });

  test("DS-06@ds AC2: a new finding fails, a listed one that is gone fails too, so the baseline only shrinks", () => {
    expect(compare(["axe|a"], { "axe|a": "C3a" })).toEqual({ added: [], stale: [] });
    expect(compare(["axe|a", "axe|b"], { "axe|a": "C3a" })).toEqual({ added: ["axe|b"], stale: [] });
    expect(compare([], { "axe|a": "C3a" })).toEqual({ added: [], stale: ["axe|a"] });
  });

  test("DS-11@ds FR 10: the baseline names known pages in both themes, sorted, each finding with its owning row", () => {
    const routes = [...SIGNED_IN, ...SIGNED_OUT, ...Object.values(DETAIL)];
    for (const [key, findings] of Object.entries(BASELINE)) {
      const [state, theme, route] = key.split("|");
      expect(["з даними", "порожній", "без сесії"], key).toContain(state);
      expect(THEMES, key).toContain(theme);
      expect(routes, key).toContain(route);
      expect(Object.keys(findings), key).toEqual(Object.keys(findings).sort());
      for (const [finding, owner] of Object.entries(findings)) {
        expect(finding, key).toMatch(/^(axe\|[a-z0-9-]+\|.+|contrast\|(text|ui|unmeasurable)\|.+)$/);
        expect(owner, `${key} ${finding}`).toMatch(OWNER);
      }
    }
    expect(Object.keys(BASELINE)).toEqual(Object.keys(BASELINE).sort());
  });
});

test.describe("DS-06@ds AC2: screens before sign-in, gallery, not found", () => {
  for (const theme of THEMES)
    for (const path of SIGNED_OUT)
      test(`DS-06@ds AC2, NFR-08@ds FR 3, DS-11@ds FR 10: без сесії, ${theme}, ${path}`, async ({ page }) => {
        await page.goto(v2Url("/login"));
        await openIn(page, path, theme);
        await verdict(page, pageKey("без сесії", theme, path));
      });
});

for (const state of ["порожній", "з даними"] as const) {
  test.describe(`DS-06@ds AC2: every route of a signed-in person, state «${state}»`, () => {
    let world: World;
    const ids = { account: "", transaction: "" };
    /** 401 answers of `/v1/` since sign-in: a lost session leaves error screens that would pass the check (#2355). */
    const unauthorized: string[] = [];
    const sessionKept = () =>
      expect(
        unauthorized.splice(0),
        "The page got 401 from /v1/ after sign-in: the session is lost, so the screen checked is not the real one",
      ).toEqual([]);

    test.beforeAll(async ({ browser }) => {
      test.setTimeout(180_000);
      world = await World.create(browser);
      world.page.on("response", (r) => {
        const { pathname } = new URL(r.url());
        if (r.status() === 401 && pathname.startsWith("/v1/"))
          unauthorized.push(`${r.request().method()} ${pathname}`);
      });
      if (state === "порожній") return;
      // A small synthetic household: two accounts, a month of income and spending, a budget, a goal, a regular payment.
      const today = worldToday();
      const month = monthOf(today);
      const current = await world.account({
        kind: "current",
        name: "Поточний",
        balance: eur("3200.00"),
        balanceDate: dayOf(shiftMonth(month, -1), 1),
      });
      const savings = await world.account({
        kind: "savings",
        name: "Накопичення",
        balance: eur("6000.00"),
        balanceDate: dayOf(shiftMonth(month, -1), 1),
      });
      await world.transaction(current, "2400.00", dayOf(month, 1), "Зарплата");
      ids.transaction = await world.transaction(current, "-84.30", dayOf(month, 1), "Продукти");
      await world.transaction(current, "-12.50", dayOf(month, 1), "Кафе і ресторани");
      await world.transaction(current, "-40.00", dayOf(month, 1), null, "Синтетичний магазин");
      await world.api("POST", "/v1/budget", {
        firstPeriod: month,
        incomePlan: eur("2400.00"),
        limits: [{ categoryId: await world.categoryId("Продукти"), amount: eur("400.00") }],
      });
      await world.api("POST", "/v1/goals", {
        template: "travel",
        name: "Відпустка",
        target: eur("4000.00"),
        targetDate: `${Number(month.slice(0, 4)) + 1}-07-01`,
        part: { kind: "envelope", accountId: savings, startAmount: "1000.00" },
      });
      await world.api("POST", "/v1/recurring/payments", {
        type: "expense",
        frequency: "month",
        name: "Синтетична оренда",
        amount: eur("700.00"),
        anchorDate: today,
      });
      ids.account = current;
    });
    test.afterAll(async () => {
      await world?.close();
    });

    const routes: { path: string; key: string }[] = SIGNED_IN.map((p) => ({ path: p, key: p }));
    for (const theme of THEMES) {
      for (const r of routes)
        test(`DS-06@ds AC2, NFR-08@ds FR 3, DS-11@ds FR 10: ${state}, ${theme}, ${r.key}`, async () => {
          await openIn(world.page, r.path, theme);
          sessionKept();
          await verdict(world.page, pageKey(state, theme, r.key));
        });
      if (state === "з даними")
        for (const [kind, key] of Object.entries(DETAIL) as [keyof typeof DETAIL, string][])
          test(`DS-06@ds AC2, NFR-08@ds FR 3, DS-11@ds FR 10: ${state}, ${theme}, ${key}`, async () => {
            const path = kind === "account" ? accountPath(ids.account) : transactionPath(ids.transaction);
            await openIn(world.page, path, theme);
            sessionKept();
            await verdict(world.page, pageKey(state, theme, key));
          });
    }
  });
}
