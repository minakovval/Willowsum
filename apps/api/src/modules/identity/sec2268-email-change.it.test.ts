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
 * Security review of #2268: the email change of ACC-05@accounts FR 4 (NFR-01@accounts FR 12) on a real PostgreSQL.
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

const addressOf = async (accountId: string) =>
  (await db.owner.query<{ email: string }>(`SELECT email FROM identity.accounts WHERE id = $1`, [accountId]))
    .rows[0]!.email;
const idOf = async (email: string) =>
  (
    await db.owner.query<{ id: string }>(`SELECT id FROM identity.accounts WHERE email_normalized = $1`, [
      email,
    ])
  ).rows[0]?.id;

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

describe("ACC-05@accounts: security review of #2268", () => {
  it("ACC-05@accounts AC15: failed sign-ins and wrong passwords of the email change share one counter", async () => {
    const { email, browser } = await signedIn();
    for (let i = 0; i < 2; i++) expect((await new Browser().signIn(email, WRONG)).statusCode).toBe(401);
    for (let i = 0; i < 2; i++) expect((await browser.changeEmail(nextEmail(), WRONG)).statusCode).toBe(403);
    expect(code(await browser.changeEmail(nextEmail(), WRONG))).toBe("SIGN_IN_LOCKED");
    expect(code(await new Browser().signIn(email))).toBe("SIGN_IN_LOCKED");
  });

  it("a sign-up and a confirmation that reach one address at once: one account has it, no error", async () => {
    for (let i = 0; i < 8; i++) {
      const { email, browser } = await signedIn();
      const id = (await idOf(email))!;
      const next = nextEmail();
      const token = await askFor(browser, next);
      const [res, up] = await Promise.all([confirm(token), signUp(next, NEW_PASSWORD)]);
      await flush();
      expect(up.statusCode).toBe(200);
      expect([200, 410]).toContain(res.statusCode);
      expect((await idOf(next)) === id).toBe(res.statusCode === 200);
    }
  });

  it("«Це був не я» at the moment of the confirmation: never an error; the account keeps one address", async () => {
    for (let i = 0; i < 8; i++) {
      const { email, browser } = await signedIn();
      const id = (await idOf(email))!;
      const next = nextEmail();
      const token = await askFor(browser, next);
      await new Browser("Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0").signIn(
        email,
      );
      await flush();
      const notMe = lastToken(email, "not-me");
      const [res, secured] = await Promise.all([
        confirm(token),
        request("POST", "/v1/not-me-links/confirm", { body: { token: notMe } }),
      ]);
      await flush();
      expect([res.statusCode, secured.statusCode].sort()).toEqual([200, 410]);
      expect(await addressOf(id)).toBe(res.statusCode === 200 ? next : email);
    }
  });

  it("two accounts that ask for each other's addresses: neither changes, no error", async () => {
    const [a, b] = [await signedIn(), await signedIn()];
    t += MINUTE + 1000;
    expect((await a.browser.changeEmail(b.email)).statusCode).toBe(200);
    expect((await b.browser.changeEmail(a.email)).statusCode).toBe(200);
    await flush();
    expect(linkToken(lettersTo(a.email).at(-1)!.text, "email/confirm")).toBeUndefined();
    expect(linkToken(lettersTo(b.email).at(-1)!.text, "email/confirm")).toBeUndefined();
  });

  it("a waiting request made for another address of the account is refused", async () => {
    const { email, browser } = await signedIn();
    const id = (await idOf(email))!;
    const token = await askFor(browser, nextEmail());
    const moved = nextEmail();
    await db.owner.query(`UPDATE identity.accounts SET email = $2, email_normalized = $2 WHERE id = $1`, [
      id,
      moved,
    ]);
    expect(code(await confirm(token))).toBe("EMAIL_LINK_INVALID");
    expect(await addressOf(id)).toBe(moved);
  });

  const routes: [string, (browser: Browser) => Promise<Res>][] = [
    ["the email change", (b) => b.changeEmail(nextEmail(), WRONG)],
    ["the password change", (b) => b.changePassword(NEW_PASSWORD, WRONG)],
    ["the step-up", (b) => b.send("POST", "/v1/session/step-up", { action: "clear-data", password: WRONG })],
  ];
  for (const [name, wrongPassword] of routes)
    it(`a wrong password of ${name} sent while the address changes counts on the new address`, async () => {
      const { email, browser } = await signedIn();
      const id = (await idOf(email))!;
      const moved = nextEmail();
      const first = await whileAccountHeld(
        id,
        () => wrongPassword(browser),
        () =>
          db.owner.query(`UPDATE identity.accounts SET email = $2, email_normalized = $2 WHERE id = $1`, [
            id,
            moved,
          ]),
      );
      const statuses = [first.statusCode];
      for (let i = 0; i < 4; i++) statuses.push((await browser.changeEmail(nextEmail(), WRONG)).statusCode);
      await flush();
      expect(statuses).toEqual([403, 403, 403, 403, 429]);
    });
});
