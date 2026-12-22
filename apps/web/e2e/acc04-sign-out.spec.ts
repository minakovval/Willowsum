import type { IncomingMessage, ServerResponse } from "node:http";
import { createServer, request as forward } from "node:https";
import type { AddressInfo } from "node:net";
import { ownerQuery } from "../../api/test/e2e-support.ts";
import { expect, h1, signIn, signUp, test } from "./fixtures.ts";

/**
 * ACC-04@poc AC3 (defect #1123): «Вийти» in the profile menu, end to end at 1280 px with the real API — the session
 * ends on the server, both tabs of the browser leave, and the keyboard reaches the item. `WS_SHOT` names the
 * screenshot of the open menu for the PR.
 */
test("ACC-04@poc AC3: «Вийти» from the profile menu ends the session on the server and in every tab; keyboard only", async ({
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

/**
 * A network hop in front of the site that holds the answer of `POST /v1/session/refresh` until the test releases it:
 * the server has already handled the request and rotated the token. Not Playwright's `route`: it would answer in
 * place of the browser's own request, and `route.fetch` stores the cookie in the browser by itself.
 */
async function holdingProxy(target: string) {
  const ca = process.env["WS_E2E_TLS_CERT"]!;
  let release!: () => void;
  const released = new Promise<void>((resolve) => (release = resolve));
  const held = { handled: false, status: 0 };
  const server = createServer(
    { cert: ca, key: process.env["WS_E2E_TLS_KEY"]! },
    (req: IncomingMessage, res: ServerResponse) => {
      const url = new URL(req.url!, target);
      const headers = { ...req.headers, host: url.host };
      // The API takes writes from the site's own origin only.
      if (headers.origin) headers.origin = new URL(target).origin;
      const upstream = forward(url, { method: req.method, headers, ca }, (answer) => {
        const chunks: Buffer[] = [];
        answer.on("data", (chunk: Buffer) => chunks.push(chunk));
        answer.on("end", () => {
          const send = () => {
            res.writeHead(answer.statusCode!, answer.headers);
            res.end(Buffer.concat(chunks));
          };
          if (req.method !== "POST" || url.pathname !== "/v1/session/refresh" || held.handled) return send();
          held.handled = true;
          held.status = answer.statusCode!;
          void released.then(send);
        });
      });
      upstream.on("error", () => res.destroy());
      req.pipe(upstream);
    },
  );
  await new Promise<void>((resolve) => server.listen(0, "localhost", resolve));
  return {
    url: `https://localhost:${(server.address() as AddressInfo).port}`,
    held,
    release,
    close: () => {
      release();
      server.closeAllConnections();
      server.close();
    },
  };
}

test("ACC-04@poc FR 1: a reload while the session refresh is in flight does not sign the person out 30 s later (NFR-01 FR 12, issue 2355)", async ({
  page,
  context,
  stack,
  baseURL,
}) => {
  const who = stack.person();
  await signUp(page, who);
  await page.goto(await stack.confirmationLink(who.email));
  await expect(h1(page)).toHaveText("Email підтверджено");

  const proxy = await holdingProxy(baseURL!);
  try {
    await signIn(page, who.email, who.password);
    await expect(page).toHaveURL(/#\/money\/transactions$/);
    // The same person through the holding hop (cookies are the host's, not the port's; the marker is the origin's).
    await page.goto(`${proxy.url}/#/planning/goals`);
    await page.evaluate(() => localStorage.setItem("ws-signed-in", "1"));
    await page.reload();
    await expect(h1(page)).toHaveText("Цілі");
    const token = async () => (await context.cookies()).map((c) => `${c.name}=${c.value}`).join(";");
    const before = await token();

    // A key is a user action; the app sends the refresh once it knows the session is alive.
    await expect(async () => {
      await page.keyboard.press("Shift");
      expect(proxy.held.handled).toBe(true);
    }).toPass();
    expect(proxy.held.status).toBe(200);
    await page.reload();
    await expect(h1(page)).toHaveText("Цілі");
    // The new page's own requests carry the old cookie: all answered before the clock is moved below, or one still on
    // its way would be judged as sent more than 30 s late.
    await page.waitForLoadState("networkidle");
    proxy.release();
    await expect.soft.poll(token, "the browser took the rotated token").not.toBe(before);

    // More than 30 s later (ROTATION_GRACE_MS): the server measures it from `retired_at`, moved back here.
    await ownerQuery(
      process.env["WS_E2E_DATABASE_URL"]!,
      `UPDATE identity.retired_session_tokens r SET retired_at = r.retired_at - interval '31 seconds'
         FROM identity.sessions s JOIN identity.accounts a ON a.id = s.account_id
        WHERE r.session_id = s.id AND a.email_normalized = lower($1)`,
      [who.email],
    );
    // The next load reads the session now, not only once a minute has passed.
    await page.evaluate(() => localStorage.removeItem("ws-session-checked"));
    const read = page.waitForResponse((r) => new URL(r.url()).pathname === "/v1/session");
    await page.reload();
    expect((await read).status()).toBe(200);
    await expect(h1(page)).toHaveText("Цілі");
  } finally {
    proxy.close();
  }
});
