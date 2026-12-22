import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mountApi } from "../src/api.ts";
import { createAuditLog } from "../src/modules/audit/index.ts";
import { argon2Hasher, createIdentityServices } from "../src/modules/identity/index.ts";
import { SYNTHETIC_CAPTCHA_PASS, syntheticCaptchaVerifier } from "../src/platform/adapters/captcha/index.ts";
import { syntheticMailSender, type MailMessage } from "../src/platform/adapters/mail/index.ts";
import { buildServer } from "../src/platform/process/server.ts";
import { testTelemetryForFile } from "../src/platform/telemetry/testing.ts";
import { fakeFlags } from "./http.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";
import { syntheticBreachedPasswords } from "../src/platform/adapters/password-breach/index.ts";

/**
 * Release cloud, row CA part 1: acceptance scenarios 1 and 2 of docs/plans/release-cloud.md on a real PostgreSQL
 * through the real API, started as the deployed server starts it (`deployed: true`: HTTPS cookies). What only the
 * deployed app can show (the address from a phone, a real certificate, the server's containers restarting) is part 2.
 * All addresses, names and passwords are synthetic.
 */
const telemetry = testTelemetryForFile();
const WEB = "http://localhost:5173";
const PASSWORD = ["synthetic", "lower", "case", "words"].join(" ");

type Target = ReturnType<typeof buildServer>;
let db: RealModulesDatabase;
const mail = syntheticMailSender();
const pending: Promise<void>[] = [];
const booted: Target[] = [];
const t = Date.UTC(2026, 11, 20, 9, 23, 41, 700);
let ipCounter = 0;
const nextIp = () => `203.0.${150 + Math.floor(++ipCounter / 250)}.${ipCounter % 250}`;

/** One start of the server process: new services and a new HTTP server over the same database, as after a restart. */
async function boot(): Promise<Target> {
  const services = createIdentityServices({
    mail,
    captcha: syntheticCaptchaVerifier(),
    breaches: syntheticBreachedPasswords(),
    audit: createAuditLog(db.databases.for("audit")),
    webOrigin: WEB,
    spaces: householdSpaces(db),
    now: () => t,
    hasher: argon2Hasher(),
    deliver: (task) => {
      pending.push(task());
    },
  });
  const server = buildServer({
    // As main.ts starts a deployed process: HSTS on every answer of the API too (NFR-01, NFR-14).
    hsts: true,
    readiness: async () => ({ ready: true }),
    api: (a) =>
      mountApi(a, {
        databases: db.databases,
        entitlements: "all-enabled",
        flags: { ...fakeFlags(), isEnabledForAll: async () => true },
        identity: services,
        allowedOrigins: new Set([WEB]),
        deployed: true,
      }),
  });
  await server.ready();
  booted.push(server);
  return server;
}

function send(
  target: Target,
  method: "GET" | "POST" | "PATCH" | "DELETE",
  url: string,
  options: { body?: unknown; cookie?: string } = {},
) {
  return target.inject({
    method,
    url,
    remoteAddress: nextIp(),
    headers: {
      ...(options.body !== undefined ? { "content-type": "application/json" } : {}),
      origin: WEB,
      ...(options.cookie ? { cookie: options.cookie } : {}),
    },
    ...(options.body !== undefined ? { payload: JSON.stringify(options.body) } : {}),
  });
}

function setCookies(res: { headers: Record<string, unknown> }): string[] {
  const raw = res.headers["set-cookie"];
  return Array.isArray(raw) ? (raw as string[]) : raw === undefined ? [] : [raw as string];
}

function linkToken(message: MailMessage): string {
  const m = /\/verify\?token=([A-Za-z0-9_-]{43})/.exec(message.text);
  if (!m) throw new Error("no confirmation link in the letter");
  return m[1]!;
}

