import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mountApi } from "../src/api.ts";
import { syntheticCaptchaVerifier, SYNTHETIC_CAPTCHA_PASS } from "../src/platform/adapters/captcha/index.ts";
import { syntheticBreachedPasswords } from "../src/platform/adapters/password-breach/index.ts";
import { localKeyManagement } from "../src/platform/adapters/kms/index.ts";
import { syntheticMailSender } from "../src/platform/adapters/mail/index.ts";
import { buildServer } from "../src/platform/process/server.ts";
import { fakeFlags } from "./http.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";
import { createAuditLog } from "../src/modules/audit/index.ts";
import { createHouseholdServices, createSpaceKeys } from "../src/modules/household/index.ts";
import { argon2Hasher, createIdentityServices } from "../src/modules/identity/index.ts";

/**
 * ACC-04@accounts FR 3, AC4, EC3 (server part) with real sessions: a draft saved while the session lives is read after
 * it ended and the person signed in again, also in another browser; saving it does not prolong the session. The clock
 * is the test's own (`t`); a browser is its cookie. Synthetic data only.
 */
const WEB = "http://localhost:5173";
const MINUTE = 60_000;
const PASSWORD = "synthetic lower case words";
const EMAIL = "acc04draft@example.test";

let db: RealModulesDatabase;
let app: ReturnType<typeof buildServer>;
let t = Date.UTC(2026, 11, 22, 10, 0, 0);
const mail = syntheticMailSender();
const pending: Promise<void>[] = [];
let ip = 0;

function request(
  method: "GET" | "POST" | "PUT" | "DELETE",
  url: string,
  body?: unknown,
  cookie?: string,
  space?: string,
) {
  return app.inject({
    method,
    url,
    remoteAddress: `192.0.2.${++ip}`,
    headers: {
      origin: WEB,
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
      ...(cookie ? { cookie } : {}),
      ...(space !== undefined ? { "willowsum-space": space } : {}),
    },
    ...(body !== undefined ? { payload: JSON.stringify(body) } : {}),
  });
}

async function signIn(): Promise<string> {
  const res = await request("POST", "/v1/sessions", { email: EMAIL, password: PASSWORD });
  expect(res.json()).toEqual({ status: "signed-in" });
  const header = res.headers["set-cookie"];
  const all = Array.isArray(header) ? header : [header!];
  return all.find((c) => c.startsWith("session="))!.split(";")[0]!;
}

beforeAll(async () => {
  db = await setupRealModules(4);
  const spaces = householdSpaces(db);
  const audit = createAuditLog(db.databases.for("audit"));
  const identity = createIdentityServices({
    mail,
    captcha: syntheticCaptchaVerifier(),
    breaches: syntheticBreachedPasswords(),
    audit,
    webOrigin: WEB,
    spaces,
    now: () => t,
    hasher: argon2Hasher(),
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
        identity,
        spaces,
        household: createHouseholdServices({
          audit,
          spaces,
          displayName: async () => "Ярема Чернетковий",
          keys: createSpaceKeys(db.databases.for("household"), audit, localKeyManagement()),
          now: () => t,
        }),
        allowedOrigins: new Set([WEB]),
      }),
  });
  await app.ready();
  await request("POST", "/v1/registrations", {
    name: "Ярема Чернетковий",
    email: EMAIL,
    password: PASSWORD,
    captchaToken: SYNTHETIC_CAPTCHA_PASS,
  });
  await Promise.all(pending.splice(0));
  const token = /\/verify\?token=([A-Za-z0-9_-]{43})/.exec(mail.sent.at(-1)!.text)![1]!;
  await request("POST", "/v1/email-confirmations", { token });
});

afterAll(async () => {
  await app?.close();
  await db?.close();
});

describe("ACC-04@accounts: the draft survives the end of the session", () => {
  it("ACC-04@accounts AC4 EC3: saved before the idle end, the draft is read after signing in again in another browser; saving it did not prolong the session", async () => {
    const first = await signIn();
    const payload = { note: "чернетка перед сном ноутбука", amount: "10.00" };
    // The countdown: the form is saved 14 minutes after the last user action.
    t += 14 * MINUTE;
    const saved = await request("PUT", "/v1/form-drafts/transaction.new", { payload }, first);
    expect(saved.statusCode).toBe(200);
    t += MINUTE + 1000;
    const late = await request(
      "PUT",
      "/v1/form-drafts/transaction.new",
      { payload: { note: "пізно" } },
      first,
    );
    expect(late.statusCode).toBe(401);
    const ended = await request("GET", "/v1/session", undefined, first);
    expect(ended.json()).toMatchObject({ code: "SESSION_ENDED", sessionEndReason: "idle" });

    t += 8 * 60 * MINUTE;
    const other = await signIn();
    const restored = await request("GET", "/v1/form-drafts/transaction.new", undefined, other);
    expect(restored.statusCode).toBe(200);
    expect(restored.json()).toMatchObject({ formKey: "transaction.new", payload });
  });

  it("ACC-04@accounts FR 3: a draft stays in the space `Willowsum-Space` names; a foreign space is 404, an ended session 401, and neither writes", async () => {
    const cookie = await signIn();
    const made = await request("POST", "/v1/spaces", { name: "Друга" }, cookie);
    expect(made.statusCode).toBe(201);
    const second = made.json<{ id: string }>().id;
    const url = "/v1/form-drafts/goal.new";
    const stored = async () =>
      (await db.owner.query(`SELECT * FROM household.space_form_drafts ORDER BY household_id, form_key`))
        .rows;
    const every = async (space: string) => {
      const codes = [];
      for (const [method, path, body] of [
        ["PUT", url, { payload: { note: "не пишеться" } }],
        ["GET", url, undefined],
        ["DELETE", url, undefined],
        ["GET", "/v1/form-drafts", undefined],
      ] as const)
        codes.push((await request(method, path, body, cookie, space)).statusCode);
      return codes;
    };

    expect((await request("PUT", url, { payload: { note: "друга" } }, cookie, second)).statusCode).toBe(200);
    // Without the header: the earliest space, where this draft does not exist.
    expect((await request("GET", url, undefined, cookie)).statusCode).toBe(404);
    expect((await request("DELETE", url, undefined, cookie)).statusCode).toBe(404);
    expect((await request("PUT", url, { payload: { note: "перша" } }, cookie)).statusCode).toBe(200);
    const inSecond = await request("GET", url, undefined, cookie, second);
    expect(inSecond.json()).toMatchObject({ payload: { note: "друга" } });

    const before = await stored();
    expect(await every("01890a5d-ac96-774b-bcce-b302099a8057")).toEqual([404, 404, 404, 404]);
    t += 15 * MINUTE + 1000;
    expect(await every(second)).toEqual([401, 401, 401, 401]);
    expect(await stored()).toEqual(before);
  });
});
