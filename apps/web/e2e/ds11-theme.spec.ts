import type { Page } from "@playwright/test";
import { colors } from "@willowsum/ui/tokens";
import { expect, h1, signIn, signUp, test } from "./fixtures.ts";

/**
 * Release ds, row E1: DS-11@ds themes in the real built app at 1280 px — the system theme before the first paint, a
 * live system change, the choice in «Вигляд» on «Профіль» kept on the device, the dark mark, charts and scrim, print
 * in the light theme. `WS_SHOT_DIR` names the folder of the screenshots (board DSP01 «Профіль · Вигляд»).
 */
/** Records the page background in every animation frame from the very first one (rAF runs before each paint). */
async function watchFrames(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const seen: string[] = [];
    (window as unknown as { __wsFrames: string[] }).__wsFrames = seen;
    const tick = () => {
      if (document.body) seen.push(getComputedStyle(document.body).backgroundColor);
      if (seen.length < 30) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
}
const frames = (page: Page) =>
  page.evaluate(() => (window as unknown as { __wsFrames: string[] }).__wsFrames);
const bodyBackground = (page: Page) => page.evaluate(() => getComputedStyle(document.body).backgroundColor);
/** A colour token as the browser draws it (the build minifies the stylesheet, so the written text may differ). */
const drawn = (page: Page, color: string) =>
  page.evaluate((c) => {
    const probe = document.body.appendChild(document.createElement("i"));
    probe.style.color = c;
    const value = getComputedStyle(probe).color;
    probe.remove();
    return value;
  }, color);
const rootToken = (page: Page, name: string) => drawn(page, `var(--ws-${name})`);
/** The page backgrounds of DS-11 FR 1 (surface-100), as the browser draws them. */
const NAVY = (page: Page) => drawn(page, colors["surface-100"].dark);
const PAPER = (page: Page) => drawn(page, colors["surface-100"].light);

test.describe("DS-11@ds with no choice made (dark device)", () => {
  test.use({ colorScheme: "dark" });

  test("DS-11@ds AC1, FR 2, FR 7: the first painted frame is already the dark surface-100 — no light flash", async ({
    page,
  }) => {
    await watchFrames(page);
    await page.goto("/#/login");
    await expect(h1(page)).toHaveText("Вхід");
    const seen = await frames(page);
    expect(seen.length).toBeGreaterThan(0);
    expect(new Set(seen)).toEqual(new Set([await NAVY(page)]));
    expect(await page.evaluate(() => document.documentElement.hasAttribute("data-theme"))).toBe(false);
  });

  test("DS-11@ds AC5, FR 6: in the dark theme the mark's leaves are brand, brand-2 and accent of the dark column; charts and the dialog scrim switch too", async ({
    page,
  }) => {
    await page.goto("/#/login");
    await expect(h1(page)).toHaveText("Вхід");
    const fills = await page.evaluate(() =>
      ["large", "middle", "small"].map((leaf) => {
        const el = document.querySelector(`.ws-mark-${leaf}`) as Element;
        return getComputedStyle(el).fill;
      }),
    );
    expect(fills).toEqual([
      await drawn(page, colors.brand.dark),
      await drawn(page, colors["brand-2"].dark),
      await drawn(page, colors.accent.dark),
    ]);
    expect(await rootToken(page, "chart-1")).toBe(await drawn(page, colors.brand.dark));
    expect(await rootToken(page, "scrim")).toBe(await drawn(page, colors.scrim.dark));
    // The same page with the light scheme: the light column.
    await page.emulateMedia({ colorScheme: "light" });
    expect(await rootToken(page, "chart-1")).toBe(await drawn(page, colors.brand.light));
    expect(await rootToken(page, "scrim")).toBe(await drawn(page, colors.scrim.light));
    const large = await page.evaluate(() => getComputedStyle(document.querySelector(".ws-mark-large")!).fill);
    expect(large).toBe(await drawn(page, colors.brand.light));
  });

  test("DS-11@ds AC3, FR 4: «Як у системі» follows a system change on the open page within 1 s, without a reload", async ({
    page,
  }) => {
    await page.goto("/#/login");
    await expect(h1(page)).toHaveText("Вхід");
    await page.evaluate(() => ((window as unknown as { __wsSamePage: boolean }).__wsSamePage = true));
    expect(await bodyBackground(page)).toBe(await NAVY(page));
    await page.emulateMedia({ colorScheme: "light" });
    await expect.poll(() => bodyBackground(page), { timeout: 1_000 }).toBe(await PAPER(page));
    await page.emulateMedia({ colorScheme: "dark" });
    await expect.poll(() => bodyBackground(page), { timeout: 1_000 }).toBe(await NAVY(page));
    expect(await page.evaluate(() => (window as unknown as { __wsSamePage?: boolean }).__wsSamePage)).toBe(
      true,
    );
  });
});

test("DS-11@ds AC4, FR 8, FR 7, EC2 / ACC-05@ds AC16, AC17: «Темна» in «Вигляд» applies at once, is back without a flash on the next opening, and prints light", async ({
  page,
  stack,
}) => {
  const dir = process.env["WS_SHOT_DIR"] ?? "test-results";
  const who = stack.person();
  await signUp(page, who);
  await page.goto(await stack.confirmationLink(who.email));
  await expect(h1(page)).toHaveText("Email підтверджено");
  await signIn(page, who.email, who.password);
  await expect(page).toHaveURL(/#\/money\/transactions$/);
  await page.goto("/#/settings/profile");
  const card = page.getByRole("region", { name: "Вигляд" });
  await expect(card.getByRole("radio", { name: "Як у системі" })).toBeChecked();
  await expect(card.getByText("Тема змінюється одразу і зберігається на цьому пристрої.")).toBeVisible();
  await page.screenshot({ path: `${dir}/ds11-profile-appearance-light-1280.png`, fullPage: true });

  await card.getByRole("radio", { name: "Темна" }).click();
  await expect(card.getByRole("radio", { name: "Темна" })).toBeChecked();
  await expect.poll(() => bodyBackground(page)).toBe(await NAVY(page));
  await expect(page.getByRole("button", { name: "Зберегти" })).toBeEnabled();
  await page.screenshot({ path: `${dir}/ds11-profile-appearance-dark-1280.png`, fullPage: true });

  // Close the app and open it again on the same device (the browser context keeps its storage).
  const context = page.context();
  await page.close();
  const again = await context.newPage();
  await watchFrames(again);
  await again.goto("/#/settings/profile");
  await expect(
    again.getByRole("region", { name: "Вигляд" }).getByRole("radio", { name: "Темна" }),
  ).toBeChecked();
  expect(new Set(await frames(again))).toEqual(new Set([await NAVY(again)]));

  await again.emulateMedia({ media: "print" });
  expect(await bodyBackground(again)).toBe(await PAPER(again));
  await again.emulateMedia({ media: "screen" });
  expect(await bodyBackground(again)).toBe(await NAVY(again));
});
