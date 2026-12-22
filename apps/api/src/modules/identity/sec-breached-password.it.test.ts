import { createHash } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { mountApi } from "../../api.ts";
import { syntheticCaptchaVerifier, SYNTHETIC_CAPTCHA_PASS } from "../../platform/adapters/captcha/index.ts";
import { syntheticMailSender } from "../../platform/adapters/mail/index.ts";
import { httpBreachedPasswords } from "../../platform/adapters/password-breach/index.ts";
import { recordingFetch } from "../../platform/adapters/testing.ts";
import { buildServer } from "../../platform/process/server.ts";
import { exportedText, testTelemetryForFile } from "../../platform/telemetry/testing.ts";
import { fakeFlags } from "../../../test/http.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "../../../test/real-modules.ts";
import { createAuditLog } from "../audit/index.ts";
import { createIdentityServices } from "./index.ts";

/**
 * Security review of the breached-password check (NFR-01@accounts FR 6): the order of the guards around the outgoing
 * call, what happens while it is waited for, the form of the password that is looked up, and telemetry of the whole
 * request. The provider is the real HTTP adapter over a recording fetch: no test reaches the network.
 */
const WEB = "http://localhost:5173";
const PASSWORD = "synthetic lower case words";
const NEW_PASSWORD = "another synthetic passphrase";
const LEAKED = ["synthetic", "leaked", "passphrase"].join(" ");
const CHROME_WINDOWS =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
/** The family's list (FR 16): every address the tests sign up, plus one that stays outside it. */
const LISTED = Array.from({ length: 40 }, (_, i) => i + 1).flatMap((n) =>
  ["order", "race", "form", "log"].map((l) => `breach-${l}.${n}@example.test`),
);

const sha1 = (text: string) => createHash("sha1").update(text).digest("hex").toUpperCase();
let down = false;
/** Runs once while the provider is being asked: something that happens during the wait. */
let during: (() => Promise<void>) | undefined;
const provider = recordingFetch(async (req) => {
  const task = during;
  during = undefined;
  await task?.();
  if (down) return new Response("", { status: 503 });
  const prefix = new URL(req.url).pathname.split("/").at(-1)!;
  const lines = [`${"0".repeat(35)}:3`];
  if (sha1(LEAKED).startsWith(prefix)) lines.push(`${sha1(LEAKED).slice(5)}:41`);
  return new Response(lines.join("\r\n"), { status: 200 });
});

let db: RealModulesDatabase;
let app: ReturnType<typeof buildServer>;
let t = Date.UTC(2026, 11, 22, 10, 0, 0, 0);
const telemetry = testTelemetryForFile();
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
  options: { body?: unknown; cookie?: string | undefined; userAgent?: string; ip?: string } = {},
) {
  return app.inject({
    method,
    url,
    remoteAddress: options.ip ?? nextIp(),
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
  during = undefined;
});

describe("NFR-01@accounts FR 6: the provider is asked only after the guards of the request", () => {
  it("sign-up: not without a CAPTCHA, and not past the 5 sign-ups an hour of an address", async () => {
    const before = provider.requests.length;
    const body = { name: "Олена Синтетична", email: "guest@example.test", password: LEAKED };
    expect(code(await request("POST", "/v1/registrations", { body }))).toBe("CAPTCHA_REQUIRED");
    expect(provider.requests).toHaveLength(before);
    const full = { ...body, captchaToken: SYNTHETIC_CAPTCHA_PASS };
    const ip = "198.51.100.7";
    for (let i = 0; i < 5; i++)
      expect(code(await request("POST", "/v1/registrations", { body: full, ip }))).toBe("PASSWORD_BREACHED");
    expect(code(await request("POST", "/v1/registrations", { body: full, ip }))).toBe("RATE_LIMITED");
    expect(provider.requests).toHaveLength(before + 5);
  });

  it("reset with an unknown link and change without a session: refused as before, the provider is not asked", async () => {
    const before = provider.requests.length;
    expect(code(await completeReset("A".repeat(43), LEAKED))).toBe("RESET_LINK_INVALID");
    expect((await new Browser().changePassword(LEAKED)).statusCode).toBe(401);
    const invented = new Browser();
    invented.cookie = `session=${"A".repeat(43)}`;
    expect((await invented.changePassword(LEAKED)).statusCode).toBe(401);
    expect(provider.requests).toHaveLength(before);
  });
});

describe("NFR-01@accounts FR 6: what happens while the provider is waited for", () => {
  it("a reset link used during the wait does not work a second time", async () => {
    const email = await confirmedAccount("race");
    const token = await resetToken(email);
    let first: string | undefined;
    during = async () => {
      expect((await completeReset(token, NEW_PASSWORD)).statusCode).toBe(200);
      first = (await stored(email))[0]!.password_hash;
    };
    expect(code(await completeReset(token, PASSWORD))).toBe("RESET_LINK_INVALID");
    expect(first).toBeDefined();
    expect((await stored(email))[0]!.password_hash).toBe(first);
  });

  it("a session ended during the wait does not change the password", async () => {
    const { email, browser } = await signedIn("race");
    const token = await resetToken(email);
    let first: string | undefined;
    during = async () => {
      expect((await completeReset(token, NEW_PASSWORD)).statusCode).toBe(200);
      first = (await stored(email))[0]!.password_hash;
    };
    expect((await browser.changePassword("a third synthetic passphrase", NEW_PASSWORD)).statusCode).toBe(401);
    expect(first).toBeDefined();
    expect((await stored(email))[0]!.password_hash).toBe(first);
  });
});

describe("NFR-01@accounts FR 6: the password that is looked up is the one that is stored", () => {
  it("a leaked password typed in compatibility characters (NFKC) is refused too", async () => {
    const wide = LEAKED.replace("s", "\uFF53");
    expect(wide).not.toBe(LEAKED);
    expect(code(await signUp(nextEmail("form"), wide))).toBe("PASSWORD_BREACHED");
  });
});

describe("NFR-01@accounts FR 6: telemetry of the whole request", () => {
  it("a refusal and an outage leave no password, hash, prefix or address of the provider in it", async () => {
    const email = nextEmail("log");
    const refused = await signUp(email, LEAKED);
    down = true;
    const unchecked = await signUp(email, LEAKED);
    expect([code(refused), code(unchecked)]).toEqual(["PASSWORD_BREACHED", "PASSWORD_CHECK_UNAVAILABLE"]);
    const text = await exportedText(telemetry);
    expect(text).toContain("provider.failure");
    const hash = sha1(LEAKED);
    for (const place of [text, refused.body, unchecked.body])
      for (const secret of [LEAKED, hash, hash.slice(5), `range/${hash.slice(0, 5)}`, "breach.test", email])
        expect(place.toLowerCase().includes(secret.toLowerCase())).toBe(false);
  });
});
