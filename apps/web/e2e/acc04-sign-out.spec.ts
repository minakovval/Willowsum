import { expect, h1, signIn, signUp, test } from "./fixtures.ts";

/**
 * ACC-04@PoC AC3 (defect #1123): «Вийти» in the profile menu, end to end at 1280 px with the real API — the session
 * ends on the server, both tabs of the browser leave, and the keyboard reaches the item. `WS_SHOT` names the
 * screenshot of the open menu for the PR.
 */
test("ACC-04@PoC AC3: «Вийти» from the profile menu ends the session on the server and in every tab; keyboard only", async ({
  page,
  context,
  stack,
}) => {
  const who = stack.person();
  await signUp(page, who);
  await page.goto(await stack.confirmationLink(who.email));
  await expect(h1(page)).toHaveText("Email підтверджено");
  await signIn(page, who.email, who.password);
  await expect(page).toHaveURL(/#\/money\/transactions$/);
  const nav = page.getByRole("navigation", { name: "Основна навігація" });
  await expect(nav.getByText("Родина Синтетична")).toBeVisible();

  // A second tab of the same browser on another page.
  const other = await context.newPage();
  await other.goto("/#/planning/goals");
  await expect(h1(other)).toHaveText("Цілі");

  // Keyboard only: focus the profile, ArrowDown opens the menu on «Налаштування», ArrowDown reaches «Вийти».
  const profile = nav.getByRole("button", { name: /Меню профілю/ });
  await profile.focus();
  await page.keyboard.press("ArrowDown");
  const menu = page.getByRole("menu", { name: "Меню профілю" });
  await expect(menu.getByRole("menuitem", { name: "Налаштування" })).toBeFocused();
  await page.keyboard.press("ArrowDown");
  const signOut = menu.getByRole("menuitem", { name: "Вийти" });
  await expect(signOut).toBeFocused();
  await page.screenshot({ path: process.env["WS_SHOT"] ?? "test-results/acc04-sign-out-1280.png" });

  const deleted = page.waitForResponse(
    (r) => r.request().method() === "DELETE" && new URL(r.url()).pathname === "/v1/session",
  );
  await page.keyboard.press("Enter");
  expect((await deleted).status()).toBe(200);
  await expect(page).toHaveURL(/#\/login$/);
  await expect(h1(page)).toHaveText("Вхід");
  await expect(page.getByText(/Сесію завершено/)).toHaveCount(0);
  // The server no longer knows the session.
  expect((await page.request.get("/v1/session")).status()).toBe(401);
  // FR 3, AC3: the other tab left too.
  await expect(h1(other)).toHaveText("Вхід");
});
