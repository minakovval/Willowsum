import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { apiRoutes, mountApi } from "../src/api.ts";
import { syntheticBreachedPasswords } from "../src/platform/adapters/password-breach/index.ts";
import { syntheticCaptchaVerifier, SYNTHETIC_CAPTCHA_PASS } from "../src/platform/adapters/captcha/index.ts";
import { syntheticMailSender } from "../src/platform/adapters/mail/index.ts";
import { buildServer } from "../src/platform/process/server.ts";
import { createAuditLog, type AuditLog } from "../src/modules/audit/index.ts";
import { createCategoriesServices } from "../src/modules/categories/index.ts";
import { createHouseholdServices } from "../src/modules/household/index.ts";
import { createIdentityErasure, createIdentityServices } from "../src/modules/identity/index.ts";
import { fakeFlags } from "./http.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";

/**
 * ACC-08@accounts FR 7, AC4, AC7 through the real API on a real PostgreSQL: the `Willowsum-Space` header is no way
 * around the isolation of spaces, the roles or the limit of 10 (security review of PR #2261).
 * Synthetic data only.
 */
const WEB = "http://localhost:5173";
const PASSWORD = "synthetic lower case words";
const NAME = "Ярема Просторовий";

let db: RealModulesDatabase;
let app: ReturnType<typeof buildServer>;
let audit: AuditLog;
const mail = syntheticMailSender();
const pending: Promise<void>[] = [];

let ipCounter = 0;
const nextIp = () => `192.0.2.${(++ipCounter % 250) + 1}`;
let seq = 0;

type Method = "GET" | "POST" | "PATCH";
interface Options {
  body?: unknown;
  cookie?: string | undefined;
  space?: string | undefined;
  key?: string;
}

function request(method: Method, url: string, options: Options = {}) {
  return app.inject({
    method,
    url,
    remoteAddress: nextIp(),
    headers: {
      origin: WEB,
      ...(options.body !== undefined ? { "content-type": "application/json" } : {}),
      ...(options.cookie ? { cookie: options.cookie } : {}),
      ...(options.space !== undefined ? { "willowsum-space": options.space } : {}),
      ...(options.key !== undefined ? { "idempotency-key": options.key } : {}),
    },
    ...(options.body !== undefined ? { payload: JSON.stringify(options.body) } : {}),
  });
}

interface SpaceRow {
  id: string;
  name: string;
  role: string;
  current: boolean;
}

/** A new account, confirmed and signed in (its first space exists after the sign-in, FR 1). */
async function signedIn(label: string) {
  const email = `acc08spaces-${label}.${++seq}@example.test`;
  const registration = await request("POST", "/v1/registrations", {
    body: { name: NAME, email, password: PASSWORD, captchaToken: SYNTHETIC_CAPTCHA_PASS },
  });
  expect(registration.statusCode).toBe(200);
  await Promise.all(pending.splice(0));
  const letter = mail.sent.filter((m) => m.to === email).at(-1)!;
  const token = /\/verify\?token=([A-Za-z0-9_-]{43})/.exec(letter.text)![1]!;
  await request("POST", "/v1/email-confirmations", { body: { token } });
  const res = await request("POST", "/v1/sessions", { body: { email, password: PASSWORD } });
  expect(res.json()).toEqual({ status: "signed-in" });
  const set = res.headers["set-cookie"];
  const cookie = (Array.isArray(set) ? set : [set!]).find((c) => c.startsWith("session="))!.split(";")[0]!;

  const send = (method: Method, url: string, options: Omit<Options, "cookie"> = {}) =>
    request(method, url, { ...options, cookie });
  const list = async (space?: string): Promise<SpaceRow[]> => {
    const answer = await send("GET", "/v1/spaces", { space });
    expect(answer.statusCode).toBe(200);
    return answer.json<{ spaces: SpaceRow[] }>().spaces;
  };
  const create = (name: string, extra: { timeZone?: string; key?: string; space?: string } = {}) =>
    send("POST", "/v1/spaces", {
      body: { name, ...(extra.timeZone !== undefined ? { timeZone: extra.timeZone } : {}) },
      ...(extra.key !== undefined ? { key: extra.key } : {}),
      ...(extra.space !== undefined ? { space: extra.space } : {}),
    });
  const created = async (name: string): Promise<string> => {
    const answer = await create(name);
    expect(answer.statusCode).toBe(201);
    return answer.json<{ id: string }>().id;
  };
  const { rows } = await db.owner.query<{ id: string }>(
    `SELECT id FROM identity.accounts WHERE email_normalized = $1`,
    [email],
  );
  const accountId = rows[0]!.id;
  const first = (await list())[0]!.id;
  return { accountId, first, send, list, create, created };
}

