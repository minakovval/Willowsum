import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mountApi } from "../../api.ts";
import { syntheticCaptchaVerifier, SYNTHETIC_CAPTCHA_PASS } from "../../platform/adapters/captcha/index.ts";
import { syntheticMailSender } from "../../platform/adapters/mail/index.ts";
import { syntheticBreachedPasswords } from "../../platform/adapters/password-breach/index.ts";
import { buildServer } from "../../platform/process/server.ts";
import { fakeFlags } from "../../../test/http.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "../../../test/real-modules.ts";
import { createAuditLog } from "../audit/index.ts";
import { createIdentityServices } from "./index.ts";

/**
 * The email change of ACC-05@accounts FR 4, 5 (NFR-01@accounts FR 12, AC7) on a real PostgreSQL through the real API: simultaneous uses.
 */
const WEB = "http://localhost:5173";
const PASSWORD = "synthetic lower case words";
const NEW_PASSWORD = "another synthetic passphrase";
const WRONG = "a wrong synthetic password";
const CHROME_WINDOWS =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const MINUTE = 60_000;
/** The family's list (ACC-01 FR 16): every address the tests use, but not `@outside.example.test`. */
const LISTED = Array.from({ length: 160 }, (_, i) => `mail.${i + 1}@example.test`);

let db: RealModulesDatabase;
let app: ReturnType<typeof buildServer>;
let t = Date.UTC(2026, 11, 22, 10, 0, 0, 0);
const mail = syntheticMailSender();
const pending: Promise<void>[] = [];
const flush = () => Promise.all(pending.splice(0));

let ipCounter = 0;
const nextIp = () => `192.0.2.${(++ipCounter % 250) + 1}`;
let seq = 0;
const nextEmail = () => `mail.${++seq}@example.test`;

type Method = "GET" | "POST" | "PATCH" | "DELETE";
type Res = Awaited<ReturnType<typeof request>>;

function request(
  method: Method,
  url: string,
  options: { body?: unknown; cookie?: string | undefined; userAgent?: string } = {},
) {
  return app.inject({
    method,
    url,
    remoteAddress: nextIp(),
    headers: {
      origin: WEB,
      "user-agent": options.userAgent ?? CHROME_WINDOWS,
      ...(options.body !== undefined ? { "content-type": "application/json" } : {}),
      ...(options.cookie ? { cookie: options.cookie } : {}),
    },
    ...(options.body !== undefined ? { payload: JSON.stringify(options.body) } : {}),
  });
}

function setCookies(res: Res): string[] {
  const raw = res.headers["set-cookie"];
  return Array.isArray(raw) ? raw : raw === undefined ? [] : [raw];
}

/** One browser: its user agent and its cookie jar. */
class Browser {
  cookie: string | undefined;
  readonly userAgent: string;
  constructor(userAgent = CHROME_WINDOWS) {
    this.userAgent = userAgent;
  }
  take(res: Res): Res {
    for (const c of setCookies(res)) {
      if (!c.startsWith("session=")) continue;
      this.cookie = /Max-Age=0\b/.test(c) ? undefined : c.split(";")[0]!;
    }
    return res;
  }
  async send(method: Method, url: string, body?: unknown): Promise<Res> {
    return this.take(await request(method, url, { body, cookie: this.cookie, userAgent: this.userAgent }));
  }
  signIn = (email: string, password = PASSWORD, captchaToken?: string) =>
    this.send("POST", "/v1/sessions", { email, password, ...(captchaToken ? { captchaToken } : {}) });
  session = () => this.send("GET", "/v1/session");
  changePassword = (password: string, currentPassword: string = PASSWORD) =>
    this.send("POST", "/v1/profile/password", { password, currentPassword });
  changeEmail = (email: string, currentPassword = PASSWORD) =>
    this.send("POST", "/v1/profile/email", { email, currentPassword });
  profile = () => this.send("GET", "/v1/profile");
}

async function confirmedAccount(): Promise<string> {
  const email = nextEmail();
  const res = await request("POST", "/v1/registrations", {
    body: {
      name: "Олена Синтетична",
      email,
      password: PASSWORD,
      captchaToken: SYNTHETIC_CAPTCHA_PASS,
    },
  });
  expect(res.statusCode).toBe(200);
  await flush();
  const letter = mail.sent.filter((m) => m.to === email).at(-1)!;
  const token = /\/verify\?token=([A-Za-z0-9_-]{43})/.exec(letter.text)![1]!;
  expect((await request("POST", "/v1/email-confirmations", { body: { token } })).json()).toEqual({
    result: "confirmed",
  });
  return email;
}

