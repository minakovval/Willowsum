import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mountApi } from "../src/api.ts";
import { syntheticBreachedPasswords } from "../src/platform/adapters/password-breach/index.ts";
import { syntheticCaptchaVerifier, SYNTHETIC_CAPTCHA_PASS } from "../src/platform/adapters/captcha/index.ts";
import { syntheticMailSender } from "../src/platform/adapters/mail/index.ts";
import { buildServer } from "../src/platform/process/server.ts";
import { createAuditLog, type AuditLog } from "../src/modules/audit/index.ts";
import { localKeyManagement } from "../src/platform/adapters/kms/index.ts";
import { createHouseholdServices, createSpaceKeys } from "../src/modules/household/index.ts";
import { createIdentityErasure, createIdentityServices } from "../src/modules/identity/index.ts";
import { draftsTx } from "../src/modules/household/adapters/db/form-drafts.ts";
import { fakeFlags } from "./http.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";

/**
 * ACC-04@accounts FR 3 with ACC-08@accounts FR 2, FR 7: form drafts follow the space each request names in
 * `Willowsum-Space`, checked against the account's membership (security review of PR #2311). Synthetic data only.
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

type Method = "GET" | "POST" | "PUT" | "DELETE";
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
  const email = `acc04drafts-${label}.${++seq}@example.test`;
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
          keys: createSpaceKeys(db.databases.for("household"), audit, localKeyManagement()),
          displayName: createIdentityErasure({ db: db.databases.for("identity"), audit }).displayNameOf,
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

const KEY = "transaction.new";
const URL = `/v1/form-drafts/${KEY}`;
const note = (text: string) => ({ body: { payload: { note: text } } });

async function stored(): Promise<{ household_id: string; account_id: string }[]> {
  const { rows } = await db.owner.query<{ household_id: string; account_id: string }>(
    `SELECT household_id, account_id FROM household.space_form_drafts`,
  );
  return rows;
}

describe("ACC-04@accounts FR 3: drafts in several spaces (security review of #2311)", () => {
  it("ACC-04@accounts FR 3: a draft belongs to the space the request names; without the header, to the earliest", async () => {
    const me = await signedIn("own");
    const second = await me.created("Другий простір");
    expect((await me.send("PUT", URL, { ...note("другий"), space: second })).statusCode).toBe(200);
    expect((await me.send("GET", URL)).statusCode).toBe(404);
    expect((await me.send("DELETE", URL)).statusCode).toBe(404);
    expect((await me.send("GET", "/v1/form-drafts")).json()).toEqual({ drafts: [] });

    expect((await me.send("PUT", URL, note("перший"))).statusCode).toBe(200);
    for (const [space, text] of [
      [me.first, "перший"],
      [undefined, "перший"],
      [second, "другий"],
    ] as const) {
      const read = await me.send("GET", URL, { space });
      expect(read.json().payload).toEqual({ note: text });
    }
    const mine = (await stored()).filter((r) => r.account_id === me.accountId);
    expect(mine.map((r) => r.household_id).sort()).toEqual([me.first, second].sort());
    expect((await me.send("DELETE", URL, { space: second })).statusCode).toBe(200);
    expect((await me.send("GET", URL)).statusCode).toBe(200);
  });

  it("ACC-04@accounts FR 3: another account's space, none and a malformed id are the same 404 on every route, nothing written", async () => {
    const victim = await signedIn("victim");
    const intruder = await signedIn("intruder");
    expect((await victim.send("PUT", URL, note("таємне"))).statusCode).toBe(200);
    const before = await stored();
    for (const space of [victim.first, randomUUID(), "not-a-uuid", `${intruder.first},${victim.first}`])
      for (const [method, url, options] of [
        ["GET", "/v1/form-drafts", {}],
        ["GET", URL, {}],
        ["PUT", URL, note("чуже")],
        ["DELETE", URL, {}],
      ] as const) {
        const res = await intruder.send(method, url, { ...options, space });
        expect(res.statusCode, `${method} ${space}`).toBe(404);
        expect(res.json()).toMatchObject({ code: "NOT_FOUND" });
      }
    expect(await stored()).toEqual(before);
    expect((await victim.send("GET", URL)).json().payload).toEqual({ note: "таємне" });
  });

  it("ACC-04@accounts FR 3: a member who lost the space reads and writes no draft in it", async () => {
    const owner = await signedIn("keeper");
    const guest = await signedIn("guest");
    await db.owner.query(
      `INSERT INTO household.account_spaces (account_id, space_id, role) VALUES ($1, $2, 'editor')`,
      [guest.accountId, owner.first],
    );
    const there = { space: owner.first };
    expect((await guest.send("PUT", URL, { ...note("гість"), ...there })).statusCode).toBe(200);
    expect((await owner.send("GET", URL)).statusCode).toBe(404);
    await db.owner.query(
      `UPDATE household.account_spaces SET role = 'viewer' WHERE account_id = $1 AND space_id = $2`,
      [guest.accountId, owner.first],
    );
    expect((await guest.send("GET", URL, there)).statusCode).toBe(403);
    await db.owner.query(`DELETE FROM household.account_spaces WHERE account_id = $1 AND space_id = $2`, [
      guest.accountId,
      owner.first,
    ]);
    expect((await guest.send("GET", URL, there)).statusCode).toBe(404);
    expect((await guest.send("PUT", URL, { ...note("ще"), ...there })).statusCode).toBe(404);
  });

  it("ACC-04@accounts FR 3: without a session no route answers and nothing is written", async () => {
    const before = await stored();
    for (const [method, url, options] of [
      ["GET", "/v1/form-drafts", {}],
      ["GET", URL, {}],
      ["PUT", URL, note("ніхто")],
      ["DELETE", URL, {}],
    ] as const)
      expect((await request(method, url, options)).statusCode, method).toBe(401);
    expect(await stored()).toEqual(before);
  });

  it("ACC-04@accounts FR 3: the module's database role sees and writes a draft only in the bound space", async () => {
    const a = await signedIn("rls-a");
    const b = await signedIn("rls-b");
    expect((await a.send("PUT", URL, note("межа"))).statusCode).toBe(200);
    const household = db.databases.for("household");
    const count = `SELECT count(*)::int AS n FROM space_form_drafts WHERE account_id = $1`;
    const seen = await household.inHousehold(b.first, (q) => q.query<{ n: number }>(count, [a.accountId]));
    expect(seen.rows[0]!.n).toBe(0);
    const own = await household.inHousehold(a.first, (q) => q.query<{ n: number }>(count, [a.accountId]));
    expect(own.rows[0]!.n).toBe(1);
    await expect(
      household.inHousehold(b.first, (q) =>
        q.query(
          `INSERT INTO space_form_drafts (household_id, account_id, form_key, sealed_payload, saved_at, expires_at)
           VALUES ($1, $2, 'goal.new', $3, now(), now() + interval '1 day')`,
          [a.first, b.accountId, Buffer.alloc(40)],
        ),
      ),
    ).rejects.toMatchObject({ code: "42501" });
  });

  it("ACC-04@accounts FR 3: a save waits for the author's save in progress, so the limit of 20 holds (NFR-15@poc FR 17)", async () => {
    const me = await signedIn("limit");
    const author = { householdId: me.first, accountId: me.accountId };
    const keyOf = (i: number) => `goal.edit:01890a5d-ac96-774b-bcce-b302099a80${String(i).padStart(2, "0")}`;
    const insert = (i: number) =>
      db.owner.query(
        `INSERT INTO household.space_form_drafts (household_id, account_id, form_key, sealed_payload, saved_at, expires_at)
         VALUES ($1, $2, $3, $4, now(), now() + interval '1 day')`,
        [me.first, me.accountId, keyOf(i), Buffer.alloc(40)],
      );
    for (let i = 0; i < 19; i++) await insert(i);
    // The 20th save, still open on another connection, holds the author's lock.
    await db.owner.query("BEGIN");
    let late: ReturnType<typeof me.send>;
    try {
      await draftsTx(db.owner as unknown as Parameters<typeof draftsTx>[0]).lockAuthor(author);
      await insert(19);
      late = me.send("PUT", `/v1/form-drafts/${keyOf(20)}`, note("двадцять перша"));
      const settled = late.then(() => true);
      const pause = () => new Promise<false>((resolve) => setTimeout(() => resolve(false), 50));
      for (let i = 0; i < 40; i++) if (await Promise.race([settled, pause()])) break;
    } finally {
      await db.owner.query("COMMIT");
    }
    const answer = await late;
    expect(answer.statusCode).toBe(422);
    expect(answer.json()).toMatchObject({ code: "LIMIT_REACHED", limit: 20 });
    expect((await stored()).filter((r) => r.account_id === me.accountId)).toHaveLength(20);
  });
});
