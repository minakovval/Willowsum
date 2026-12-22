import { createHash } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { mountApi } from "../../api.ts";
import { syntheticCaptchaVerifier, SYNTHETIC_CAPTCHA_PASS } from "../../platform/adapters/captcha/index.ts";
import { syntheticMailSender } from "../../platform/adapters/mail/index.ts";
import { httpBreachedPasswords } from "../../platform/adapters/password-breach/index.ts";
import { recordingFetch } from "../../platform/adapters/testing.ts";
import { buildServer } from "../../platform/process/server.ts";
import { fakeFlags } from "../../../test/http.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "../../../test/real-modules.ts";
import { createAuditLog } from "../audit/index.ts";
import { passwordChangedInProfileLetter } from "./domain/index.ts";
import { createIdentityServices } from "./index.ts";

/**
 * NFR-01@accounts FR 6, ACC-01@accounts FR 20 and ACC-05@accounts FR 6 on a real PostgreSQL through the real API:
 * a new password at sign-up, reset and change is looked up in the breached-password base. The provider is the real
 * HTTP adapter over a recording fetch: no test reaches the network.
 */
const WEB = "http://localhost:5173";
const PASSWORD = "synthetic lower case words";
const NEW_PASSWORD = "another synthetic passphrase";
const WRONG = "a wrong synthetic password";
const LEAKED = ["synthetic", "leaked", "passphrase"].join(" ");
const CHROME_WINDOWS =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const FIREFOX_LINUX = "Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0";
/** The family's list (FR 16): every address the tests sign up, plus one that stays outside it. */
const LISTED = Array.from({ length: 40 }, (_, i) => i + 1).flatMap((n) =>
  ["new", "taken", "nothing", "reset", "change", "down", "wrong"].map((l) => `breach-${l}.${n}@example.test`),
);

const sha1 = (text: string) => createHash("sha1").update(text).digest("hex").toUpperCase();
let down = false;
const provider = recordingFetch((req) => {
  if (down) return new Response("", { status: 503 });
  const prefix = new URL(req.url).pathname.split("/").at(-1)!;
  const lines = [`${"0".repeat(35)}:3`];
  if (sha1(LEAKED).startsWith(prefix)) lines.push(`${sha1(LEAKED).slice(5)}:41`);
  return new Response(lines.join("\r\n"), { status: 200 });
});

let db: RealModulesDatabase;
let app: ReturnType<typeof buildServer>;
let t = Date.UTC(2026, 11, 22, 10, 0, 0, 0);
const mail = syntheticMailSender();
const pending: Promise<void>[] = [];
const flush = () => Promise.all(pending.splice(0));

let ipCounter = 0;
const nextIp = () => `192.0.2.${(++ipCounter % 250) + 1}`;
let seq = 0;
const nextEmail = (label: string) => `breach-${label}.${++seq}@example.test`;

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
}

