import { expect, h1, signIn, signUp, test } from "./fixtures.ts";

/**
 * NFR-07@poc FR 1, criterion «Веб»: the sign-up and sign-in screens that exist today (ACC-01@poc S-001…S-004), end to
 * end in Chromium and WebKit at 1280 px — the real API process and database behind the web app's own origin.
 */
test.describe("NFR-07@poc: sign-up and sign-in end to end", () => {
  test("ACC-01@poc AC1, AC5, AC24: sign up, confirm by the letter's link, sign in — no transaction yet, so «Гроші → Транзакції» opens (UX-09@main-flows FR 1; FLW-01@poc FR 3, FR 4, FR 5, AC1, AC3, EC1; FLW-02@poc FR 2, FR 3, AC1)", async ({
    page,
    stack,
  }) => {
    const who = stack.person();
    await signUp(page, who);
    await expect(page.getByText(who.email)).toBeVisible();
    // AC1: no session before the email is confirmed.
    expect((await page.request.get("/v1/session")).status()).toBe(401);

    const link = await stack.confirmationLink(who.email);
    await page.goto(link);
    await expect(h1(page)).toHaveText("Пошту підтверджено");
    // The single-use token leaves the address bar once read.
    expect(page.url()).not.toContain("token=");
    expect((await page.request.get("/v1/session")).status()).toBe(401);

    await page.getByRole("link", { name: "Увійти" }).click();
    await expect(page).toHaveURL(/#\/login$/);
    await signIn(page, who.email, who.password);
    await expect(page).toHaveURL(/#\/money\/transactions$/);
    await expect(h1(page)).toHaveText("Транзакції");
    const session = await page.request.get("/v1/session");
    expect(session.status()).toBe(200);
    expect(await session.json()).toMatchObject({ email: who.email, name: who.name });
    // AC5: the first sign-in created the space «Родина <Прізвище>» with this account as its Owner.
    expect(await stack.spaces(who.email)).toEqual([{ name: "Родина Синтетична", role: "owner" }]);

    // AC24: the used link again — nothing confirmed twice; with the session it opens «Бюджет».
    await page.goto(link);
    await expect(page).toHaveURL(/#\/planning\/budget$/);
  });

  test("ACC-01@poc AC7: an unconfirmed account — «Спершу підтвердіть пошту», no session; «Надіслати лист ще раз» sends a new link and the earlier one stops working (FLW-01@poc AC6; FLW-02@poc AC5)", async ({
    page,
    stack,
  }) => {
    const who = stack.person();
    await signUp(page, who);
    await signIn(page, who.email, who.password);
    await expect(page.getByText("Спершу підтвердіть пошту")).toBeVisible();
    await page.screenshot({ path: "test-results/acc01-sign-in-unconfirmed-1280.png" });
    await expect(page).toHaveURL(/#\/login$/);
    expect((await page.request.get("/v1/session")).status()).toBe(401);
    // The link of the first letter, then «Надіслати лист ще раз»: a new letter, and the earlier link no longer works.
    const earlier = await stack.confirmationLink(who.email);
    // One letter per 60 s (ACC-01 FR 15): the sign-up's letter went out seconds ago; the limit is not under test here.
    await stack.clearLimits();
    await page.getByRole("button", { name: /^Надіслати лист ще раз/ }).click();
    await expect(page.getByText("Лист надіслано. Попередні посилання більше не діють.")).toBeVisible();
    await page.goto(earlier);
    await expect(h1(page)).toHaveText("Посилання не працює");
    // The new letter's link confirms the email.
    await page.goto(await stack.confirmationLink(who.email));
    await expect(h1(page)).toHaveText("Пошту підтверджено");
  });

  test("ACC-01@poc AC13: a wrong password — the one message «Пошта або пароль не підійшли — перевірте й введіть ще раз»", async ({
    page,
    stack,
  }) => {
    const who = stack.person();
    await signUp(page, who);
    await page.goto(await stack.confirmationLink(who.email));
    await expect(h1(page)).toHaveText("Пошту підтверджено");
    await signIn(page, who.email, `${who.password} wrong`);
    await expect(page.getByText("Пошта або пароль не підійшли — перевірте й введіть ще раз")).toBeVisible();
    await expect(page.getByRole("textbox", { name: /^Пошта/ })).toHaveValue(who.email);
    await page.screenshot({ path: "test-results/acc01-sign-in-wrong-1280.png" });
    expect((await page.request.get("/v1/session")).status()).toBe(401);
  });

  test("S-003: an unknown confirmation link reads «Посилання не працює» with the ways back", async ({
    page,
  }) => {
    await page.goto(`/#/verify?token=${"A".repeat(43)}`);
    await expect(h1(page)).toHaveText("Посилання не працює");
    await expect(page.getByRole("link", { name: "Повернутися до входу" })).toBeVisible();
  });
});

test("ACC-04@poc AC1: an inner page opened without a session opens «Вхід», not a loading error (defect 2947)", async ({
  page,
}) => {
  await page.goto("/#/money/transactions");
  await expect(h1(page)).toHaveText("Вхід");
  await expect(page).toHaveURL(/#\/login$/);
  await expect(page.getByText(/Сесію завершено/)).toHaveCount(0);
});