/** Spaces the account owns, as stored. */
async function ownedSpaces(accountId: string): Promise<number> {
  const { rows } = await db.owner.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM household.account_spaces WHERE account_id = $1 AND role = 'owner'`,
    [accountId],
  );
  return rows[0]!.n;
}

beforeAll(async () => {
  db = await setupRealModules(4);
  const spaces = householdSpaces(db);
  audit = createAuditLog(db.databases.for("audit"));
  const services = createIdentityServices({
    mail,
    captcha: syntheticCaptchaVerifier(),
    breaches: syntheticBreachedPasswords(),
    audit,
    webOrigin: WEB,
    spaces,
    deliver: (task) => {
      pending.push(task());
    },
  });
  const flags = fakeFlags();
  app = buildServer({
    readiness: async () => ({ ready: true }),
    api: (a) =>
      mountApi(a, {
        databases: db.databases,
        entitlements: "all-enabled",
        flags: {
          ...flags,
          isEnabled: async () => true,
          isEnabledForAll: async () => true,
        },
        identity: services,
        spaces,
        household: createHouseholdServices({
          audit,
          spaces,
          displayName: createIdentityErasure({ db: db.databases.for("identity"), audit }).displayNameOf,
        }),
        categories: createCategoriesServices({
          audit,
          clock: { now: () => Date.now() },
          newId: randomUUID,
          usage: [],
        }),
        allowedOrigins: new Set([WEB]),
      }),
  });
  await app.ready();
});

afterAll(async () => {
  await app?.close();
  await db?.close();
});

const READ_ONLY_OR_LESS = ["admin", "editor", "viewer", "advisor"] as const;

describe("ACC-08@accounts FR 7: the space header (security review)", () => {
  it("ACC-08@accounts FR 7, AC4: on every protected route a foreign, unknown or malformed space is the same 404", async () => {
    const me = await signedIn("sec-routes");
    const stranger = await signedIn("sec-routes-other");
    const routes = apiRoutes.filter((r) => !("public" in r.access));
    expect(routes.length).toBeGreaterThan(50);
    const wrong: string[] = [];
    for (const route of routes) {
      const url = route.path.replace(/\{[^}]+\}/g, randomUUID());
      const answers = new Set<string>();
      for (const space of [
        stranger.first,
        randomUUID(),
        "",
        `${me.first}, ${stranger.first}`,
        `${me.first}'`,
      ]) {
        const res = await me.send(route.method as Method, url, { space });
        const { code, title } = res.json<{ code: string; title: string }>();
        answers.add(JSON.stringify([res.statusCode, code, title]));
      }
      if (answers.size !== 1 || !answers.has(JSON.stringify([404, "NOT_FOUND", "Not found"])))
        wrong.push(`${route.method} ${route.path} ${[...answers].join(" ")}`);
    }
    expect(wrong).toEqual([]);
  });

  it("ACC-08@accounts FR 7: the membership is read on every request: one that ended is 404 at once", async () => {
    const me = await signedIn("sec-left");
    const other = await signedIn("sec-left-other");
    await db.owner.query(
      `INSERT INTO household.account_spaces (account_id, space_id, role) VALUES ($1, $2, 'viewer')`,
      [me.accountId, other.first],
    );
    expect((await me.send("GET", "/v1/space", { space: other.first })).statusCode).toBe(200);
    await db.owner.query(`DELETE FROM household.account_spaces WHERE account_id = $1 AND space_id = $2`, [
      me.accountId,
      other.first,
    ]);
    expect((await me.send("GET", "/v1/space", { space: other.first })).statusCode).toBe(404);
  });

  it("ACC-08@accounts FR 7: the role is the named space's, not the caller's own one: no write for any other role", async () => {
    const me = await signedIn("sec-role");
    const other = await signedIn("sec-role-other");
    for (const role of READ_ONLY_OR_LESS) {
      await db.owner.query(
        `INSERT INTO household.account_spaces (account_id, space_id, role) VALUES ($1, $2, $3)
         ON CONFLICT (account_id, space_id) DO UPDATE SET role = EXCLUDED.role`,
        [me.accountId, other.first, role],
      );
      const create = await me.create("Через чужий", { space: other.first });
      const rename = await me.send("PATCH", "/v1/space", { space: other.first, body: { name: "Чужа" } });
      expect([role, create.statusCode, rename.statusCode]).toEqual([role, 403, 403]);
    }
    expect(await ownedSpaces(me.accountId)).toBe(1);
  });

  it("ACC-08@accounts FR 7: one Idempotency-Key in two spaces is two requests; a stored answer stays in its space", async () => {
    const me = await signedIn("sec-key");
    const second = await me.created("Друга");
    const key = randomUUID();
    const inFirst = await me.create("Одна", { key, space: me.first });
    const inSecond = await me.create("Одна", { key, space: second });
    expect([inFirst.statusCode, inSecond.statusCode]).toEqual([201, 201]);
    expect(inSecond.json<{ id: string }>().id).not.toBe(inFirst.json<{ id: string }>().id);
    const again = await me.create("Одна", { key, space: second });
    expect(again.json()).toEqual(inSecond.json());

    const household = db.databases.for("household");
    const read = `SELECT household_id FROM idempotency_keys`;
    const bound = await household.inHousehold(second, (q) => q.query<{ household_id: string }>(read));
    expect(bound.rows).toEqual([{ household_id: second }]);
    expect((await household.transaction((q) => q.query(read))).rowCount).toBe(0);
    await expect(
      household.inHousehold(second, (q) =>
        q.query(
          `INSERT INTO idempotency_keys (household_id, key, request_hash, expires_at)
           VALUES ($1, 'k', repeat('0', 64), now())`,
          [me.first],
        ),
      ),
    ).rejects.toThrow(/row-level security/);
  });

  it("ACC-08@accounts AC7: requests from different own spaces share one limit", async () => {
    const me = await signedIn("sec-limit");
    const own = [me.first];
    for (let n = 2; n <= 8; n++) own.push(await me.created(`Простір ${n}`));
    const burst = await Promise.all(own.map((space, n) => me.create(`Пакет ${n}`, { space })));
    expect(burst.filter((a) => a.statusCode === 201)).toHaveLength(2);
    expect(burst.filter((a) => a.statusCode === 422)).toHaveLength(6);
    expect(await ownedSpaces(me.accountId)).toBe(10);
  });

  it("ACC-08@accounts FR 7: main.ts hands the named space to «clear all data» (else the earliest one is erased)", () => {
    const main = readFileSync(new URL("../src/main.ts", import.meta.url), "utf8");
    expect(main).toMatch(
      /membership: \(accountId, requested\) => spaces\.membershipOf\(accountId, requested\)/,
    );
  });

  it("ACC-08@accounts FR 7: the Idempotency-Key of createSpace belongs to one account, not to the space", () => {
    // Two accounts cannot both own a space in this release, so the scope shows only in the route's definition.
    const route = apiRoutes.find((r) => r.operationId === "createSpace");
    expect(route).toMatchObject({ create: true, idempotencyScope: "account" });
  });
});
