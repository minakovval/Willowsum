import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { mountApi } from "../src/api.ts";
import { syntheticCaptchaVerifier, SYNTHETIC_CAPTCHA_PASS } from "../src/platform/adapters/captcha/index.ts";
import { syntheticMailSender } from "../src/platform/adapters/mail/index.ts";
import { syntheticBreachedPasswords } from "../src/platform/adapters/password-breach/index.ts";
import { buildServer } from "../src/platform/process/server.ts";
import { fakeFlags } from "./http.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";
import { createAuditLog, type AuditLog } from "../src/modules/audit/index.ts";
import { createHouseholdServices } from "../src/modules/household/index.ts";
import { SIGN_IN_JOURNAL_ENTITY } from "../src/modules/identity/domain/journal.ts";
import {
  argon2Hasher,
  createIdentityMaintenance,
  createIdentityServices,
  createSessionRevocation,
  SESSION_IDLE_MS,
} from "../src/modules/identity/index.ts";

/**
 * ACC-04@accounts and NFR-01@accounts, server side, through the real API on a real PostgreSQL: «Вийти з усіх інших
 * пристроїв», the space's idle timeout (5–60 min, the strictest of the account's spaces) and what a revocation does to
 * the other devices. The clock is the test's own (`t`); a device is its cookie jar (`Browser`). Synthetic data only.
 */
const WEB = "http://localhost:5173";
const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const PASSWORD = "synthetic lower case words";

let db: RealModulesDatabase;
let app: ReturnType<typeof buildServer>;
let audit: AuditLog;
let t = Date.UTC(2026, 11, 3, 9, 17, 22, 700);
const mail = syntheticMailSender();
const pending: Promise<void>[] = [];
/** How long hashing a new password takes on the test's clock. */
let hashTakesMs = 0;

let ipCounter = 0;
const nextIp = () => `192.0.2.${(++ipCounter % 250) + 1}`;
let seq = 0;
const nextEmail = (label: string) => `acc04acc-${label}.${++seq}@example.test`;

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

