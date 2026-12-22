import { createHash, randomBytes } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mountApi } from "../../api.ts";
import { syntheticCaptchaVerifier, SYNTHETIC_CAPTCHA_PASS } from "../../platform/adapters/captcha/index.ts";
import { syntheticMailSender } from "../../platform/adapters/mail/index.ts";
import { syntheticBreachedPasswords } from "../../platform/adapters/password-breach/index.ts";
import { buildServer } from "../../platform/process/server.ts";
import { fakeFlags } from "../../../test/http.ts";
import { leakText } from "../../../test/leak-text.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "../../../test/real-modules.ts";
import { createAuditLog } from "../audit/index.ts";
import { createIdentityMaintenance, createIdentityServices } from "./index.ts";

/**
 * The email change of ACC-05@accounts FR 4, 5 (NFR-01@accounts FR 12, AC7) on a real PostgreSQL through the real API.
 */
const WEB = "http://localhost:5173";
const PASSWORD = "synthetic lower case words";
const NEW_PASSWORD = "another synthetic passphrase";
const WRONG = "a wrong synthetic password";
const CHROME_WINDOWS =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const FIREFOX_LINUX = "Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0";
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
/** The family's list (ACC-01 FR 16): every address the tests use, but not `@outside.example.test`. */
const LISTED = Array.from({ length: 120 }, (_, i) => `mail.${i + 1}@example.test`);

let db: RealModulesDatabase;
let app: ReturnType<typeof buildServer>;
let maintenance: ReturnType<typeof createIdentityMaintenance>;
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
const cancel = (token: string) => request("POST", "/v1/email-changes/cancel", { body: { token } });

/** Asks for the change (after the letter limit's minute) and returns the token sent to the new address. */
async function askFor(browser: Browser, email: string): Promise<string> {
  t += MINUTE + 1000;
  const res = await browser.changeEmail(email);
  expect(res.json()).toEqual({ status: "check-new-mailbox" });
  await flush();
  return lastToken(email, "email/confirm");
}

