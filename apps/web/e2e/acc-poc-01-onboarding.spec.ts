import { createHash, randomBytes } from "node:crypto";
import { ownerQuery } from "../../api/test/e2e-support.ts";
import { expect, h1, signIn, signUp, test } from "./fixtures.ts";
import { worldToday } from "./today.ts";

/**
 * Acceptance scenario 1 of the release card `poc` (docs/plans/release-poc.md; wave 4, row 3): «Вхід і онбординг» —
 * sign-up by email and password, the letter's link, the first sign-in, sign-out, sign-in, «Забули пароль?» and a new
 * password. The sign-out is done through the API (`DELETE /v1/session`): the web app has no sign-out control (defect in
 * the report of PR wave-4 row 3). The reset letter is not read: its link is made as `confirmationLinkFor` makes the
 * confirmation link. Synthetic people only.
 */
test("ACC-POC-01: sign up, confirm, first sign-in, wrong password, sign out, sign in, forgot password and a new password — the data stays", async ({
  page,
  stack,
}) => {
  test.setTimeout(120_000);
  const who = stack.person();
  await signUp(page, who);
  await page.goto(await stack.confirmationLink(who.email));
  await expect(h1(page)).toHaveText("Пошту підтверджено");

  // The first sign-in: the space «Родина <Прізвище>» and «Гроші → Транзакції» (UX-09@main-flows FR 1).
  await signIn(page, who.email, who.password);
  await expect(page).toHaveURL(/#\/money\/transactions$/);
  expect(await stack.spaces(who.email)).toEqual([{ name: "Родина Синтетична", role: "owner" }]);
  const origin = new URL(page.url()).origin;
  const created = await page.request.post("/v1/accounts", {
    headers: { origin },
    data: {
      kind: "cash",
      name: "Гаманець",
      balance: { amount: "800.00", currency: "EUR" },
      balanceDate: worldToday(),
    },
  });
  expect(created.status(), await created.text()).toBe(201);

  // Sign-out, then a wrong password and the right one.
  const out = await page.request.delete("/v1/session", { headers: { origin } });
  expect(out.status()).toBe(200);
  await signIn(page, who.email, `${who.password} wrong`);
  await expect(page.getByText("Пошта або пароль не підійшли — перевірте й введіть ще раз")).toBeVisible();
  await signIn(page, who.email, who.password);
  await expect(page).toHaveURL(/#\/money\/transactions$/);

  // «Забули пароль?» → the request form → the letter's link (a fresh token in place of the live link's digest).
  await page.request.delete("/v1/session", { headers: { origin } });
  await page.goto("/#/login");
  await page.getByRole("link", { name: "Забули пароль?" }).click();
  await expect(h1(page)).toHaveText("Відновлення пароля");
  await page.getByRole("textbox", { name: /^Пошта/ }).fill(who.email);
  await page.getByRole("button", { name: "Надіслати посилання" }).click();
  await expect(h1(page)).toHaveText("Перевірте пошту");
  const token = randomBytes(32).toString("base64url");
  // The API stores the link after it has answered («Перевірте пошту»): wait for the row, then swap its digest.
  await expect
    .poll(
      async () =>
        (
          await ownerQuery(
            process.env["WS_E2E_DATABASE_URL"]!,
            `UPDATE identity.password_resets r SET token_digest = $1 FROM identity.accounts a
      WHERE a.id = r.account_id AND a.email_normalized = lower($2) AND r.used_at IS NULL AND r.revoked_at IS NULL
      RETURNING r.id`,
            [createHash("sha256").update(token, "utf8").digest(), who.email],
          )
        ).length,
      { timeout: 10_000 },
    )
    .toBe(1);
  await page.goto(`/#/password/reset?token=${encodeURIComponent(token)}`);
  await expect(h1(page)).toHaveText("Новий пароль");
  const fresh = `${who.password} renewed`;
  await page
    .getByLabel(/^Новий пароль/, { exact: false })
    .first()
    .fill(fresh);
  await page.getByRole("button", { name: "Зберегти пароль" }).click();
  await expect(h1(page)).toHaveText("Пароль змінено");

  // The old password no longer works; the new one opens the same space with the same account.
  await signIn(page, who.email, who.password);
  await expect(page.getByText("Пошта або пароль не підійшли — перевірте й введіть ще раз")).toBeVisible();
  await signIn(page, who.email, fresh);
  await expect(page).toHaveURL(/#\/money\/transactions$/);
  await page.goto("/#/money/accounts");
  await expect(page.getByText("Гаманець")).toBeVisible();
});

// Defect #1123 (S2, fixed by #1137): the web app offers a sign-out control after the first sign-in.
test("ACC-POC-01: after the first sign-in the app offers a sign-out control (defect issue 1123)", async ({
  page,
  stack,
}) => {
  test.setTimeout(60_000);
  const who = stack.person();
  await signUp(page, who);
  await page.goto(await stack.confirmationLink(who.email));
  await signIn(page, who.email, who.password);
  await expect(page).toHaveURL(/#\/money\/transactions$/);
  // The control may sit in the profile menu (today: «Налаштування» only).
  await page.getByRole("button", { name: /Меню профілю/ }).click();
  const signOut = page
    .getByRole("button", { name: /Вийти|Вихід/, includeHidden: true })
    .or(page.getByRole("menuitem", { name: /Вийти|Вихід/, includeHidden: true }))
    .or(page.getByRole("link", { name: /Вийти|Вихід/, includeHidden: true }));
  await expect(signOut.first()).toBeAttached();
});