const signUp = (email: string, password: string) =>
  request("POST", "/v1/registrations", {
    body: { name: "Олена Синтетична", email, password, captchaToken: SYNTHETIC_CAPTCHA_PASS },
  });

async function signedIn() {
  const email = await confirmedAccount();
  const browser = new Browser();
  expect((await browser.signIn(email)).json()).toEqual({ status: "signed-in" });
  return { email, browser };
}

const lettersTo = (email: string, from = 0) => mail.sent.slice(from).filter((m) => m.to === email);
const code = (res: Res) => (res.json() as { code?: string }).code;
const comparable = (res: Res) => ({
  status: res.statusCode,
  body: res.body.replace(/"supportId":"[0-9a-f]{32}",?/, ""),
});

const linkToken = (text: string, path: string) =>
  new RegExp(`#/${path}\\?token=([A-Za-z0-9_-]{43})`).exec(text)?.[1];
const lastToken = (email: string, path: string) => linkToken(lettersTo(email).at(-1)?.text ?? "", path)!;
const confirm = (token: string) => request("POST", "/v1/email-changes/confirm", { body: { token } });

/** Asks for the change (after the letter limit's minute) and returns the token sent to the new address. */
async function askFor(browser: Browser, email: string): Promise<string> {
  t += MINUTE + 1000;
  const res = await browser.changeEmail(email);
  expect(res.json()).toEqual({ status: "check-new-mailbox" });
  await flush();
  return lastToken(email, "email/confirm");
}

/** A whole change by the browser's account. */
async function changeTo(browser: Browser, to: string): Promise<void> {
  const res = await confirm(await askFor(browser, to));
  expect(res.json()).toEqual({ status: "email-changed" });
  await flush();
}

const addressOf = async (accountId: string) =>
  (await db.owner.query<{ email: string }>(`SELECT email FROM identity.accounts WHERE id = $1`, [accountId]))
    .rows[0]!.email;
const idOf = async (email: string) =>
  (
    await db.owner.query<{ id: string }>(`SELECT id FROM identity.accounts WHERE email_normalized = $1`, [
      email,
    ])
  ).rows[0]?.id;
const openSessions = async (accountId: string) =>
  (
    await db.owner.query(`SELECT 1 FROM identity.sessions WHERE account_id = $1 AND ended_at IS NULL`, [
      accountId,
    ])
  ).rows.length;

beforeAll(async () => {
  db = await setupRealModules(4);
  const spaces = householdSpaces(db);
  const audit = createAuditLog(db.databases.for("audit"));
  const services = createIdentityServices({
    mail,
    captcha: syntheticCaptchaVerifier(),
    breaches: syntheticBreachedPasswords(),
    audit,
    webOrigin: WEB,
    spaces,
    signUpAllowlist: LISTED,
    now: () => t,
    deliver: (task) => {
      pending.push(task());
    },
  });
  app = buildServer({
    readiness: async () => ({ ready: true }),
    api: (a) =>
      mountApi(a, {
        databases: db.databases,
        entitlements: "all-enabled",
        flags: { ...fakeFlags(), isEnabledForAll: async () => true },
        identity: services,
        spaces,
        allowedOrigins: new Set([WEB]),
      }),
  });
  await app.ready();
});

afterAll(async () => {
  await app?.close();
  await db?.close();
});

const confirmOnce = (token: string) => confirm(token).then((r) => r.statusCode);

