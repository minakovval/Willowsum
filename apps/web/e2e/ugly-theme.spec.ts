/* eslint-disable no-restricted-syntax -- U1 feeds the check a page with hard-coded colour literals on purpose. */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  AUTH_PATHS,
  canonicalPath,
  CHILDREN,
  GALLERY_TOKENS_PATH,
  IMPORT_WIZARD_PATH,
  PROFILE_PATH,
  SECTIONS,
  SETTINGS_PATH,
  SPACE_SETTINGS_PATH,
} from "../src/routing/routes.ts";
import { answerSession, expect, h1, test } from "./fixtures.ts";
import {
  compareToBaseline,
  findHardcoded,
  readUgliedTokens,
  ugliedTokens,
  violationKey,
} from "./ugly-theme.ts";

test.beforeEach(({ page }) => answerSession(page));

/**
 * U1 (release ui-base, «потворна тема»): the app's colour, spacing and radius tokens are swapped for garish values;
 * an element that still looks normal holds a hard-coded value. Old violations are listed in ugly-theme-baseline.json
 * (page → «selector|property», no line numbers); the list only shrinks: a new violation fails, and so does a
 * baseline entry that no longer occurs (remove it). Cleaning the old violations is a separate batch.
 */
const BASELINE: Record<string, string[]> = JSON.parse(
  readFileSync(new URL("./ugly-theme-baseline.json", import.meta.url), "utf8"),
);

const routes: readonly string[] = [
  // «Ще» links to pages that live elsewhere («Імпорт», «Правила», «Налаштування»): one test per route.
  ...new Set([
    "/",
    ...SECTIONS.flatMap((s) => s.pages.map((p) => p.path)),
    ...CHILDREN.map((c) => c.path),
    SETTINGS_PATH,
    PROFILE_PATH,
    SPACE_SETTINGS_PATH,
    IMPORT_WIZARD_PATH,
    GALLERY_TOKENS_PATH,
    ...Object.keys(AUTH_PATHS).filter((p) => p !== "/signup/check-email"),
  ]),
];

test("U1: the check finds a hard-coded colour, spacing and radius and passes the same values drawn from tokens", async ({
  page,
}) => {
  await page.setContent(`
    <style>${readFileSync(fileURLToPath(new URL("../../../packages/ui/src/styles/tokens.css", import.meta.url)), "utf8")}</style>
    <style>p{margin:0}</style>
    <body style="margin:0">
      <p id="token-colour" style="color:var(--ws-brand-2);background:var(--ws-surface-300);padding:var(--ws-space-3);border-radius:var(--ws-radius-md)">a</p>
      <p id="hard-colour" style="color:#1D4E89;background:#F1F1EF">b</p>
      <p id="hard-space" style="padding:12px 0 0 0;margin-bottom:8px">c</p>
      <p id="hard-radius" style="border-radius:8px;background:var(--ws-surface-300)">d</p>
      <div id="hard-gap" style="display:flex;gap:16px"><i>e</i><i>f</i></div>
      <label><input id="native-radio" type="radio" style="margin:0"></label>
      <div id="token-gap" style="display:flex;gap:var(--ws-space-4)"><i>e</i><i>f</i></div>
    </body>`);
  const found = await page.evaluate(findHardcoded, readUgliedTokens());
  const keys = found.map((f) => `${f.selector}|${f.property}`);
  // Ids are not part of the selector, so each paragraph is told apart by what it holds.
  expect(keys.sort()).toEqual(
    [
      "p|color",
      "p|background-color",
      "p|padding-*",
      "p|margin-*",
      "p|border-radius",
      "div|column-gap",
      "div|row-gap",
    ].sort(),
  );
  // The token-drawn paragraph alone gives nothing: remove the hard-coded ones and the page is clean.
  await page.evaluate(() => {
    for (const id of ["hard-colour", "hard-space", "hard-radius", "hard-gap"])
      document.getElementById(id)?.remove();
  });
  expect(await page.evaluate(findHardcoded, readUgliedTokens())).toEqual([]);
});