function expectEnded(res: Res, reason: "idle" | "expired" | "signed-out" | "ended-elsewhere"): void {
  expect(res.statusCode).toBe(401);
  expect(res.json()).toMatchObject({ code: "SESSION_ENDED", sessionEndReason: reason });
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

async function idleSettingOf(spaceId: string): Promise<number> {
  const { rows } = await db.owner.query<{ session_idle_minutes: number }>(
    `SELECT session_idle_minutes FROM household.households WHERE household_id = $1`,
    [spaceId],
  );
  return rows[0]!.session_idle_minutes;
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

/** Makes the account a member of another space too (no invitations before the release `family`). */
const joinSpace = (accountId: string, spaceId: string) =>
  db.owner.query(
    `INSERT INTO household.account_spaces (account_id, space_id, role) VALUES ($1, $2, 'viewer')`,
    [accountId, spaceId],
  );

const maintenance = () =>
  createIdentityMaintenance({
    db: db.databases.for("identity"),
    audit: createAuditLog(db.databases.for("audit")),
    spaces: householdSpaces(db),
    now: () => t,
  });

async function refused(browser: Browser): Promise<void> {
  const cookie = browser.cookie;
  expect(cookie).toBeDefined();
  // A protected read, a user action and a profile action: none of them goes through with the old cookie.
  expect((await request("GET", "/v1/me/permissions", { cookie })).statusCode).toBe(401);
  expect((await request("POST", "/v1/session/refresh", { cookie })).statusCode).toBe(401);
  expect((await request("DELETE", "/v1/session/others", { cookie })).statusCode).toBe(401);
}

beforeAll(async () => {
  db = await setupRealModules(4);
  const spaces = householdSpaces(db);
  audit = createAuditLog(db.databases.for("audit"));
  const hasher = argon2Hasher();
  const services = createIdentityServices({
    mail,
    captcha: syntheticCaptchaVerifier(),
    breaches: syntheticBreachedPasswords(),
    audit,
    webOrigin: WEB,
    spaces,
    now: () => t,
    hasher: {
      ...hasher,
      hash: async (password) => {
        t += hashTakesMs;
        return hasher.hash(password);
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
  t += 13 * HOUR + 7 * MINUTE + 11 * SECOND;
});

describe("ACC-04@accounts: «Вийти з усіх інших пристроїв»", () => {
  it("ACC-04@accounts AC1: two devices; signing out the others ends the second within 60 s and keeps the current one", async () => {
    const { browser: first, email } = await signedIn("ac1");
    t += SECOND;
    const second = await signInAs(email);
    expect((await second.background()).statusCode).toBe(200);

    const res = await first.signOutOthers();
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: "signed-out-others" });

    // At once, so also within 60 s.
    expect((await second.background()).statusCode).toBe(401);
    expectEnded(await second.session(), "ended-elsewhere");
    t += 60 * SECOND;
    expect((await first.background()).statusCode).toBe(200);
    expect((await first.act()).statusCode).toBe(200);
    expect((await sessionRows(email)).map((r) => r.end_reason)).toEqual([null, "signed-out-elsewhere"]);
  });

  it("ACC-04@accounts FR 1: only this account's sessions end, each with its journal entry by the user; no session gives 401", async () => {
    const { browser: first, email } = await signedIn("fr1");
    const second = await signInAs(email);
    const third = await signInAs(email);
    const stranger = await signedIn("fr1-stranger");
    const { accountId, spaceId } = await spaceOf(email);

    expect((await request("DELETE", "/v1/session/others")).statusCode).toBe(401);
    expect((await first.signOutOthers()).statusCode).toBe(200);

    expect((await second.background()).statusCode).toBe(401);
    expect((await third.background()).statusCode).toBe(401);
    expect((await stranger.browser.background()).statusCode).toBe(200);
    const entries = await audit.entriesFor(spaceId, { type: SIGN_IN_JOURNAL_ENTITY, id: accountId });
    const ended = entries.filter((e) =>
      e.changes.some((c) => c.field === "reason" && c.after === "signed-out-elsewhere"),
    );
    expect(ended).toHaveLength(2);
    for (const entry of ended) expect(entry).toMatchObject({ actorKind: "user", actorId: accountId });
    // A second request has nothing left to end.
    expect((await first.signOutOthers()).statusCode).toBe(200);
    expect((await first.background()).statusCode).toBe(200);
  });

  it("ACC-04@accounts FR 1: an ended session cannot sign the others out", async () => {
    const { browser: first, email } = await signedIn("fr1-ended");
    const second = await signInAs(email);
    expect((await first.signOutOthers()).statusCode).toBe(200);
    expectEnded(await second.signOutOthers(), "ended-elsewhere");
    expect((await first.background()).statusCode).toBe(200);
  });

  it("ACC-04@accounts FR 1: two devices asking at once leave exactly one of them signed in", async () => {
    const { browser: first, email } = await signedIn("fr1-race");
    const second = await signInAs(email);
    const answers = await Promise.all([first.signOutOthers(), second.signOutOthers()]);
    expect(answers.map((a) => a.statusCode).sort()).toEqual([200, 401]);
    expect((await sessionRows(email)).filter((r) => r.ended_at === null)).toHaveLength(1);
  });
});

describe("ACC-04@accounts: the idle timeout the space's Owner chose", () => {
  it("ACC-04@accounts AC8: 30 min applies; under 5 or over 60 is refused with the field and changes nothing", async () => {
    const owner = await ownerWithTimeout("ac8", 30);
    expect(await idleSettingOf(owner.spaceId)).toBe(30);
    expect((await owner.browser.send("GET", "/v1/space")).json()).toMatchObject({ idleTimeoutMinutes: 30 });
    expect((await owner.browser.act()).json()).toMatchObject({ idleTimeoutS: 1800 });
    t += 29 * MINUTE + 59 * SECOND;
    expect((await owner.browser.background()).statusCode).toBe(200);
    t += SECOND;
    expectEnded(await owner.browser.session(), "idle");

    const again = await signInAs(owner.email);
    for (const value of [4, 61, 0, -5, 30.5, "30", null]) {
      const res = await setTimeoutMinutes(again, value);
      expect(res.statusCode, String(value)).toBe(400);
      expect(res.json()).toMatchObject({ code: "VALIDATION_FAILED" });
      expect(res.body).toContain("idleTimeoutMinutes");
    }
    expect(await idleSettingOf(owner.spaceId)).toBe(30);
  });

  it("ACC-04@accounts FR 7: the bounds 5 and 60 are accepted, the change is audited with the old and the new value", async () => {
    const owner = await ownerWithTimeout("fr7", 5);
    expect((await setTimeoutMinutes(owner.browser, 60)).statusCode).toBe(200);
    // The same value again writes no entry.
    expect((await setTimeoutMinutes(owner.browser, 60)).statusCode).toBe(200);
    const entries = await audit.entriesFor(owner.spaceId, { type: "household.space", id: owner.spaceId });
    const changes = entries
      .filter((e) => e.action === "update")
      .map((e) => e.changes.find((c) => c.field === "idleTimeoutMinutes"));
    expect(changes).toEqual([
      expect.objectContaining({ before: "15", after: "5" }),
      expect.objectContaining({ before: "5", after: "60" }),
    ]);
  });

  it("ACC-04@accounts AC11, ACC-08@accounts AC8: spaces with 30 and 10 min; 11 idle minutes end the session", async () => {
    const owner = await ownerWithTimeout("ac11", 30);
    const other = await ownerWithTimeout("ac11-other", 10);
    await joinSpace(owner.accountId, other.spaceId);
    const device = await signInAs(owner.email);
    expect((await device.act()).json()).toMatchObject({ idleTimeoutS: 600 });
    t += 9 * MINUTE + 59 * SECOND;
    expect((await device.background()).statusCode).toBe(200);
    t += MINUTE + SECOND;
    expectEnded(await device.session(), "idle");
  });

  it("ACC-04@accounts EC2: the Owner changes 30 to 10 while another device is idle 12 min: it ends at its next check", async () => {
    const owner = await ownerWithTimeout("ec2", 30);
    const other = await signInAs(owner.email);
    t += 12 * MINUTE;
    // The Owner's own browser acts, so it stays signed in under the new limit.
    expect((await owner.browser.act()).statusCode).toBe(200);
    expect((await other.background()).statusCode).toBe(200);
    expect((await setTimeoutMinutes(owner.browser, 10)).statusCode).toBe(200);
    expectEnded(await other.session(), "idle");
    expect((await owner.browser.background()).statusCode).toBe(200);
  });

  it("ACC-04@accounts FR 7: a password change that crosses 5 idle minutes while it hashes keeps a 15 min session", async () => {
    const { browser, email } = await signedIn("fr7-hash");
    t += 5 * MINUTE - 100;
    hashTakesMs = 300;
    try {
      const res = await browser.send("POST", "/v1/profile/password", {
        currentPassword: PASSWORD,
        password: "another synthetic passphrase",
      });
      expect(res.statusCode).toBe(200);
    } finally {
      hashTakesMs = 0;
    }
    expect((await sessionRows(email))[0]!.end_reason).toBeNull();
  });

  it("ACC-04@accounts FR 7: the daily task ends a lapsed session by its own space's limit, not the default 15 min", async () => {
    const long = await ownerWithTimeout("daily-long", 60);
    const short = await ownerWithTimeout("daily-short", 5);
    t += 20 * MINUTE;
    await maintenance().dailyCleanup();
    expect((await sessionRows(long.email))[0]!.ended_at).toBeNull();
    expect((await long.browser.background()).statusCode).toBe(200);
    // The swept or ended row of the short one no longer authenticates.
    expect((await short.browser.background()).statusCode).toBe(401);
  });

  it("ACC-04@accounts FR 7: the revocation after a restore ends a lapsed session as idle and a live one as restored", async () => {
    const long = await ownerWithTimeout("restore-long", 60);
    const short = await ownerWithTimeout("restore-short", 5);
    t += 20 * MINUTE;
    await createSessionRevocation({
      db: db.databases.for("identity"),
      audit,
      spaces: householdSpaces(db),
      now: () => t,
    }).endAll();
    expect((await sessionRows(long.email))[0]!.end_reason).toBe("restore");
    expect((await sessionRows(short.email))[0]!.end_reason).toBe("idle");
  });
});

describe("NFR-01@accounts: the session limits and revocation on the server", () => {
  it("NFR-01@accounts FR 9: 15 min by default, the space's 60 min keeps it longer, and 12 h after sign-in it ends anyway", async () => {
    const { browser: plain } = await signedIn("fr9-default");
    expect((await plain.act()).json()).toMatchObject({ idleTimeoutS: SESSION_IDLE_MS / SECOND });
    const owner = await ownerWithTimeout("fr9", 60);
    for (let i = 0; i < 12; i++) {
      t += 59 * MINUTE;
      expect((await owner.browser.act()).statusCode, `hour ${i + 1}`).toBe(200);
    }
    t += 12 * MINUTE;
    expectEnded(await owner.browser.session(), "expired");
  });

  it("NFR-01@accounts FR 10: only user actions extend the session, under a space's limit too", async () => {
    const owner = await ownerWithTimeout("fr10", 10);
    for (let i = 0; i < 3; i++) {
      t += 3 * MINUTE;
      expect((await owner.browser.background()).statusCode).toBe(200);
    }
    t += MINUTE;
    expectEnded(await owner.browser.session(), "idle");
  });

  it("NFR-01@accounts FR 11: a refresh rotates the token, and a revoked session's old and new tokens are both refused", async () => {
    const { browser: first, email } = await signedIn("fr11");
    const second = await signInAs(email);
    const before = second.cookie!;
    expect((await second.act()).statusCode).toBe(200);
    expect(second.cookie).not.toBe(before);
    expect((await first.signOutOthers()).statusCode).toBe(200);
    expect((await request("GET", "/v1/me/permissions", { cookie: before })).statusCode).toBe(401);
    await refused(second);
  });

  it("NFR-01@accounts AC5: after all other sessions are revoked, 60 s later none of them can make a request", async () => {
    const { browser: keeper, email } = await signedIn("ac5");
    const devices = [await signInAs(email), await signInAs(email)];
    expect((await keeper.signOutOthers()).statusCode).toBe(200);
    t += 60 * SECOND;
    for (const device of devices) await refused(device);
  });

  it("NFR-01@accounts AC5: after every session is revoked, 60 s later none can make a request", async () => {
    const { browser: first, email } = await signedIn("ac5-all");
    const second = await signInAs(email);
    await createSessionRevocation({
      db: db.databases.for("identity"),
      audit,
      spaces: householdSpaces(db),
      now: () => t,
    }).endAll();
    t += 60 * SECOND;
    await refused(first);
    await refused(second);
  });
});