describe("ACC-05@accounts: the email change under simultaneous requests", () => {
  it("one link opened twice at once changes the email once and writes one letter", async () => {
    for (let i = 0; i < 6; i++) {
      const { email, browser } = await signedIn();
      const token = await askFor(browser, nextEmail());
      const from = mail.sent.length;
      const answers = await Promise.all([confirmOnce(token), confirmOnce(token), confirmOnce(token)]);
      await flush();
      expect(answers.sort()).toEqual([200, 410, 410]);
      expect(lettersTo(email, from)).toHaveLength(1);
    }
  });

  it("two accounts with a link to one free address: exactly one gets it", async () => {
    for (let i = 0; i < 6; i++) {
      const [a, b] = [await signedIn(), await signedIn()];
      const next = nextEmail();
      const first = await askFor(a.browser, next);
      const second = await askFor(b.browser, next);
      expect((await Promise.all([confirmOnce(first), confirmOnce(second)])).sort()).toEqual([200, 410]);
      await flush();
    }
  });

  it("two requests at once from two sessions leave at most one working link", async () => {
    for (let i = 0; i < 4; i++) {
      const { email, browser } = await signedIn();
      const other = new Browser();
      await other.signIn(email);
      t += MINUTE + 1000;
      const [x, y] = [nextEmail(), nextEmail()];
      const answers = await Promise.all([browser.changeEmail(x), other.changeEmail(y)]);
      expect(answers.map((r) => r.statusCode).sort()).toEqual([200, 429]);
      await flush();
    }
  });

  it("a reset link asked for while the email changes does not work for the old address afterwards", async () => {
    for (let i = 0; i < 8; i++) {
      const { email, browser } = await signedIn();
      const token = await askFor(browser, nextEmail());
      const from = mail.sent.length;
      const [changed, reset] = await Promise.all([
        confirm(token),
        request("POST", "/v1/password-resets", { body: { email } }),
      ]);
      expect([changed.statusCode, reset.statusCode]).toEqual([200, 200]);
      await flush();
      for (const letter of lettersTo(email, from)) {
        const link = linkToken(letter.text, "password/reset");
        if (!link) continue;
        const res = await request("POST", "/v1/password-resets/complete", {
          body: { token: link, password: NEW_PASSWORD },
        });
        expect(code(res)).toBe("RESET_LINK_INVALID");
      }
    }
  });

  it("a password changed while the link is opened: the change is made before it or not at all, never an error", async () => {
    for (let i = 0; i < 6; i++) {
      const { email, browser } = await signedIn();
      const id = (await idOf(email))!;
      const next = nextEmail();
      const token = await askFor(browser, next);
      const [changed, password] = await Promise.all([confirm(token), browser.changePassword(NEW_PASSWORD)]);
      await flush();
      expect(password.statusCode).toBe(200);
      expect([200, 410]).toContain(changed.statusCode);
      expect(await addressOf(id)).toBe(changed.statusCode === 200 ? next : email);
      expect((await confirm(token)).statusCode).toBe(410);
    }
  });

  it("wrong passwords sent at once are all counted: the fifth ends the session", async () => {
    const { email, browser } = await signedIn();
    const cookie = browser.cookie;
    const answers = await Promise.all(
      Array.from({ length: 8 }, () =>
        request("POST", "/v1/profile/email", {
          body: { email: nextEmail(), currentPassword: WRONG },
          cookie,
        }),
      ),
    );
    expect(answers.filter((r) => r.statusCode === 403)).toHaveLength(4);
    expect(await openSessions((await idOf(email))!)).toBe(0);
    await flush();
  });
});

/** Runs `send` while the owner's transaction holds the account's row, then `meanwhile` in it, then commits. */
async function whileAccountHeld<T>(id: string, send: () => Promise<T>, meanwhile: () => Promise<unknown>) {
  await db.owner.query("BEGIN");
  let open = true;
  try {
    await db.owner.query(`SELECT 1 FROM identity.accounts WHERE id = $1 FOR UPDATE`, [id]);
    const answer = send();
    await new Promise((resolve) => setTimeout(resolve, 500));
    await meanwhile();
    await db.owner.query("COMMIT");
    open = false;
    return await answer;
  } finally {
    if (open) await db.owner.query("ROLLBACK");
  }
}