test("U1: the garish set covers the colour, spacing and radius tokens of tokens.css", () => {
  const names = readUgliedTokens().map((t) => t.name);
  expect(names).toEqual(
    expect.arrayContaining(["--ws-brand-2", "--ws-surface-300", "--ws-space-3", "--ws-radius-md"]),
  );
  expect(names).toContain("--ws-radius-pill");
  expect(names.filter((n) => n.startsWith("--ws-text-"))).toEqual([]);
  expect(
    ugliedTokens("--ws-space-2: 8px;\n--ws-brand: #fff;\n--ws-x: var(--ws-brand);").map((t) => t.name),
  ).toEqual(["--ws-space-2", "--ws-brand"]);
  expect(names).toContain("--ws-tab-gap");
});

test("U1: a new hard-coded value fails the check; a baseline entry that is gone fails it too, so the list only shrinks", () => {
  const key = (s: string) => violationKey("/budget", { selector: s, property: "color" });
  const baseline = [key("a"), key("b")];
  expect(compareToBaseline([key("a"), key("b")], baseline)).toEqual({ added: [], stale: [] });
  // New: not in the baseline.
  expect(compareToBaseline([key("a"), key("b"), key("c")], baseline)).toEqual({
    added: [key("c")],
    stale: [],
  });
  // Shrunk: fixed in the code but still listed.
  expect(compareToBaseline([key("a")], baseline)).toEqual({ added: [], stale: [key("b")] });
  // The key names the page and selector, not a line.
  expect(key("a")).toBe("/budget|a|color");
});

test("U1: the baseline lists only known pages, sorted and without repeats", () => {
  expect(Object.keys(BASELINE).filter((p) => !routes.includes(p))).toEqual([]);
  for (const [, list] of Object.entries(BASELINE)) {
    expect(list).toEqual([...new Set(list)].sort());
    for (const entry of list) expect(entry).toMatch(/^[^|]+\|[a-z*-]+$/);
  }
});

test("U1: nothing of the app or the design system imports the garish override, so no production build carries it", () => {
  const root = fileURLToPath(new URL("../../..", import.meta.url));
  const offenders: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      if (statSync(p).isDirectory()) walk(p);
      // A unit test never reaches a build, and `brand-trial.test.ts` names this spec in its list of allowed files.
      else if (
        /\.(tsx?|css|html|mjs)$/.test(name) &&
        !/\.test\.tsx?$/.test(name) &&
        readFileSync(p, "utf8").includes("ugly-theme")
      )
        offenders.push(p);
    }
  };
  for (const dir of ["apps/web/src", "packages/ui/src"]) walk(join(root, dir));
  expect(offenders).toEqual([]);
});

test.describe("U1: hard-coded values per page, light theme, 1280 px", () => {
  for (const path of routes) {
    test(`U1: ${path}`, async ({ page }) => {
      // The gallery's baseline was taken in design v1; its v2-only demos would need tokens the override does not swap.
      const design = path === GALLERY_TOKENS_PATH ? "?design=v1" : "";
      await page.goto(`/${design}#${path}`);
      await expect(h1(page).first()).toBeVisible();
      await expect(page).toHaveURL((url) => url.hash === `#${canonicalPath(path)}`);
      await page.evaluate(() => document.fonts.ready.then(() => undefined));
      const found = (await page.evaluate(findHardcoded, readUgliedTokens())).map((v) =>
        violationKey(path, v).slice(path.length + 1),
      );
      const { added, stale } = compareToBaseline(found, BASELINE[path] ?? []);
      expect(
        added,
        `New hard-coded values on ${path} (use a token from tokens.css; the baseline never grows):\n${added.join("\n")}`,
      ).toEqual([]);
      expect(
        stale,
        `Fixed on ${path} but still in ugly-theme-baseline.json (remove these lines; the baseline only shrinks):\n${stale.join("\n")}`,
      ).toEqual([]);
    });
  }
});