async function confirmedAccount(label: string): Promise<string> {
  const email = nextEmail(label);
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

async function signedIn(label: string) {
  const email = await confirmedAccount(label);
  const browser = new Browser();
  expect((await browser.signIn(email)).json()).toEqual({ status: "signed-in" });
  return { email, browser };
}

const lettersTo = (email: string, from = 0) => mail.sent.slice(from).filter((m) => m.to === email);
const code = (res: Res) => (res.json() as { code?: string }).code;

const signUp = (email: string, password: string) =>
  request("POST", "/v1/registrations", {
    body: { name: "Олена Синтетична", email, password, captchaToken: SYNTHETIC_CAPTCHA_PASS },
  });

/** The reset token from the letter a reset request sends. */
async function resetToken(email: string): Promise<string> {
  expect((await request("POST", "/v1/password-resets", { body: { email } })).statusCode).toBe(200);
  await flush();
  return /\/password\/reset\?token=([A-Za-z0-9_-]{43})/.exec(lettersTo(email).at(-1)!.text)![1]!;
}
const completeReset = (token: string, password: string) =>
  request("POST", "/v1/password-resets/complete", { body: { token, password } });

const stored = async (email: string) =>
  (
    await db.owner.query<{ password_hash: string }>(
      `SELECT password_hash FROM identity.accounts WHERE email_normalized = $1`,
      [email],
    )
  ).rows;
const comparable = (res: Res) => ({
  status: res.statusCode,
  body: res.body.replace(/"supportId":"[0-9a-f]{32}",?/, ""),
});

beforeAll(async () => {
  db = await setupRealModules(4);
  const spaces = householdSpaces(db);
  const services = createIdentityServices({
    mail,
    captcha: syntheticCaptchaVerifier(),
    breaches: httpBreachedPasswords({
      baseUrl: "https://breach.test",
      fetch: provider.fetch,
      // The breaker stays closed: each test sees its own provider's answer.
      policy: { breaker: { failureThreshold: 1000 } },
    }),
    audit: createAuditLog(db.databases.for("audit")),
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

beforeEach(() => {
  t += 2 * 60 * 60 * 1000;
  down = false;
});

describe("ACC-01@accounts FR 20 and NFR-01@accounts FR 6: a new account's password", () => {
  it("ACC-01@accounts AC3: a leaked password is refused with its own explanation; no account, no letter", async () => {
    const email = nextEmail("new");
    const before = provider.requests.length;
    const res = await signUp(email, LEAKED);
    await flush();
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({
      code: "PASSWORD_BREACHED",
      title: "This password was found in data leaks; choose another one",
    });
    expect(await stored(email)).toEqual([]);
    expect(lettersTo(email)).toEqual([]);
    // Only the five-character prefix left the server.
    expect(provider.requests.slice(before).map((r) => r.url)).toEqual([
      `https://breach.test/range/${sha1(LEAKED).slice(0, 5)}`,
    ]);
  });

  it("ACC-01@accounts FR 16, AC26: the refusal is the same for an address on the list, outside it or taken", async () => {
    const taken = await confirmedAccount("taken");
    const answers = [];
    for (const email of [nextEmail("new"), "guest@example.test", taken])
      answers.push(comparable(await signUp(email, LEAKED)));
    expect(answers[1]).toEqual(answers[0]);
    expect(answers[2]).toEqual(answers[0]);
    expect(await stored("guest@example.test")).toEqual([]);
  });

  it("NFR-01@accounts FR 6: under 12 characters is refused before the provider is asked", async () => {
    const before = provider.requests.length;
    const res = await signUp(nextEmail("new"), "elevenchars");
    expect(res.statusCode).toBe(400);
    expect(code(res)).toBe("VALIDATION_FAILED");
    expect(provider.requests).toHaveLength(before);
  });

  it("NFR-01@accounts FR 6: the provider unavailable → 503 with Retry-After, the same for every address, nothing stored", async () => {
    const email = nextEmail("down");
    down = true;
    const res = await signUp(email, PASSWORD);
    const outside = await signUp("guest@example.test", PASSWORD);
    await flush();
    expect(res.statusCode).toBe(503);
    expect(code(res)).toBe("PASSWORD_CHECK_UNAVAILABLE");
    expect(res.headers["retry-after"]).toBe("60");
    expect(comparable(outside)).toEqual(comparable(res));
    expect(await stored(email)).toEqual([]);
    expect(lettersTo(email)).toEqual([]);
  });
});

describe("NFR-01@accounts FR 6: a password set with a reset link", () => {
  it("leaked or unchecked: refused; the password, the sessions and the link stay; then a good one works", async () => {
    const { email, browser } = await signedIn("reset");
    const token = await resetToken(email);
    const before = await stored(email);
    const refused = await completeReset(token, LEAKED);
    expect(refused.statusCode).toBe(400);
    expect(code(refused)).toBe("PASSWORD_BREACHED");
    down = true;
    const unchecked = await completeReset(token, NEW_PASSWORD);
    expect(unchecked.statusCode).toBe(503);
    expect(code(unchecked)).toBe("PASSWORD_CHECK_UNAVAILABLE");
    down = false;
    expect(await stored(email)).toEqual(before);
    expect((await browser.session()).statusCode).toBe(200);
    expect((await completeReset(token, NEW_PASSWORD)).json()).toEqual({ status: "password-changed" });
  });
});

describe("ACC-05@accounts FR 6, AC13: the password change in the profile", () => {
  it("ACC-05@accounts AC13: short, leaked or unchecked new password → refused, nothing changes and nothing is counted", async () => {
    const { email, browser } = await signedIn("change");
    const other = new Browser(FIREFOX_LINUX);
    await other.signIn(email);
    const before = await stored(email);
    const short = await browser.changePassword("elevenchars");
    expect(code(short)).toBe("VALIDATION_FAILED");
    // Six times, with a wrong current password: more than the limit of five, yet nothing is checked or counted.
    for (let i = 0; i < 6; i++)
      expect(code(await browser.changePassword(LEAKED, WRONG))).toBe("PASSWORD_BREACHED");
    down = true;
    const unchecked = await browser.changePassword(NEW_PASSWORD);
    expect(unchecked.statusCode).toBe(503);
    expect(code(unchecked)).toBe("PASSWORD_CHECK_UNAVAILABLE");
    down = false;
    expect(await stored(email)).toEqual(before);
    expect((await other.session()).statusCode).toBe(200);
    expect((await new Browser().signIn(email)).json()).toEqual({ status: "signed-in" });
  });

  it("ACC-05@accounts FR 6, AC13: with the current password alone the change ends the other sessions at once, keeps this one and sends a letter", async () => {
    const { email, browser } = await signedIn("change");
    const other = new Browser(FIREFOX_LINUX);
    await other.signIn(email);
    await flush();
    const from = mail.sent.length;
    const res = await browser.changePassword(NEW_PASSWORD);
    await flush();
    expect(res.json()).toEqual({ status: "password-changed" });
    // No time passes: well inside the 60 s of the criterion.
    expect((await other.session()).json()).toMatchObject({
      code: "SESSION_ENDED",
      sessionEndReason: "ended-elsewhere",
    });
    expect((await browser.session()).statusCode).toBe(200);
    const letters = lettersTo(email, from);
    expect(letters.map((m) => m.subject)).toEqual([passwordChangedInProfileLetter("x", "y").subject]);
  });

  it("ACC-05@accounts FR 6: a wrong current password counts with the failed sign-ins (one limit of 5)", async () => {
    const { email, browser } = await signedIn("wrong");
    const stranger = new Browser(FIREFOX_LINUX);
    for (let i = 0; i < 2; i++) await stranger.signIn(email, WRONG);
    for (let i = 0; i < 2; i++)
      expect(code(await browser.changePassword(NEW_PASSWORD, WRONG))).toBe("STEP_UP_PASSWORD_INVALID");
    expect(code(await browser.changePassword(NEW_PASSWORD, WRONG))).toBe("SIGN_IN_LOCKED");
  });
});