describe("ACC-05@accounts: what changes while a request waits for the account", () => {
  it("a change cancelled while its link is being opened is not made (as a reset, «Це був не я» or a new password does)", async () => {
    const { email, browser } = await signedIn();
    const id = (await idOf(email))!;
    const token = await askFor(browser, nextEmail());
    const res = await whileAccountHeld(
      id,
      () => confirm(token),
      () =>
        db.owner.query(`UPDATE identity.email_changes SET revoked_at = now() WHERE account_id = $1`, [id]),
    );
    expect([res.statusCode, code(res)]).toEqual([410, "EMAIL_LINK_INVALID"]);
    expect(await addressOf(id)).toBe(email);
  });

  it("a session ended while the request waits asks for nothing", async () => {
    const { email, browser } = await signedIn();
    const id = (await idOf(email))!;
    const from = mail.sent.length;
    const res = await whileAccountHeld(
      id,
      () => browser.changeEmail(nextEmail()),
      () =>
        db.owner.query(
          `UPDATE identity.sessions SET ended_at = $2, end_reason = 'password-change' WHERE account_id = $1`,
          [id, new Date(t)],
        ),
    );
    expect(res.statusCode).toBe(401);
    await flush();
    expect(mail.sent.slice(from)).toEqual([]);
    const { rows } = await db.owner.query(`SELECT 1 FROM identity.email_changes WHERE account_id = $1`, [id]);
    expect(rows).toEqual([]);
  });
});

describe("ACC-05@accounts: what is decided again when the link is opened, and the letters' limits", () => {
  it("an address taken off the family's list after the request is refused (ACC-01@accounts FR 16)", async () => {
    const { email, browser } = await signedIn();
    const id = (await idOf(email))!;
    const token = await askFor(browser, nextEmail());
    // The list is read at the start of the process: the waiting request is given an address outside it.
    await db.owner.query(
      `UPDATE identity.email_changes SET new_email = $2, new_email_normalized = $2 WHERE account_id = $1`,
      [id, "removed@outside.example.test"],
    );
    expect(code(await confirm(token))).toBe("EMAIL_LINK_INVALID");
    expect(await addressOf(id)).toBe(email);
  });

  it("two accounts that ask for one address within a minute send it one letter; both get the same answer", async () => {
    const [a, b] = [await signedIn(), await signedIn()];
    t += MINUTE + 1000;
    const next = nextEmail();
    const from = mail.sent.length;
    const [x, y] = [await a.browser.changeEmail(next), await b.browser.changeEmail(next)];
    await flush();
    expect(comparable(y)).toEqual(comparable(x));
    expect(lettersTo(next, from)).toHaveLength(1);
  });

  it("a request with a right password clears the failures; a locked address refuses the right password too", async () => {
    const { email, browser } = await signedIn();
    const other = new Browser();
    await other.signIn(email);
    for (let i = 0; i < 5; i++) await browser.changeEmail(nextEmail(), WRONG);
    const from = mail.sent.length;
    const locked = await other.changeEmail(nextEmail());
    expect([locked.statusCode, code(locked)]).toEqual([429, "SIGN_IN_LOCKED"]);
    await flush();
    expect(mail.sent.slice(from).every((m) => m.to === email)).toBe(true);
  });

  it("without a session nothing is asked for", async () => {
    const from = mail.sent.length;
    const res = await request("POST", "/v1/profile/email", {
      body: { email: nextEmail(), currentPassword: PASSWORD },
    });
    expect(res.statusCode).toBe(401);
    await flush();
    expect(mail.sent.slice(from)).toEqual([]);
  });

  it("a used link does not work again after the account came back to its first address", async () => {
    const { email, browser } = await signedIn();
    const id = (await idOf(email))!;
    const used = await askFor(browser, nextEmail());
    expect((await confirm(used)).statusCode).toBe(200);
    await changeTo(browser, email);
    expect(code(await confirm(used))).toBe("EMAIL_LINK_INVALID");
    expect(await addressOf(id)).toBe(email);
  });

  it("a request refused because the address was taken no longer waits in the profile", async () => {
    const { browser } = await signedIn();
    const next = nextEmail();
    const token = await askFor(browser, next);
    await signUp(next, NEW_PASSWORD);
    expect((await confirm(token)).statusCode).toBe(410);
    expect((await browser.profile()).json()).toMatchObject({ pendingEmail: null });
    await flush();
  });

  it("a sign-up screen opened with the old address sends nothing to the new one", async () => {
    const { email, browser } = await signedIn();
    const { registrationToken } = (await signUp(email, NEW_PASSWORD)).json() as { registrationToken: string };
    await flush();
    const next = nextEmail();
    await changeTo(browser, next);
    t += MINUTE + 1000;
    const from = mail.sent.length;
    const res = await request("POST", "/v1/registrations/resend", { body: { registrationToken } });
    expect(res.statusCode).toBe(200);
    await flush();
    expect(mail.sent.slice(from)).toEqual([]);
  });
});
