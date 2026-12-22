import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { mountApi } from "../src/api.ts";
import { syntheticCaptchaVerifier, SYNTHETIC_CAPTCHA_PASS } from "../src/platform/adapters/captcha/index.ts";
import { syntheticMailSender } from "../src/platform/adapters/mail/index.ts";
import { syntheticBreachedPasswords } from "../src/platform/adapters/password-breach/index.ts";
import { buildServer } from "../src/platform/process/server.ts";
import { fakeFlags } from "./http.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";
import { createAuditLog } from "../src/modules/audit/index.ts";
import { createHouseholdServices } from "../src/modules/household/index.ts";
import { argon2Hasher, createIdentityServices } from "../src/modules/identity/index.ts";

/**
 * Security review of #2204 (ACC-04@accounts, NFR-01@accounts): sign-out of the other devices against a foreign Origin,
 * the idle limit when it cannot be read, a space the account is not in, and a request that spans the 5 min mark.
 */
const WEB = "http://localhost:5173";
/** Switches of a test: the setting cannot be read; the hashing takes this long. */
let settingDown = false;
let hashingMs = 0;
const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const PASSWORD = "synthetic lower case words";

let db: RealModulesDatabase;
let app: ReturnType<typeof buildServer>;
let t = Date.UTC(2026, 11, 3, 9, 17, 22, 700);
const mail = syntheticMailSender();
const pending: Promise<void>[] = [];

let ipCounter = 0;
const nextIp = () => `192.0.2.${(++ipCounter % 250) + 1}`;
let seq = 0;
const nextEmail = (label: string) => `sec2204-${label}.${++seq}@example.test`;

type Method = "GET" | "POST" | "DELETE" | "PATCH";
type Res = Awaited<ReturnType<typeof request>>;

