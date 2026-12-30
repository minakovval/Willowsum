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
 * 4.5 : 1 and interface elements 3 : 1 (NFR-08@ds FR 3), the same checks in both themes (DS-11@ds FR 10); in the light
 * theme also a 44 × 44 px hit area (DS-14@ds FR 7) and a tooltip on every icon-only button or link (targets.ts).
 * A PR that changes product code of apps/web or packages/ui runs this spec (tools/pr-rules/lib/e2e-select.mjs).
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
  const { added, stale } = compare(found.keys, BASELINE[key], found.borderline);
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

  /** The sizes of the pages below are the checker's input, not design values (the B1 guard of test literals). */
  const px = (n: number) => `${n}px`;
  const inPage = (body: string, style = "") =>
    `<!doctype html><html lang="uk"><head><title>t</title><style>
      body { margin: ${px(100)}; font: ${px(16)}/1.5 sans-serif } button { border: 0; padding: 0 }
      .small { position: relative; width: ${px(32)}; height: ${px(32)} }
      .wide::after { content: ""; position: absolute; inset: ${px(-6)} }
      ${style}</style></head><body><main><h1>Перевірка</h1>${body}</main></body></html>`;
  const measured = async (page: Page, body: string, style?: string) => {
    await page.setContent(inPage(body, style));
    const { keys, borderline } = await measure(page);
    return { keys: keys.filter((k) => /^(target|hint)\|/.test(k)), borderline };
  };
  const targetKeys = async (page: Page, body: string, style?: string) =>
    (await measured(page, body, style)).keys;

  test("DS-14@ds AC8: a 32 px button is too small, the same one with a 44 px ::after passes", async ({
    page,
  }) => {
    expect(await targetKeys(page, `<button class="small" id="a">Так</button>`)).toEqual([
      "target|main > button#a.small",
    ]);
    expect(await targetKeys(page, `<button class="small wide" id="a">Так</button>`)).toEqual([]);
    // Under the 42.4 square is a finding; between it and the 43.6 square only borderline.
    const sized = (side: number) =>
      `<button id="a" style="width:${px(side)};height:${px(side)}">Так</button>`;
    expect(await targetKeys(page, sized(43.5))).toEqual([]);
    expect(await targetKeys(page, sized(42))).toEqual(["target|main > button#a"]);
    const key = "target|main > button#a";
    expect(await measured(page, sized(42))).toEqual({ keys: [key], borderline: [] });
    expect(await measured(page, sized(43))).toEqual({ keys: [], borderline: [key] });
    expect(await measured(page, sized(43.8))).toEqual({ keys: [], borderline: [] });
    expect(await measured(page, sized(44))).toEqual({ keys: [], borderline: [] });
  });

  test("DS-14@ds AC8: a borderline area is tolerated if listed and not reported if unlisted", () => {
    expect(compare([], {}, ["target|a"])).toEqual({ added: [], stale: [] });
    expect(compare([], { "target|a": "C3a" }, ["target|a"])).toEqual({ added: [], stale: [] });
    expect(compare([], { "target|a": "C3a" }, ["target|b"])).toEqual({ added: [], stale: ["target|a"] });
  });

  test("DS-14@ds FR 7: a label counts as the checkbox's area, a neighbour that covers the area does not", async ({
    page,
  }) => {
    const box = `<input type="checkbox" id="c" style="width:${px(16)};height:${px(16)}">`;
    expect(await targetKeys(page, box)).toEqual(["target|main > input#c"]);
    expect(
      await targetKeys(
        page,
        `<label style="display:block;width:${px(200)};height:${px(48)}">${box} Так</label>`,
      ),
    ).toEqual([]);
    // A field hidden behind its drawn label is checked through the label.
    const hidden = (height: number) =>
      `<input type="radio" id="r" style="opacity:0;position:absolute"><label for="r" style="display:block;width:${px(60)};height:${height}px">Так</label>`;
    expect(await targetKeys(page, hidden(48))).toEqual([]);
    expect(await targetKeys(page, hidden(32))).toEqual(["target|main > input#r"]);
    const pair = `<div style="display:flex"><button class="small wide" id="a">Так</button><button class="small" id="b" style="width:${px(60)};height:${px(60)};margin-left:${px(-4)};position:relative">Ні</button></div>`;
    expect(await targetKeys(page, pair)).toEqual(["target|main > div > button#a.small.wide"]);
  });

  test("DS-14@ds FR 7: a link in running text, a skip link, what is inert or invisible at rest are exempt", async ({
    page,
  }) => {
    const exempt = `<a href="#main" style="position:fixed;top:0;transform:translateY(-200%)">Перейти</a>
      <p>Дивіться <a href="#/help">довідку</a> тут.</p>
      <div inert><button class="small">Так</button></div>
      <button class="small" style="opacity:0">Так</button>
      <button class="small" disabled>Так</button>`;
    expect(await targetKeys(page, exempt)).toEqual([]);
    expect(await targetKeys(page, `<p><a id="a" href="#/help">Довідка</a></p>`)).toEqual([
      "target|main > p > a#a",
    ]);
    const behind = `<button class="small">Так</button><div role="dialog" aria-modal="true" style="padding:${px(40)}"><button class="small wide">Ні</button></div>`;
    expect(await targetKeys(page, behind)).toEqual([]);
  });

  test("DS-14@ds FR 7: a link scrolled above the window by an earlier probe is still checked, it is no skip link", async ({
    page,
  }) => {
    const below = `<div style="padding-top:${px(2000)}"><button id="b" style="width:${px(60)};height:${px(60)}">Так</button></div>`;
    const link = `<a id="a" href="#/help" style="position:absolute;top:${px(100)};left:${px(600)}">Довідка</a>`;
    expect(await targetKeys(page, below + link)).toEqual(["target|main > a#a"]);
  });

  test("NFR-08@ds: an icon-only button or link needs our tooltip, a native title is not one (CMP-25, CMP-59)", async ({
    page,
  }) => {
    const icon = `<svg width="16" height="16" aria-hidden="true"><rect width="16" height="16"/></svg>`;
    const button = (attrs: string, content = icon) =>
      `<button id="a" style="width:${px(44)};height:${px(44)}" aria-label="Закрити" ${attrs}>${content}</button>`;
    const finding = ["hint|main > button#a"];
    expect(await targetKeys(page, button(`title="Закрити"`))).toEqual(finding);
    expect(await targetKeys(page, button(`title="Закрити"`, "×"))).toEqual(finding);
    expect(
      await targetKeys(page, `${button(`aria-describedby="t"`)}<div role="tooltip" id="t" hidden>x</div>`),
    ).toEqual([]);
    expect(await targetKeys(page, `${button(`aria-describedby="t"`)}<p id="t">x</p>`)).toEqual(finding);
    expect(await targetKeys(page, button("", `${icon} Закрити`))).toEqual([]);
    expect(await targetKeys(page, button(`aria-haspopup="dialog" aria-expanded="true"`))).toEqual([]);
    expect(
      await targetKeys(
        page,
        `<a id="a" href="#/x" aria-label="Далі" style="display:block;width:${px(44)};height:${px(44)}">${icon}</a>`,
      ),
    ).toEqual(["hint|main > a#a"]);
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
        expect(finding, key).toMatch(
          /^(axe\|[a-z0-9-]+\|.+|contrast\|(text|ui|unmeasurable)\|.+|(target|hint)\|.+)$/,
        );
        // Geometry is checked in the light theme only (targets.ts).
        if (/^(target|hint)\|/.test(finding)) expect(theme, `${key} ${finding}`).toBe("light");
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
