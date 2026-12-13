import { expect, h1, signIn, signUp, test } from "./fixtures.ts";

/**
 * FLW-01@PoC «Реєстрація та онбординг» and FLW-02@PoC «Вхід» end to end (wave 2, row 145, the criteria no other test
 * names yet): the sign-up form and the neutral «Перевірте пошту» screen (FR 1, FR 2), the reporting currency under any
 * browser locale (AC4) and the sign-in page without the sign-in ways the product does not have (FLW-02 AC6). The real
 * API process and database behind the web app's origin, Chromium at 1280 px. Synthetic people only (`example.test`).
 */
test.describe("FLW-01@PoC: the sign-up form and the screen «Перевірте пошту»", () => {
  test("FLW-01@PoC FR 1: «Реєстрація» is a narrow card with «Ім'я», «Email» and «Пароль» (strength, «Показати пароль») and the CAPTCHA — email and password only", async ({
    page,
  }) => {
    await page.goto("/#/signup");
    await expect(h1(page)).toHaveText("Створити акаунт");
    const name = page.getByLabel(/^Ім’я/);
    const email = page.getByRole("textbox", { name: /^Email/ });
    const password = page.getByLabel(/^Пароль/).first();
    await expect(name).toBeVisible();
    await expect(email).toBeVisible();
    await expect(password).toBeVisible();

    // Focus mode: one narrow card in the middle of the window, no application navigation around it.
    const card = await page.getByRole("heading", { level: 1 }).evaluate((heading) => {
      const box = (heading.closest("form") ?? heading.parentElement!).getBoundingClientRect();
      return { left: box.left, right: box.right, width: box.width };
    });
    expect(card.width).toBeLessThanOrEqual(640);
    expect(Math.abs(card.left + card.right - 1280)).toBeLessThanOrEqual(2);
    await expect(page.getByRole("navigation")).toHaveCount(0);

    // «Показати пароль» switches the field between dots and text.
    await password.fill("synthetic flow one");
    await expect(password).toHaveAttribute("type", "password");
    await page.getByRole("button", { name: "Показати пароль" }).click();
    await expect(password).toHaveAttribute("type", "text");

    // The strength indicator follows the password.
    const strength = page.locator(".auth-strength");
    await expect(strength).toBeVisible();
    await password.fill("a");
    const weak = await strength.getAttribute("data-level");
    await password.fill("synthetic flow one with a long phrase 2026");
    expect(await strength.getAttribute("data-level")).not.toBe(weak);

    // The CAPTCHA is in the card; nothing but email and password signs a person up.
    await expect(page.getByRole("checkbox", { name: "Я не робот" })).toBeVisible();
    await expect(page.getByRole("button", { name: /Google|Apple/ })).toHaveCount(0);
    await expect(page.getByRole("link", { name: /Google|Apple/ })).toHaveCount(0);
  });

  test("FLW-01@PoC FR 2: «Створити акаунт» always answers «Перевірте пошту» — the address, 24 hours, «Увійти можна лише після підтвердження email» and «Змінити email» that returns to the filled form", async ({
    page,
    stack,
  }) => {
    const who = stack.person();
    await signUp(page, who);
    await expect(h1(page)).toHaveText("Перевірте пошту");
    const text = page.getByText(/Ми надіслали посилання/);
    await expect(text).toContainText(who.email);
    await expect(text).toContainText("24 годин");
    await expect(page.getByText(/після підтвердження можна буде увійти/)).toBeVisible();
    // No session yet: signing in is possible only after the confirmation.
    expect((await page.request.get("/v1/session")).status()).toBe(401);

    // «Змінити email» returns to the form with the name and the address, without the password.
    await page.getByRole("button", { name: "Змінити email" }).click();
    await expect(h1(page)).toHaveText("Створити акаунт");
    await expect(page.getByLabel(/^Ім’я/)).toHaveValue(who.name);
    await expect(page.getByRole("textbox", { name: /^Email/ })).toHaveValue(who.email);
    await expect(page.getByLabel(/^Пароль/).first()).toHaveValue("");
  });
});

for (const locale of ["en-US", "de-DE", "ja-JP"]) {
  test.describe(`FLW-01@PoC AC4: the browser locale ${locale}`, () => {
    test.use({ locale });

    test(`FLW-01@PoC AC4: the first opening under ${locale} — sums in EUR and no choice of the reporting currency`, async ({
      page,
      stack,
    }) => {
      const who = stack.person();
      // The sign-up form has no currency field under any locale.
      await page.goto("/#/signup");
      await expect(page.getByRole("combobox", { name: /валют/i })).toHaveCount(0);
      await expect(page.getByLabel(/валют/i)).toHaveCount(0);
      await signUp(page, who);
      await page.goto(await stack.confirmationLink(who.email));
      await expect(h1(page)).toHaveText("Email підтверджено");
      await signIn(page, who.email, who.password);
      await expect(page).toHaveURL(/#\/money\/transactions$/);

      // The space was made with EUR, and the screens before the first budget offer no step «Валюта звітності».
      const space = await page.request.get("/v1/space");
      expect(space.status()).toBe(200);
      expect(await space.json()).toMatchObject({ reportingCurrency: "EUR" });
      await expect(page.getByText("Валюта звітності")).toHaveCount(0);

      // A balance entered in the space is shown in euros: the sign €, no hryvnia and no dollar.
      const account = await page.request.post("/v1/accounts", {
        headers: { origin: new URL(page.url()).origin },
        data: {
          kind: "cash",
          name: "Гаманець",
          balance: { amount: "1234.50", currency: "EUR" },
          balanceDate: new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Kyiv" }).format(new Date()),
        },
      });
      expect(account.status(), await account.text()).toBe(201);
      await page.goto("/#/money/accounts");
      const body = page.locator("main");
      await expect(body.getByText(/€/).first()).toBeVisible();
      await expect(body.getByText(/₴|\$/)).toHaveCount(0);
    });
  });
}

test.describe("FLW-02@PoC: the sign-in page", () => {
  test("FLW-02@PoC AC6: «Вхід» has email, password with «Показати пароль» and «Забули пароль?» — no Google, no Apple, no sign-in by a link and no «Не вдається увійти?»", async ({
    page,
  }) => {
    await page.goto("/#/login");
    await expect(h1(page)).toHaveText("Вхід");
    await expect(page.getByRole("textbox", { name: /^Email/ })).toBeVisible();
    await expect(page.getByLabel(/^Пароль/).first()).toBeVisible();
    await expect(page.getByRole("button", { name: "Показати пароль" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Забули пароль?" })).toBeVisible();
    for (const absent of [
      "Продовжити з Google",
      "Продовжити з Apple",
      "Увійти за посиланням на email",
      "Не вдається увійти?",
    ]) {
      await expect(page.getByText(absent)).toHaveCount(0);
      await expect(page.getByRole("button", { name: absent })).toHaveCount(0);
      await expect(page.getByRole("link", { name: absent })).toHaveCount(0);
    }
  });
});