/** A whole change by the browser's account; returns the cancel token sent to the old address. */
async function changeTo(browser: Browser, from: string, to: string): Promise<string> {
  const res = await confirm(await askFor(browser, to));
  expect(res.json()).toEqual({ status: "email-changed" });
  await flush();
  return lastToken(from, "email/cancel");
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
  maintenance = createIdentityMaintenance({ db: db.databases.for("identity"), audit, spaces, now: () => t });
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

describe("ACC-05@accounts: asking for an email change", () => {
  it("ACC-05@accounts AC5, AC14: the current password sends the link to the new address; a wrong one sends nothing; the old address signs in until it is opened", async () => {
    const { email, browser } = await signedIn();
    const next = nextEmail();
    const from = mail.sent.length;

    const wrong = await browser.changeEmail(next, WRONG);
    expect([wrong.statusCode, code(wrong)]).toEqual([403, "STEP_UP_PASSWORD_INVALID"]);
    await flush();
    expect(mail.sent.slice(from)).toEqual([]);

    const res = await browser.changeEmail(next);
    expect([res.statusCode, res.json()]).toEqual([200, { status: "check-new-mailbox" }]);
    await flush();
    expect(mail.sent.slice(from).map((m) => m.to)).toEqual([next]);
    const token = lastToken(next, "email/confirm");
    expect(token).toBeDefined();
    expect((await browser.profile()).json()).toMatchObject({ email, pendingEmail: next });
    expect((await new Browser().signIn(email)).json()).toEqual({ status: "signed-in" });
    expect((await new Browser().signIn(next)).statusCode).toBe(401);
    // Stored only hashed.
    const { rows } = await db.owner.query<{ confirm_token_digest: Buffer }>(
      `SELECT confirm_token_digest FROM identity.email_changes WHERE new_email_normalized = $1`,
      [next],
    );
    expect(rows[0]!.confirm_token_digest).toEqual(createHash("sha256").update(token).digest());
    expect(leakText(res.body)).not.toContain(token);
  });

  it("ACC-05@accounts AC6: the current address or an invalid one is named, and no letter goes", async () => {
    const { email, browser } = await signedIn();
    const from = mail.sent.length;
    const same = await browser.changeEmail(` ${email.toUpperCase()} `);
    expect([same.statusCode, code(same)]).toEqual([400, "EMAIL_UNCHANGED"]);
    const invalid = await browser.changeEmail("not-an-address");
    expect([invalid.statusCode, code(invalid)]).toEqual([400, "EMAIL_INVALID"]);
    await flush();
    expect(mail.sent.slice(from)).toEqual([]);
    expect((await browser.profile()).json()).toMatchObject({ pendingEmail: null });
  });

  it("ACC-05@accounts EC2: a second request before the first is confirmed leaves only the last link working", async () => {
    const { browser } = await signedIn();
    const [first, second] = [nextEmail(), nextEmail()];
    const firstToken = await askFor(browser, first);
    const secondToken = await askFor(browser, second);
    expect(code(await confirm(firstToken))).toBe("EMAIL_LINK_INVALID");
    expect((await confirm(secondToken)).json()).toEqual({ status: "email-changed" });
  });

  it("ACC-05@accounts AC11: an address of another account gets the same answer; nothing changes and its owner is told", async () => {
    const owner = await confirmedAccount();
    // An address that waits for its confirmation is taken too.
    const unconfirmed = nextEmail();
    await signUp(unconfirmed, NEW_PASSWORD);
    await flush();
    const answers: unknown[] = [];
    for (const taken of [nextEmail(), owner, unconfirmed]) {
      const { email, browser } = await signedIn();
      const from = mail.sent.length;
      t += MINUTE + 1000;
      const res = await browser.changeEmail(taken);
      await flush();
      answers.push(comparable(res));
      expect(mail.sent.slice(from).map((m) => m.to)).toEqual([taken]);
      expect((await browser.profile()).json()).toMatchObject({ email, pendingEmail: taken });
      if (answers.length > 1) {
        const letter = mail.sent.at(-1)!;
        expect(letter.subject).toBe("Спроба використати вашу адресу у Willowsum");
        expect(letter.text).not.toContain("email/confirm");
        expect(letter.text).not.toContain(email);
      }
    }
    expect(answers[1]).toEqual(answers[0]);
    expect(answers[2]).toEqual(answers[0]);
  });

  it("an address outside the family's list gets the same answer and no letter (ACC-01@accounts FR 16)", async () => {
    const { browser } = await signedIn();
    const from = mail.sent.length;
    const res = await browser.changeEmail("someone@outside.example.test");
    expect(res.json()).toEqual({ status: "check-new-mailbox" });
    await flush();
    expect(mail.sent.slice(from)).toEqual([]);
  });

  it("one request a minute and five an hour per account", async () => {
    const { browser } = await signedIn();
    expect((await browser.changeEmail(nextEmail())).statusCode).toBe(200);
    const again = await browser.changeEmail(nextEmail());
    expect([again.statusCode, again.headers["retry-after"]]).toEqual([429, "60"]);
    for (let i = 0; i < 4; i++) {
      t += MINUTE + 1000;
      expect((await browser.changeEmail(nextEmail())).statusCode).toBe(200);
    }
    t += MINUTE + 1000;
    expect((await browser.changeEmail(nextEmail())).statusCode).toBe(429);
    await flush();
  });

  it("ACC-05@accounts AC15, NFR-01@accounts FR 12: the fifth wrong password ends the session, changes nothing, writes to the current address and asks a CAPTCHA next", async () => {
    const { email, browser } = await signedIn();
    const next = nextEmail();
    for (let i = 0; i < 4; i++) expect((await browser.changeEmail(next, WRONG)).statusCode).toBe(403);
    const from = mail.sent.length;
    const fifth = await browser.changeEmail(next, WRONG);
    expect([fifth.statusCode, code(fifth)]).toEqual([429, "SIGN_IN_LOCKED"]);
    expect(fifth.headers["retry-after"]).toBe("900");
    expect(browser.cookie).toBeUndefined();
    await flush();
    expect(mail.sent.slice(from).map((m) => m.to)).toEqual([email]);
    expect(await openSessions((await idOf(email))!)).toBe(0);
    expect(await idOf(next)).toBeUndefined();
    t += 16 * MINUTE;
    expect(code(await new Browser().signIn(email))).toBe("CAPTCHA_REQUIRED");
  });
});

describe("ACC-05@accounts: the confirmation link", () => {
  it("ACC-05@accounts AC7, NFR-01@accounts AC7: it changes the email, audits both values and sends the old address a cancel link", async () => {
    const { email, browser } = await signedIn();
    const id = (await idOf(email))!;
    const next = nextEmail();
    const token = await askFor(browser, next);
    const from = mail.sent.length;
    const res = await confirm(token);
    expect([res.statusCode, res.json()]).toEqual([200, { status: "email-changed" }]);
    await flush();
    expect(await addressOf(id)).toBe(next);
    expect(mail.sent.slice(from).map((m) => [m.to, m.subject])).toEqual([
      [email, "Вашу адресу email змінено"],
    ]);
    expect(lastToken(email, "email/cancel")).toBeDefined();
    expect((await browser.profile()).json()).toMatchObject({ email: next, pendingEmail: null });
    expect((await new Browser().signIn(next)).json()).toEqual({ status: "signed-in" });
    expect((await new Browser().signIn(email)).statusCode).toBe(401);
    const space = (await householdSpaces(db).membershipOf(id))!.householdId;
    const entries = await createAuditLog(db.databases.for("audit")).entriesFor(space, {
      type: "identity.account",
      id,
    });
    expect(entries.flatMap((e) => e.changes)).toContainEqual(
      expect.objectContaining({ field: "email", before: email, after: next }),
    );
  });

  it("ACC-05@accounts AC10: a used, replaced, expired or unknown link is one «Посилання недійсне» and changes nothing", async () => {
    const { browser, email } = await signedIn();
    const id = (await idOf(email))!;
    const next = nextEmail();
    const used = await askFor(browser, next);
    expect((await confirm(used)).statusCode).toBe(200);
    const expired = await askFor(browser, nextEmail());
    t += 24 * HOUR;
    const answers = [];
    for (const token of [used, expired, randomBytes(32).toString("base64url")]) {
      const res = await confirm(token);
      expect([res.statusCode, code(res)]).toEqual([410, "EMAIL_LINK_INVALID"]);
      answers.push(comparable(res));
    }
    expect(new Set(answers.map((a) => JSON.stringify(a))).size).toBe(1);
    expect(await addressOf(id)).toBe(next);
    // A mail scanner that fetches the link changes nothing: there is no GET.
    expect((await request("GET", `/v1/email-changes/confirm?token=${used}`)).statusCode).toBe(404);
  });

  it("links sent to the old address stop working with the change", async () => {
    const { email, browser } = await signedIn();
    await request("POST", "/v1/password-resets", { body: { email } });
    await flush();
    const reset = lastToken(email, "password/reset");
    await new Browser(FIREFOX_LINUX).signIn(email);
    await flush();
    const notMe = lastToken(email, "not-me");
    expect(notMe).toBeDefined();
    await changeTo(browser, email, nextEmail());
    expect(
      code(
        await request("POST", "/v1/password-resets/complete", {
          body: { token: reset, password: NEW_PASSWORD },
        }),
      ),
    ).toBe("RESET_LINK_INVALID");
    expect(code(await request("POST", "/v1/not-me-links/confirm", { body: { token: notMe } }))).toBe(
      "NOT_ME_LINK_INVALID",
    );
  });

  it("ACC-05@accounts AC11: an address taken between the request and the confirmation is refused, saying nothing of who has it", async () => {
    const { email, browser } = await signedIn();
    const next = nextEmail();
    const token = await askFor(browser, next);
    await signUp(next, NEW_PASSWORD);
    await flush();
    const res = await confirm(token);
    expect([res.statusCode, code(res)]).toEqual([410, "EMAIL_LINK_INVALID"]);
    expect(leakText(res.body)).not.toContain(next);
    expect((await new Browser().signIn(email)).json()).toEqual({ status: "signed-in" });
  });

  it("two accounts that reach one address at once: the loser gets the same answer, not an error", async () => {
    const { email, browser } = await signedIn();
    const next = nextEmail();
    const token = await askFor(browser, next);
    const other = new pg.Client({ connectionString: db.url });
    await other.connect();
    try {
      await other.query("BEGIN");
      await other.query(
        `INSERT INTO identity.accounts (email, email_normalized, display_name, password_hash, created_at, updated_at)
         SELECT $1, $1, 'Інший Синтетичний', password_hash, now(), now() FROM identity.accounts LIMIT 1`,
        [next],
      );
      const answer = confirm(token);
      // The confirmation waits on the unique index for the other transaction.
      await new Promise((resolve) => setTimeout(resolve, 500));
      await other.query("COMMIT");
      const res = await answer;
      expect([res.statusCode, code(res)]).toEqual([410, "EMAIL_LINK_INVALID"]);
    } finally {
      await other.end();
    }
    expect((await new Browser().signIn(email)).json()).toEqual({ status: "signed-in" });
  });

  it("ACC-05@accounts AC12: «Це був не я» cancels the waiting change", async () => {
    const { email, browser } = await signedIn();
    const token = await askFor(browser, nextEmail());
    await new Browser(FIREFOX_LINUX).signIn(email);
    await flush();
    const notMe = lastToken(email, "not-me");
    expect((await request("POST", "/v1/not-me-links/confirm", { body: { token: notMe } })).statusCode).toBe(
      200,
    );
    expect(code(await confirm(token))).toBe("EMAIL_LINK_INVALID");
  });

  it("a password change or reset cancels the waiting change (NFR-01@accounts FR 12)", async () => {
    const { email, browser } = await signedIn();
    const changed = await askFor(browser, nextEmail());
    expect((await browser.changePassword(NEW_PASSWORD)).statusCode).toBe(200);
    expect(code(await confirm(changed))).toBe("EMAIL_LINK_INVALID");
    t += MINUTE + 1000;
    const next = nextEmail();
    expect((await browser.changeEmail(next, NEW_PASSWORD)).statusCode).toBe(200);
    await flush();
    const reset = lastToken(next, "email/confirm");
    await request("POST", "/v1/password-resets", { body: { email } });
    await flush();
    const res = await request("POST", "/v1/password-resets/complete", {
      body: { token: lastToken(email, "password/reset"), password: PASSWORD },
    });
    expect(res.statusCode).toBe(200);
    expect(code(await confirm(reset))).toBe("EMAIL_LINK_INVALID");
  });
});

describe("ACC-05@accounts: the cancel link", () => {
  it("ACC-05@accounts AC8, NFR-01@accounts AC7: within 72 h it restores the old address, ends every session and asks a new password", async () => {
    const { email, browser } = await signedIn();
    const id = (await idOf(email))!;
    const next = nextEmail();
    const token = await changeTo(browser, email, next);
    await request("POST", "/v1/password-resets", { body: { email: next } });
    await flush();
    const attackersReset = lastToken(next, "password/reset");
    const thief = new Browser();
    await thief.signIn(next);
    t += 72 * HOUR - 2 * MINUTE;
    await thief.signIn(next);
    const from = mail.sent.length;
    const res = await thief.send("POST", "/v1/email-changes/cancel", { token });
    expect([res.statusCode, res.json()]).toEqual([200, { status: "email-restored" }]);
    expect(thief.cookie).toBeUndefined();
    await flush();
    expect(await addressOf(id)).toBe(email);
    expect(await openSessions(id)).toBe(0);
    expect(mail.sent.slice(from).map((m) => m.to)).toEqual([email]);
    expect(code(await new Browser().signIn(email))).toBe("PASSWORD_RESET_REQUIRED");
    const complete = (t_: string) =>
      request("POST", "/v1/password-resets/complete", { body: { token: t_, password: NEW_PASSWORD } });
    expect(code(await complete(attackersReset))).toBe("RESET_LINK_INVALID");
    expect((await complete(lastToken(email, "password/reset"))).statusCode).toBe(200);
    expect((await new Browser().signIn(email, NEW_PASSWORD)).json()).toEqual({ status: "signed-in" });
    // AC10: the used link.
    expect(code(await cancel(token))).toBe("EMAIL_LINK_INVALID");
  });

  it("ACC-05@accounts AC9: after 72 h the link is «Посилання недійсне» and the change stays", async () => {
    const { email, browser } = await signedIn();
    const id = (await idOf(email))!;
    const next = nextEmail();
    const token = await changeTo(browser, email, next);
    t += 72 * HOUR;
    const res = await cancel(token);
    expect([res.statusCode, code(res)]).toEqual([410, "EMAIL_LINK_INVALID"]);
    expect(await addressOf(id)).toBe(next);
  });

  it("A→B→C: the link sent to A restores A and ends the later links; the link sent to B cannot defeat it", async () => {
    const { email: a, browser } = await signedIn();
    const id = (await idOf(a))!;
    const [b, c, d, e] = [nextEmail(), nextEmail(), nextEmail(), nextEmail()];
    const fromA = await changeTo(browser, a, b);
    const fromB = await changeTo(browser, b, c);
    // The holder of B's mailbox uses their link first: A's still works.
    expect((await cancel(fromB)).statusCode).toBe(200);
    expect(await addressOf(id)).toBe(b);
    expect((await cancel(fromA)).statusCode).toBe(200);
    expect(await addressOf(id)).toBe(a);

    const second = await signedIn();
    const secondId = (await idOf(second.email))!;
    const first = await changeTo(second.browser, second.email, d);
    const later = await changeTo(second.browser, d, e);
    expect((await cancel(first)).statusCode).toBe(200);
    expect(code(await cancel(later))).toBe("EMAIL_LINK_INVALID");
    expect(await addressOf(secondId)).toBe(second.email);
  });

  it("the old address stays reserved for its account while the link works", async () => {
    const { email, browser } = await signedIn();
    const id = (await idOf(email))!;
    const token = await changeTo(browser, email, nextEmail());

    const fresh = nextEmail();
    const from = mail.sent.length;
    const taken = await signUp(email, NEW_PASSWORD);
    const free = await signUp(fresh, NEW_PASSWORD);
    await flush();
    const shape = (res: Res) => [res.statusCode, Object.keys(res.json() as object)];
    expect(shape(taken)).toEqual(shape(free));
    expect(await idOf(email)).toBeUndefined();
    expect(mail.sent.slice(from).map((m) => m.to)).toEqual([fresh]);

    const other = await signedIn();
    const sent = mail.sent.length;
    expect((await other.browser.changeEmail(email)).json()).toEqual({ status: "check-new-mailbox" });
    await flush();
    expect(mail.sent.slice(sent)).toEqual([]);

    expect((await cancel(token)).statusCode).toBe(200);
    expect(await addressOf(id)).toBe(email);
  });

  it("the daily task deletes a request once its links stop working, not before", async () => {
    const { email, browser } = await signedIn();
    const token = await changeTo(browser, email, nextEmail());
    const rows = async () =>
      (await db.owner.query(`SELECT 1 FROM identity.email_changes WHERE old_email_normalized = $1`, [email]))
        .rows.length;
    t += 71 * HOUR;
    await maintenance.dailyCleanup();
    expect(await rows()).toBe(1);
    t += 2 * HOUR;
    await maintenance.dailyCleanup();
    expect(await rows()).toBe(0);
    expect(code(await cancel(token))).toBe("EMAIL_LINK_INVALID");
  });
});