/** A confirmed account that signed in over HTTPS: its address and the session cookie (`name=value`). */
async function signedIn(
  server: Target,
  label: string,
  name: string,
): Promise<{ email: string; cookie: string }> {
  const email = `${label}@example.test`;
  const up = await send(server, "POST", "/v1/registrations", {
    body: { name, email, password: PASSWORD, captchaToken: SYNTHETIC_CAPTCHA_PASS },
  });
  expect(up.statusCode).toBe(200);
  await Promise.all(pending.splice(0));
  const letter = mail.sent.filter((m) => m.to === email).at(-1)!;
  const confirmed = await send(server, "POST", "/v1/email-confirmations", {
    body: { token: linkToken(letter) },
  });
  expect(confirmed.json()).toEqual({ result: "confirmed" });
  const res = await send(server, "POST", "/v1/sessions", { body: { email, password: PASSWORD } });
  expect(res.statusCode).toBe(200);
  const cookie = setCookies(res).find((c) => c.startsWith("__Secure-session="));
  expect(cookie, "over HTTPS the session cookie is __Secure-session").toBeDefined();
  // Scenario 1 on HTTPS: the name, an opaque value and every attribute (NFR-15 FR 5).
  expect(cookie).toMatch(
    /^__Secure-session=[A-Za-z0-9_-]{43}; Path=\/; Max-Age=\d+; HttpOnly; Secure; SameSite=Lax$/,
  );
  return { email, cookie: cookie!.split(";")[0]! };
}

beforeAll(async () => {
  db = await setupRealModules(8);
});
afterAll(async () => {
  for (const server of booted) await server.close().catch(() => undefined);
  await db?.close();
});

describe("CA scenario 1: the app opened over HTTPS — sign-in and sign-out work", () => {
  it("CA scenario 1: sign-in sets a Secure HttpOnly cookie; sign-out on HTTPS clears that same cookie name and the old value is dead", async () => {
    const server = await boot();
    const { cookie } = await signedIn(server, "ca1.sign-in", "Олена Синтетична");
    expect((await send(server, "GET", "/v1/session", { cookie })).statusCode).toBe(200);

    const out = await send(server, "DELETE", "/v1/session", { cookie });
    expect(out.json()).toEqual({ status: "signed-out" });
    // The phone's browser drops the cookie only if the clearing one has the same name and the same attributes.
    expect(setCookies(out)).toEqual(["__Secure-session=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax"]);
    const after = await send(server, "GET", "/v1/session", { cookie });
    expect(after.statusCode).toBe(401);
    for (const answer of [out, after])
      expect(answer.headers["strict-transport-security"]).toBe("max-age=31536000; includeSubDomains");
    expect(setCookies(after).some((c) => c.includes(cookie.split("=")[1]!))).toBe(false);
  });

  it("CA scenario 1: the sign-in answer to a wrong password sets no cookie, on HTTPS too", async () => {
    const server = await boot();
    const { email } = await signedIn(server, "ca1.wrong", "Олена Синтетична");
    const res = await send(server, "POST", "/v1/sessions", {
      body: { email, password: "wrong synthetic guess here" },
    });
    expect(res.statusCode).toBe(401);
    expect(setCookies(res)).toEqual([]);
  });
});

describe("CA scenario 2: data and the session live in the database, not in the process", () => {
  it("CA scenario 2: after the server process is restarted the signed-in session and the saved profile are still there, each account its own", async () => {
    const before = await boot();
    const first = await signedIn(before, "ca2.first", "Перша Синтетична");
    const second = await signedIn(before, "ca2.second", "Друга Синтетична");
    const saved = await send(before, "PATCH", "/v1/profile", {
      cookie: first.cookie,
      body: { name: "Перша Змінена" },
    });
    expect(saved.statusCode).toBe(200);

    // The restart: the whole process goes away, a new one starts on the same database.
    await before.close();
    booted.splice(booted.indexOf(before), 1);
    const after = await boot();

    const mine = await send(after, "GET", "/v1/profile", { cookie: first.cookie });
    expect(mine.statusCode).toBe(200);
    expect(mine.json()).toMatchObject({ name: "Перша Змінена", email: first.email });
    const other = await send(after, "GET", "/v1/profile", { cookie: second.cookie });
    expect(other.json()).toMatchObject({ name: "Друга Синтетична", email: second.email });
    expect(JSON.stringify(other.json())).not.toContain(first.email);
    // No cookie, no data: a restart does not open anything.
    expect((await send(after, "GET", "/v1/profile")).statusCode).toBe(401);
  });
});

void telemetry;