function request(method: Method, url: string, options: { body?: unknown; cookie?: string | undefined } = {}) {
  return app.inject({
    method,
    url,
    remoteAddress: nextIp(),
    headers: {
      origin: WEB,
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

/** One browser: its tabs share this cookie jar (the session cookie), as a real browser's tabs do. */
class Browser {
  cookie: string | undefined;
  /** Applies the answer's Set-Cookie to the jar, as the browser does. */
  take(res: Res): Res {
    for (const c of setCookies(res)) {
      if (!c.startsWith("session=")) continue;
      this.cookie = /Max-Age=0\b/.test(c) ? undefined : c.split(";")[0]!;
    }
    return res;
  }
  async send(method: Method, url: string, body?: unknown): Promise<Res> {
    return this.take(await request(method, url, { body, cookie: this.cookie }));
  }
  /** A user action in a tab: the web app sends a refresh (ACC-04 business rules). */
  act = () => this.send("POST", "/v1/session/refresh");
  /** A background request: data reload, polling of an import (never a refresh). */
  background = () => this.send("GET", "/v1/me/permissions");
  session = () => this.send("GET", "/v1/session");
  signOutOthers = () => this.send("DELETE", "/v1/session/others");
}

async function confirmedAccount(label: string): Promise<string> {
  const email = nextEmail(label);
  const res = await request("POST", "/v1/registrations", {
    body: { name: "Ярема Пристроєвий", email, password: PASSWORD, captchaToken: SYNTHETIC_CAPTCHA_PASS },
  });
  expect(res.statusCode).toBe(200);
  await Promise.all(pending.splice(0));
  const letter = mail.sent.filter((m) => m.to === email).at(-1)!;
  const token = /\/verify\?token=([A-Za-z0-9_-]{43})/.exec(letter.text)![1]!;
  expect((await request("POST", "/v1/email-confirmations", { body: { token } })).json()).toEqual({
    result: "confirmed",
  });
  return email;
}

async function signedIn(label: string): Promise<{ browser: Browser; email: string }> {
  const email = await confirmedAccount(label);
  return { browser: await signInAs(email), email };
}

/** Another device of the same account. */
async function signInAs(email: string): Promise<Browser> {
  const browser = new Browser();
  const res = await browser.send("POST", "/v1/sessions", { email, password: PASSWORD });
  expect(res.json()).toEqual({ status: "signed-in" });
  expect(browser.cookie).toMatch(/^session=[A-Za-z0-9_-]{43}$/);
  return browser;
}

async function sessionRows(email: string) {
  const { rows } = await db.owner.query<{
    ended_at: Date | null;
    end_reason: string | null;
    last_seen_at: Date;
    token_digest: Buffer;
  }>(
    `SELECT s.ended_at, s.end_reason, s.last_seen_at, s.token_digest FROM identity.sessions s
       JOIN identity.accounts a ON a.id = s.account_id WHERE a.email_normalized = $1 ORDER BY s.created_at`,
    [email],
  );
  return rows;
}

async function spaceOf(email: string): Promise<{ accountId: string; spaceId: string }> {
  const { rows } = await db.owner.query<{ id: string; space_id: string }>(
    `SELECT a.id, s.space_id FROM identity.accounts a
       JOIN household.account_spaces s ON s.account_id = a.id AND s.role = 'owner'
      WHERE a.email_normalized = $1`,
    [email],
  );
  return { accountId: rows[0]!.id, spaceId: rows[0]!.space_id };
}

/** The Owner's change in «Налаштування → Простір». */
const setTimeoutMinutes = (owner: Browser, idleTimeoutMinutes: unknown) =>
  owner.send("PATCH", "/v1/space", { idleTimeoutMinutes });

/** An account signed in, whose own space has the given idle timeout. */
async function ownerWithTimeout(label: string, minutes: number) {
  const { browser, email } = await signedIn(label);
  expect((await setTimeoutMinutes(browser, minutes)).statusCode).toBe(200);
  return { browser, email, ...(await spaceOf(email)) };
}

beforeAll(async () => {
  db = await setupRealModules(4);
  const real = householdSpaces(db);
  const spaces: typeof real = {
    ...real,
    idleTimeoutMinutes: async (accountId) => {
      if (settingDown) throw new Error("synthetic: the household module does not answer");
      return real.idleTimeoutMinutes(accountId);
    },
  };
  const argon = argon2Hasher();
  const audit = createAuditLog(db.databases.for("audit"));
  const services = createIdentityServices({
    mail,
    captcha: syntheticCaptchaVerifier(),
    breaches: syntheticBreachedPasswords(),
    audit,
    webOrigin: WEB,
    spaces,
    now: () => t,
    hasher: {
      ...argon,
      hash: async (password) => {
        const hash = await argon.hash(password);
        t += hashingMs;
        return hash;
      },
    },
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
        household: createHouseholdServices({ audit }),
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
  settingDown = false;
  hashingMs = 0;
  t += 13 * HOUR + 7 * MINUTE + 11 * SECOND;
});

describe("ACC-04@accounts, security: sign-out of the others and the idle limit", () => {
  it("DELETE /v1/session/others from another origin or without one is 403 and ends nothing", async () => {
    const { browser, email } = await signedIn("csrf");
    const second = await signInAs(email);
    for (const origin of ["https://evil.example.test", undefined]) {
      const res = await app.inject({
        method: "DELETE",
        url: "/v1/session/others",
        remoteAddress: nextIp(),
        headers: { cookie: browser.cookie!, "sec-fetch-site": "cross-site", ...(origin ? { origin } : {}) },
      });
      expect(res.statusCode, String(origin)).toBe(403);
    }
    expect((await second.background()).statusCode).toBe(200);
  });

  it("two devices whose requests overlap: one is signed out, the other stays, and neither meets a deadlock", async () => {
    const { browser: first, email } = await signedIn("overlap");
    const second = await signInAs(email);
    const { accountId } = await spaceOf(email);
    // Both requests pass their first check, then wait; released together, they really run at the same time.
    await db.owner.query("BEGIN");
    let answers: Promise<Res[]>;
    try {
      await db.owner.query(`SELECT 1 FROM identity.sessions WHERE account_id = $1 FOR UPDATE`, [accountId]);
      answers = Promise.all([first.signOutOthers(), second.signOutOthers()]);
      await expect
        .poll(
          async () => {
            await db.owner.query("SELECT pg_stat_clear_snapshot()");
            const { rows } = await db.owner.query<{ n: number }>(
              `SELECT count(*)::int AS n FROM pg_stat_activity
                WHERE datname = current_database() AND wait_event_type = 'Lock'`,
            );
            return rows[0]!.n;
          },
          { timeout: 10_000 },
        )
        .toBe(2);
    } finally {
      await db.owner.query("COMMIT");
    }
    expect((await answers).map((a) => a.statusCode).sort()).toEqual([200, 401]);
    expect((await sessionRows(email)).filter((r) => r.ended_at === null)).toHaveLength(1);
  });

  it("a limit that cannot be read refuses the request and never serves it under a default", async () => {
    const owner = await ownerWithTimeout("closed", 5);
    t += 6 * MINUTE;
    settingDown = true;
    for (const res of [
      await owner.browser.background(),
      await owner.browser.act(),
      await owner.browser.signOutOthers(),
    ])
      expect(res.statusCode).toBeGreaterThanOrEqual(500);
    settingDown = false;
    expect((await owner.browser.background()).statusCode).toBe(401);
  });

  it("the 5 min of a space the account is not in shortens nothing", async () => {
    const owner = await ownerWithTimeout("isolated", 60);
    await ownerWithTimeout("isolated-other", 5);
    t += 50 * MINUTE;
    expect((await owner.browser.background()).statusCode).toBe(200);
    expect((await sessionRows(owner.email))[0]!.ended_at).toBeNull();
  });

  it("a password change that passes the 5 min mark while hashing keeps the session under a 60 min limit", async () => {
    const owner = await ownerWithTimeout("span", 60);
    t += 5 * MINUTE - SECOND;
    hashingMs = 2 * SECOND;
    const res = await owner.browser.send("POST", "/v1/profile/password", {
      currentPassword: PASSWORD,
      password: "another synthetic lower case phrase",
    });
    expect(res.statusCode).toBe(200);
    expect((await sessionRows(owner.email))[0]!.end_reason).toBeNull();
  });
});
