import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { mountApi } from "../../api.ts";
import { syntheticCaptchaVerifier, SYNTHETIC_CAPTCHA_PASS } from "../../platform/adapters/captcha/index.ts";
import { syntheticBreachedPasswords } from "../../platform/adapters/password-breach/index.ts";
import { localErasureLog } from "../../platform/adapters/erasure-log/index.ts";
import { syntheticMailSender } from "../../platform/adapters/mail/index.ts";
import { memoryObjectStorage, type ObjectStorage } from "../../platform/adapters/object-storage/index.ts";
import { buildServer } from "../../platform/process/server.ts";
import { fakeFlags } from "../../../test/http.ts";
import { leakText } from "../../../test/leak-text.ts";
import { rowCount, spaceRows, withTestErasureDatabases } from "../../../test/erasure-helpers.ts";
import { randomUUID } from "node:crypto";
import { Money } from "@willowsum/domain-kernel";
import { planImport } from "../duplicate-matching/index.ts";
import { createImportCandidates } from "../transactions/index.ts";
import { createHouseholdServices, createHouseholdSpaces, createSpaceErasure } from "../household/index.ts";
import { unavailableKeyManagement } from "../../platform/adapters/kms/index.ts";
import { schedulerDailyTasks } from "../../wiring.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "../../../test/real-modules.ts";
import { createAuditLog } from "../audit/index.ts";
import {
  argon2Hasher,
  authenticateSession,
  createIdentityErasure,
  createIdentityMaintenance,
  createIdentityServices,
  spendSessionStepUp,
} from "../identity/index.ts";
import {
  createClearData,
  createClearDataRecovery,
  createDataErasure,
  createDataErasureServices,
  dataErasureWorkerQueue,
  pendingClearDataSpaces,
} from "./index.ts";
import { CLEAR_DATA_WORD } from "./domain/index.ts";

/**
 * NFR-12 / ACC-07@accounts «Очистити всі дані» (server part) on a real PostgreSQL through the real API: confirmation word,
 * step-up, Owner only, background run, fresh space, the erasure log. IDs follow the requirement PR #1279.
 * The clock is the test's own (`t`).
 */
const WEB = "http://localhost:5173";
const MINUTE = 60_000;
const PASSWORD = "synthetic lower case words";
let db: RealModulesDatabase;
let app: ReturnType<typeof buildServer>;
let logDir: string;
let t = Date.UTC(2026, 11, 5, 10, 0, 0);
let flagOn = true;
const mail = syntheticMailSender();
const pending: Promise<void>[] = [];
let seq = 0;
let ip = 0;
const log = () => localErasureLog({ dir: logDir });
const recordsOf = async (accountId: string) =>
  (await log().records()).filter((r) => r.accountId === accountId);

type Res = Awaited<ReturnType<typeof send>>;
function send(
  method: "GET" | "POST" | "PATCH",
  url: string,
  cookie?: string,
  body?: unknown,
  space?: string,
) {
  return app.inject({
    method,
    url,
    remoteAddress: `192.0.2.${(++ip % 250) + 1}`,
    headers: {
      origin: WEB,
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
      ...(cookie ? { cookie } : {}),
      ...(space !== undefined ? { "willowsum-space": space } : {}),
    },
    ...(body !== undefined ? { payload: JSON.stringify(body) } : {}),
  });
}
const code = (r: Res) => (r.json() as { code?: string }).code;

async function person(label: string, timeZone = "Europe/Kyiv") {
  const email = `acc07-${label}.${++seq}@example.test`;
  await send("POST", "/v1/registrations", undefined, {
    name: "Олена Очищення",
    email,
    password: PASSWORD,
    captchaToken: SYNTHETIC_CAPTCHA_PASS,
    timeZone,
  });
  await Promise.all(pending.splice(0));
  const letter = mail.sent.filter((m) => m.to === email).at(-1)!;
  const token = /\/verify\?token=([A-Za-z0-9_-]{43})/.exec(letter.text)![1]!;
  await send("POST", "/v1/email-confirmations", undefined, { token });
  const res = await send("POST", "/v1/sessions", undefined, { email, password: PASSWORD });
  const cookie = ([res.headers["set-cookie"]].flat() as string[])
    .find((c) => c.startsWith("session="))!
    .split(";")[0]!;
  const { rows } = await db.owner.query<{ id: string }>(
    `SELECT id FROM identity.accounts WHERE email_normalized = $1`,
    [email],
  );
  const accountId = rows[0]!.id;
  const { rows: sp } = await db.owner.query<{ space_id: string }>(
    `SELECT space_id FROM household.account_spaces WHERE account_id = $1`,
    [accountId],
  );
  return { email, cookie, accountId, householdId: sp[0]!.space_id };
}

async function stepUp(cookie: string, action = "clear-data"): Promise<string> {
  const res = await send("POST", "/v1/session/step-up", cookie, { action, password: PASSWORD });
  expect(res.statusCode).toBe(200);
  return (res.json() as { stepUpToken: string }).stepUpToken;
}

async function clear(cookie: string, over: { confirmation?: string; stepUpToken?: string } = {}) {
  return send("POST", "/v1/space/clear-data", cookie, {
    confirmation: over.confirmation ?? CLEAR_DATA_WORD,
    stepUpToken: over.stepUpToken ?? (await stepUp(cookie)),
  });
}

/** The worker's side: the job of the queue, run with the erasure roles. */
async function runJobs(householdId: string): Promise<void> {
  const { rows } = await db.owner.query<{ payload: { requestId: string; timeZone: string | null } }>(
    `SELECT payload FROM data_erasure.jobs WHERE household_id = $1 AND name = 'data-erasure.clear-space'`,
    [householdId],
  );
  for (const { payload } of rows) await runner(payload.requestId);
}
/** The object storage of the worker; a test may swap it for a failing one. */
let objects: ObjectStorage & { objects: ReadonlyMap<string, Buffer> } = memoryObjectStorage();
const runner = (requestId: string) =>
  withTestErasureDatabases(db, (erasureDatabases) =>
    createDataErasure({
      databases: db.databases,
      erasureDatabases,
      log: log(),
      objects,
      now: () => t,
    }).runClearData(requestId),
  );

/** The person comes back with the live session: with no space left, the first-sign-in rule makes one (FR 2). */
async function returnTo(cookie: string): Promise<void> {
  expect((await send("GET", "/v1/space", cookie)).statusCode).toBe(200);
}

/** Rows of the old space left anywhere but in the job that is running (ids only; the queue purges it once done). */
const leftOf = async (householdId: string) =>
  Object.entries(await spaceRows(db, householdId)).filter(
    ([k, v]) => !k.startsWith("data_erasure") && !v.startsWith("0:"),
  );

const spacesOf = async (accountId: string) =>
  (
    await db.owner.query<{ space_id: string }>(
      `SELECT space_id FROM household.account_spaces WHERE account_id = $1`,
      [accountId],
    )
  ).rows.map((r) => r.space_id);

beforeAll(async () => {
  logDir = mkdtempSync(path.join(tmpdir(), "ws-acc07-"));
  db = await setupRealModules(4);
  const spaces = householdSpaces(db);
  const identity = createIdentityServices({
    mail,
    captcha: syntheticCaptchaVerifier(),
    breaches: syntheticBreachedPasswords(),
    audit: createAuditLog(db.databases.for("audit")),
    webOrigin: WEB,
    spaces,
    now: () => t,
    hasher: argon2Hasher(),
    deliver: (task) => void pending.push(task()),
  });
  const dataErasure = createDataErasureServices(
    createClearData({
      databases: db.databases,
      log: log(),
      now: () => t,
      session: {
        account: (token) => authenticateSession(identity, db.databases.for("identity"), token),
        membership: (accountId, requested) => spaces.membershipOf(accountId, requested),
        spendStepUp: async (token, stepUpToken) => {
          const r = await spendSessionStepUp(identity, db.databases.for("identity"), token, {
            action: "clear-data",
            stepUpToken,
          });
          return r.kind === "used" ? "used" : r.kind === "step-up-required" ? "step-up-required" : "none";
        },
      },
    }),
  );
  app = buildServer({
    readiness: async () => ({ ready: true }),
    api: (a) =>
      mountApi(a, {
        databases: db.databases,
        entitlements: "all-enabled",
        flags: {
          ...fakeFlags(),
          isEnabledForAll: async (f: string) => f !== "data-erasure.clear-data" || flagOn,
        },
        identity,
        spaces,
        dataErasure,
        household: createHouseholdServices({ audit: createAuditLog(db.databases.for("audit")) }),
        allowedOrigins: new Set([WEB]),
      }),
  });
  await app.ready();
});
afterAll(async () => {
  await app?.close();
  await db?.close();
  rmSync(logDir, { recursive: true, force: true });
});
beforeEach(() => {
  objects = memoryObjectStorage();
  t += 10 * MINUTE;
  flagOn = true;
});

describe("ACC-07@accounts AC2: a wrong word is refused before anything is spent or deleted", () => {
  it.each(["видалити", "ВИДАЛИТИ ", "DELETE", ""])(
    "the word «%s» → 400 and the step-up is still usable",
    async (word) => {
      const p = await person("ac2");
      const token = await stepUp(p.cookie);
      const res = await clear(p.cookie, { confirmation: word, stepUpToken: token });
      expect(res.statusCode).toBe(400);
      expect(await rowCount(db, p.householdId)).toBeGreaterThan(0);
      expect((await clear(p.cookie, { stepUpToken: token })).statusCode).toBe(200);
    },
  );
});

describe("ACC-07@accounts AC3: no fresh step-up → 403 STEP_UP_REQUIRED and nothing is deleted", () => {
  it("a missing, expired (> 5 min), used or other-action confirmation", async () => {
    const p = await person("ac3");
    expect(
      code(
        await send("POST", "/v1/space/clear-data", p.cookie, {
          confirmation: CLEAR_DATA_WORD,
          stepUpToken: "x".repeat(43),
        }),
      ),
    ).toBe("STEP_UP_REQUIRED");
    const old = await stepUp(p.cookie);
    t += 5 * MINUTE + 1000;
    expect(code(await clear(p.cookie, { stepUpToken: old }))).toBe("STEP_UP_REQUIRED");
    const other = await stepUp(p.cookie, "password-change");
    expect(code(await clear(p.cookie, { stepUpToken: other }))).toBe("STEP_UP_REQUIRED");
    expect(await rowCount(db, p.householdId)).toBeGreaterThan(0);
    expect(await recordsOf(p.accountId)).toEqual([]);
  });

  it("one confirmation clears once, also with two simultaneous requests", async () => {
    const p = await person("ac3-race");
    const token = await stepUp(p.cookie);
    const both = await Promise.all([
      clear(p.cookie, { stepUpToken: token }),
      clear(p.cookie, { stepUpToken: token }),
    ]);
    expect(both.map((r) => r.statusCode).sort()).toEqual([200, 403]);
    expect(await recordsOf(p.accountId)).toHaveLength(1);
  });

  it("an answer with a foreign-looking token or without a session → 401", async () => {
    expect(
      (
        await send("POST", "/v1/space/clear-data", undefined, {
          confirmation: CLEAR_DATA_WORD,
          stepUpToken: "x".repeat(43),
        })
      ).statusCode,
    ).toBe(401);
  });
});

describe("ACC-07@accounts AC4, AC5, FR 2, FR 3, FR 7: the run clears the space, the account stays, a fresh space appears", () => {
  it("the request answers «running», the status follows it; after the run the old space is gone and a new one (new key, EUR, same time zone) is there", async () => {
    const p = await person("ac4", "Europe/Lisbon");
    expect(((await send("GET", "/v1/space/clear-data", p.cookie)).json() as { state: string }).state).toBe(
      "idle",
    );
    const res = await clear(p.cookie);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ state: "running" });
    expect(((await send("GET", "/v1/space/clear-data", p.cookie)).json() as { state: string }).state).toBe(
      "running",
    );
    expect(await rowCount(db, p.householdId)).toBeGreaterThan(0);
    await runJobs(p.householdId);
    expect(await leftOf(p.householdId)).toEqual([]);
    expect(await spacesOf(p.accountId)).toEqual([]);
    await returnTo(p.cookie);
    await returnTo(p.cookie);
    const [fresh, ...rest] = await spacesOf(p.accountId);
    expect(rest).toEqual([]);
    expect(fresh).not.toBe(p.householdId);
    const { rows: old } = await db.owner.query(`SELECT 1 FROM household.households WHERE household_id = $1`, [
      p.householdId,
    ]);
    expect(old).toEqual([]);
    const { rows } = await db.owner.query(
      `SELECT reporting_currency AS currency, time_zone, encryption_key_ref AS key FROM household.households WHERE household_id = $1`,
      [fresh],
    );
    expect(rows[0]).toMatchObject({ currency: "EUR", time_zone: "Europe/Lisbon" });
    expect(((await send("GET", "/v1/space/clear-data", p.cookie)).json() as { state: string }).state).toBe(
      "completed",
    );
    // The account and its session survive.
    expect((await send("GET", "/v1/session", p.cookie)).statusCode).toBe(200);
    expect(
      (await send("POST", "/v1/sessions", undefined, { email: p.email, password: PASSWORD })).statusCode,
    ).toBe(200);
  });
});

describe("ACC-07@accounts AC9: a second confirmation while one runs makes no second request", () => {
  it("the same request is returned and one job is queued", async () => {
    const p = await person("ac9");
    const a = await clear(p.cookie);
    const b = await clear(p.cookie);
    expect((b.json() as { requestId: string }).requestId).toBe((a.json() as { requestId: string }).requestId);
    expect((await recordsOf(p.accountId)).filter((r) => r.kind === "requested")).toHaveLength(1);
    const { rows } = await db.owner.query(`SELECT 1 FROM data_erasure.jobs WHERE household_id = $1`, [
      p.householdId,
    ]);
    expect(rows).toHaveLength(1);
  });
});

describe("ACC-07@accounts AC10: while the space is being cleared the server refuses changes to its data", () => {
  it("a write answers 409 SPACE_CLEARING and changes nothing; reads still work; after the run the fresh space takes writes", async () => {
    const p = await person("ac10");
    await clear(p.cookie);
    const rename = () => send("PATCH", "/v1/space", p.cookie, { name: "Нова назва" });
    const refused = await rename();
    expect(refused.statusCode).toBe(409);
    expect(code(refused)).toBe("SPACE_CLEARING");
    expect((await send("GET", "/v1/space", p.cookie)).statusCode).toBe(200);
    await runJobs(p.householdId);
    await returnTo(p.cookie);
    expect((await rename()).statusCode).toBe(200);
  });
});

describe("ACC-07@accounts AC7: a failed run is repeated whole and the space is not left half cleared", () => {
  it("a run repeated whole leaves no space, and the return makes exactly one", async () => {
    const p = await person("ac7");
    const res = await clear(p.cookie);
    const { requestId } = res.json() as { requestId: string };
    await runner(requestId);
    await runner(requestId);
    expect(await spacesOf(p.accountId)).toEqual([]);
    await returnTo(p.cookie);
    expect(await spacesOf(p.accountId)).toHaveLength(1);
    expect(await leftOf(p.householdId)).toEqual([]);
  });

  it("a run that fails after the erasure and before its completion stays «running»; the repeat completes", async () => {
    const p = await person("ac7-fail");
    const { requestId } = (await clear(p.cookie)).json() as { requestId: string };
    const good = log();
    const failing = withTestErasureDatabases(db, (erasureDatabases) =>
      createDataErasure({
        databases: db.databases,
        erasureDatabases,
        log: {
          records: () => good.records(),
          append: async () => {
            throw new Error("the completion could not be recorded");
          },
        },
        objects: memoryObjectStorage(),
        now: () => t,
      }).runClearData(requestId),
    );
    await expect(failing).rejects.toThrow("the completion could not be recorded");
    expect(await leftOf(p.householdId)).toEqual([]);
    expect(await spacesOf(p.accountId)).toEqual([]);
    expect(((await send("GET", "/v1/space/clear-data", p.cookie)).json() as { state: string }).state).toBe(
      "running",
    );
    await runner(requestId);
    expect(await spacesOf(p.accountId)).toEqual([]);
    expect(((await send("GET", "/v1/space/clear-data", p.cookie)).json() as { state: string }).state).toBe(
      "completed",
    );
  });

  it("a job in state dead is put back by the daily recovery, and its space is found through the log", async () => {
    const p = await person("ac7-dead");
    await clear(p.cookie);
    await db.owner.query(
      `UPDATE data_erasure.jobs SET state = 'dead', attempts = 8 WHERE household_id = $1`,
      [p.householdId],
    );
    expect(await pendingClearDataSpaces(log(), () => t)).toContain(p.householdId);
    expect(
      await createClearDataRecovery(db.databases.for("data-erasure"), log()).run(),
    ).toBeGreaterThanOrEqual(1);
    const { rows } = await db.owner.query(`SELECT state FROM data_erasure.jobs WHERE household_id = $1`, [
      p.householdId,
    ]);
    expect(rows[0]).toMatchObject({ state: "queued" });
  });

  it("without a runner the worker takes no job; with one it has the handler", () => {
    expect(dataErasureWorkerQueue(db.databases.for("data-erasure")).handlers).toEqual([]);
    expect(
      dataErasureWorkerQueue(db.databases.for("data-erasure"), { run: async () => {} }).handlers,
    ).toHaveLength(1);
  });
});

describe("ACC-07@accounts AC8, FR 8: the log records who, when and which space, with reason «user-request», no content", () => {
  it("the request and completion records carry scope «space» and no data", async () => {
    const p = await person("ac8");
    const { requestId } = (await clear(p.cookie)).json() as { requestId: string };
    await runner(requestId);
    const records = await recordsOf(p.accountId);
    expect(records.map((r) => [r.kind, r.scope])).toEqual([
      ["requested", "space"],
      ["completed", "space"],
    ]);
    expect(JSON.stringify(records)).not.toContain("Олена");
    const entries = await createAuditLog(db.databases.for("audit")).platformEntriesFor({
      type: "transactions.records",
      id: p.householdId,
    });
    // The run's pass says «user-request»; the pass after the key step, which sweeps writes made during the run, says
    // «erasure-sweep» (security review #1283).
    expect(entries.map((e) => [e.action, e.changes[0]!.after])).toEqual([
      ["delete", "user-request"],
      ["delete", "erasure-sweep"],
    ]);
    expect(
      (
        await createAuditLog(db.databases.for("audit")).platformEntriesFor({
          type: "identity.account",
          id: p.accountId,
        })
      ).filter((e) => e.action === "delete"),
    ).toEqual([]);
  });
});

describe("ACC-07@accounts FR 3, scope: a re-application after a restore never touches the new space or the account", () => {
  it("reapply of a record of scope «space» leaves the fresh space and the account", async () => {
    const p = await person("reapply");
    const { requestId } = (await clear(p.cookie)).json() as { requestId: string };
    await runner(requestId);
    await returnTo(p.cookie);
    const [fresh] = await spacesOf(p.accountId);
    const before = await rowCount(db, fresh!);
    await withTestErasureDatabases(db, (erasureDatabases) =>
      createDataErasure({
        databases: db.databases,
        erasureDatabases,
        log: log(),
        objects: memoryObjectStorage(),
        now: () => t,
      }).reapply(),
    );
    expect(await rowCount(db, fresh!)).toBe(before);
    const { rows } = await db.owner.query(`SELECT 1 FROM identity.accounts WHERE id = $1`, [p.accountId]);
    expect(rows).toHaveLength(1);
  });
});

describe("ACC-07@accounts AC11, AC12, FR 3, FR 4, rights: only the Owner of the own space; shared spaces refused; others untouched", () => {
  it("a member who is not Owner → 403 FORBIDDEN and the confirmation is not spent", async () => {
    const owner = await person("rights-owner");
    const member = await person("rights-member");
    await db.owner.query(`UPDATE household.account_spaces SET role = 'editor' WHERE account_id = $1`, [
      member.accountId,
    ]);
    const token = await stepUp(member.cookie);
    expect(code(await clear(member.cookie, { stepUpToken: token }))).toBe("FORBIDDEN");
    await db.owner.query(`UPDATE household.account_spaces SET role = 'owner' WHERE account_id = $1`, [
      member.accountId,
    ]);
    expect((await clear(member.cookie, { stepUpToken: token })).statusCode).toBe(200);
    expect(await rowCount(db, owner.householdId)).toBeGreaterThan(0);
  });

  it("ACC-07@accounts AC11, FR 4 SPACE_SHARED: another member exists → 409 SPACE_SHARED, nothing is deleted or recorded", async () => {
    const owner = await person("shared-owner");
    const other = await person("shared-other");
    await db.owner.query(
      `INSERT INTO household.account_spaces (account_id, space_id, role) VALUES ($1, $2, 'viewer')`,
      [other.accountId, owner.householdId],
    );
    const before = await rowCount(db, owner.householdId);
    const token = await stepUp(owner.cookie);
    const res = await clear(owner.cookie, { stepUpToken: token });
    expect(res.statusCode).toBe(409);
    expect(code(res)).toBe("SPACE_SHARED");
    expect(await rowCount(db, owner.householdId)).toBe(before);
    expect(await recordsOf(owner.accountId)).toEqual([]);
    // The refusal did not spend the confirmation: once the other member is gone the same one clears.
    await db.owner.query(`DELETE FROM household.account_spaces WHERE account_id = $1`, [other.accountId]);
    expect((await clear(owner.cookie, { stepUpToken: token })).statusCode).toBe(200);
  });

  it("ACC-07@accounts AC12: another person's space is untouched by a run of mine", async () => {
    const mine = await person("iso-mine");
    const theirs = await person("iso-theirs");
    const before = await rowCount(db, theirs.householdId);
    const { requestId } = (await clear(mine.cookie)).json() as { requestId: string };
    await runner(requestId);
    expect(await rowCount(db, theirs.householdId)).toBe(before);
    expect(await spacesOf(theirs.accountId)).toEqual([theirs.householdId]);
  });
});

describe("ACC-08@accounts FR 10: with several spaces the clear takes every own space, whatever the request names", () => {
  /** A second own space of the account, with its owner person (FR 4). */
  const secondSpace = async (accountId: string) => {
    const made = await householdSpaces(db).createSpace({
      accountId,
      displayName: "Олена Очищення",
      name: "Друга синтетична",
    });
    expect(made.kind).toBe("created");
    return (made as { householdId: string }).householdId;
  };
  const clearIn = async (cookie: string, stepUpToken: string, space: string) =>
    send("POST", "/v1/space/clear-data", cookie, { confirmation: CLEAR_DATA_WORD, stepUpToken }, space);

  it("ACC-08@accounts FR 7: another account's space in the header → 404, nothing spent or deleted", async () => {
    const p = await person("ac08-foreign");
    const other = await person("ac08-other");
    const token = await stepUp(p.cookie);
    const res = await clearIn(p.cookie, token, other.householdId);
    expect(res.statusCode).toBe(404);
    // The state is the account's own, whatever space is named (a just cleared one is still in the client's header).
    expect(
      (await send("GET", "/v1/space/clear-data", p.cookie, undefined, other.householdId)).json(),
    ).toMatchObject({ state: "idle" });
    expect(await recordsOf(p.accountId)).toEqual([]);
    expect(await rowCount(db, other.householdId)).toBeGreaterThan(0);
    expect((await clear(p.cookie, { stepUpToken: token })).statusCode).toBe(200);
  });

  it("ACC-08@accounts FR 10: naming the second space clears it and the first one too", async () => {
    const p = await person("ac08-second");
    const second = await secondSpace(p.accountId);
    // A stored answer of POST /v1/spaces: it goes with the space (household 0008, ON DELETE CASCADE).
    await db.owner.query(
      `INSERT INTO household.idempotency_keys (household_id, key, request_hash, expires_at)
       VALUES ($1, 'synthetic-key', repeat('0', 64), now() + interval '1 day')`,
      [second],
    );
    expect((await leftOf(second)).map(([table]) => table)).toContain("household.idempotency_keys");
    const res = await clearIn(p.cookie, await stepUp(p.cookie), second);
    expect(res.statusCode).toBe(200);
    expect(
      ((await send("GET", "/v1/space/clear-data", p.cookie, undefined, second)).json() as { state: string })
        .state,
    ).toBe("running");
    const { requestId } = res.json() as { requestId: string };
    await runner(requestId);
    expect(await leftOf(second)).toEqual([]);
    expect(await leftOf(p.householdId)).toEqual([]);
    expect(await spacesOf(p.accountId)).toEqual([]);
  });
});

describe("ACC-07@accounts: the flag", () => {
  it("off → 404 and nothing is spent", async () => {
    const p = await person("flag");
    flagOn = false;
    expect((await clear(p.cookie)).statusCode).toBe(404);
  });
});

describe("ACC-07@accounts FR 7, AC7 (UI part): a dead run is «failed» and «Повторити» puts it back", () => {
  const stateOf = async (cookie: string) =>
    (await send("GET", "/v1/space/clear-data", cookie)).json() as {
      state: string;
      failed: boolean;
      failedAt?: string;
    };
  const kill = (householdId: string) =>
    db.owner.query(
      `UPDATE data_erasure.jobs SET state = 'dead', attempts = 8, finished_at = $2 WHERE household_id = $1`,
      [householdId, new Date(t).toISOString()],
    );
  const retry = (cookie?: string) => send("POST", "/v1/space/clear-data/retry", cookie, {});

  it("a queued or running job is «running» with failed false; a dead one is «running» with failed true and failedAt", async () => {
    const p = await person("fail-state");
    await clear(p.cookie);
    expect(await stateOf(p.cookie)).toMatchObject({ state: "running", failed: false });
    await db.owner.query(`UPDATE data_erasure.jobs SET state = 'running' WHERE household_id = $1`, [
      p.householdId,
    ]);
    expect(await stateOf(p.cookie)).toMatchObject({ state: "running", failed: false });
    await kill(p.householdId);
    expect(await stateOf(p.cookie)).toMatchObject({
      state: "running",
      failed: true,
      failedAt: new Date(t).toISOString(),
    });
  });

  it("retry needs no new step-up, requeues only the caller's dead run, logs it without data, and the run completes", async () => {
    const p = await person("retry");
    const other = await person("retry-other");
    const { requestId } = (await clear(p.cookie)).json() as { requestId: string };
    await clear(other.cookie);
    await kill(p.householdId);
    await kill(other.householdId);
    const res = await retry(p.cookie);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ state: "running" });
    expect(await stateOf(p.cookie)).toMatchObject({ state: "running", failed: false });
    expect(await stateOf(other.cookie)).toMatchObject({ state: "running", failed: true });
    const { rows } = await db.owner.query<{ state: string; attempts: number }>(
      `SELECT state, attempts FROM data_erasure.jobs WHERE household_id = $1`,
      [p.householdId],
    );
    expect(rows[0]).toMatchObject({ state: "queued", attempts: 0 });
    const records = await recordsOf(p.accountId);
    expect(records.map((r) => r.kind)).toEqual(["requested", "retried"]);
    expect(records[1]).toMatchObject({ requestId, householdIds: [p.householdId], scope: "space" });
    expect(JSON.stringify(records)).not.toContain("Олена");
    await runner(requestId);
    expect(await stateOf(p.cookie)).toMatchObject({ state: "completed", failed: false });
  });

  it("nothing failed to retry → 409 CLEAR_NOTHING_TO_RETRY, also while running, after completion and with no request", async () => {
    const p = await person("retry-none");
    expect(code(await retry(p.cookie))).toBe("CLEAR_NOTHING_TO_RETRY");
    const { requestId } = (await clear(p.cookie)).json() as { requestId: string };
    const running = await retry(p.cookie);
    expect(running.statusCode).toBe(409);
    expect(code(running)).toBe("CLEAR_NOTHING_TO_RETRY");
    await runner(requestId);
    expect(code(await retry(p.cookie))).toBe("CLEAR_NOTHING_TO_RETRY");
    expect((await recordsOf(p.accountId)).map((r) => r.kind)).toEqual(["requested", "completed"]);
  });

  it("retry without a session → 401 and with the function off → 404; the dead run stays dead", async () => {
    const p = await person("retry-guard");
    await clear(p.cookie);
    await kill(p.householdId);
    expect((await retry(undefined)).statusCode).toBe(401);
    flagOn = false;
    expect((await retry(p.cookie)).statusCode).toBe(404);
    flagOn = true;
    expect(await stateOf(p.cookie)).toMatchObject({ state: "running", failed: true });
  });
});

describe("ACC-07@accounts FR 7, AC7, AC11, rights (security review #1311): the retry keeps every guard of the start", () => {
  const kill = (householdId: string) =>
    db.owner.query(
      `UPDATE data_erasure.jobs SET state = 'dead', attempts = 8, finished_at = $2 WHERE household_id = $1`,
      [householdId, new Date(t).toISOString()],
    );
  const retry = (cookie?: string) => send("POST", "/v1/space/clear-data/retry", cookie, {});
  const jobState = async (householdId: string) =>
    (
      await db.owner.query<{ state: string }>(`SELECT state FROM data_erasure.jobs WHERE household_id = $1`, [
        householdId,
      ])
    ).rows.map((r) => r.state);

  it("a member who is not Owner → 403 FORBIDDEN; an unknown session → 401; the dead run stays dead and nothing is logged", async () => {
    const p = await person("sec-retry-role");
    await clear(p.cookie);
    await kill(p.householdId);
    await db.owner.query(`UPDATE household.account_spaces SET role = 'editor' WHERE account_id = $1`, [
      p.accountId,
    ]);
    const forbidden = await retry(p.cookie);
    expect(forbidden.statusCode).toBe(403);
    expect(code(forbidden)).toBe("FORBIDDEN");
    expect((await retry("session=" + "x".repeat(43))).statusCode).toBe(401);
    expect(await jobState(p.householdId)).toEqual(["dead"]);
    expect((await recordsOf(p.accountId)).map((r) => r.kind)).toEqual(["requested"]);
    for (const res of [forbidden]) {
      const text = res.body;
      expect(text).not.toContain(p.householdId);
      expect(text).not.toContain(p.accountId);
    }
  });

  it("two simultaneous retries put the run back once: one 200, one 409, one «retried» record", async () => {
    const p = await person("sec-retry-race");
    await clear(p.cookie);
    await kill(p.householdId);
    const answers = (await Promise.all([retry(p.cookie), retry(p.cookie)])).map((r) => r.statusCode).sort();
    expect(answers).toEqual([200, 409]);
    expect(await jobState(p.householdId)).toEqual(["queued"]);
    expect((await recordsOf(p.accountId)).filter((r) => r.kind === "retried")).toHaveLength(1);
  });

  it("a member who joined after the request: the retried run still refuses SPACE_SHARED and erases nothing", async () => {
    const owner = await person("sec-retry-shared");
    const other = await person("sec-retry-joiner");
    const { requestId } = (await clear(owner.cookie)).json() as { requestId: string };
    await db.owner.query(
      `INSERT INTO household.account_spaces (account_id, space_id, role) VALUES ($1, $2, 'viewer')`,
      [other.accountId, owner.householdId],
    );
    await kill(owner.householdId);
    const before = await rowCount(db, owner.householdId);
    expect((await retry(owner.cookie)).statusCode).toBe(200);
    await expect(runner(requestId)).rejects.toMatchObject({ code: "SPACE_SHARED" });
    expect(await rowCount(db, owner.householdId)).toBe(before);
    expect((await recordsOf(owner.accountId)).map((r) => r.kind)).toEqual(["requested", "retried"]);
    expect(await spacesOf(other.accountId)).toContain(owner.householdId);
  });

  it("while «failed» and after the retry the space stays write-locked (409 SPACE_CLEARING)", async () => {
    const p = await person("sec-retry-lock");
    await clear(p.cookie);
    await kill(p.householdId);
    const rename = () => send("PATCH", "/v1/space", p.cookie, { name: "Нова назва" });
    expect(code(await rename())).toBe("SPACE_CLEARING");
    await retry(p.cookie);
    expect(code(await rename())).toBe("SPACE_CLEARING");
  });

  it("the «retried» record holds ids, time and scope only; the 409 answer names nothing", async () => {
    const p = await person("sec-retry-log");
    const { requestId } = (await clear(p.cookie)).json() as { requestId: string };
    await kill(p.householdId);
    await retry(p.cookie);
    const retried = (await recordsOf(p.accountId)).find((r) => r.kind === "retried")!;
    expect(Object.keys(retried).sort()).toEqual([
      "accountId",
      "at",
      "householdIds",
      "kind",
      "requestId",
      "scope",
    ]);
    const none = await retry(p.cookie);
    expect(none.statusCode).toBe(409);
    expect(leakText(none.body)).not.toContain(requestId);
    expect(leakText(none.body)).not.toContain(p.householdId);
  });
  it("only the job of the latest request goes back: another dead job of the same space stays dead", async () => {
    const p = await person("sec-retry-key");
    await clear(p.cookie);
    await kill(p.householdId);
    await db.owner.query(
      `INSERT INTO data_erasure.jobs (household_id, name, dedupe_key, payload, state, attempts, finished_at)
       SELECT household_id, name, '00000000-0000-4000-8000-000000000000', payload, 'dead', 8, finished_at
         FROM data_erasure.jobs WHERE household_id = $1`,
      [p.householdId],
    );
    expect((await retry(p.cookie)).statusCode).toBe(200);
    expect((await jobState(p.householdId)).sort()).toEqual(["dead", "queued"]);
  });
});

const STATEMENT_SHA = Buffer.alloc(32, 7);
const STATEMENT_ROW = { date: "2026-10-03", amount: "-42.17", description: "Синтетичний магазин" };

/**
 * What a first import leaves in a space (all synthetic): the stored statement with its SHA-256 (the file duplicate key,
 * IMP-01) and its object, the batch with its applied result, the skipped-row record, the imported transaction with
 * its bank text (the row duplicate key, IMP-04) and the module's write record (idempotency of the apply).
 */
async function importOnce(p: { accountId: string; householdId: string }) {
  const account = randomUUID();
  const batch = randomUUID();
  const file = randomUUID();
  const fileId = randomUUID();
  const key = `spaces/${p.householdId}/files/${fileId}`;
  await objects.put(key, Buffer.from("synthetic statement bytes"));
  await db.databases.for("file-storage").inHousehold(p.householdId, (q) =>
    q.query(
      `INSERT INTO files (household_id, id, kind, format, content_type, file_name, size_bytes, sha256, object_key)
       VALUES ($1, $2, 'statement', 'csv', 'text/csv', 'synthetic.csv', 25, $3, $4)`,
      [p.householdId, fileId, STATEMENT_SHA, key],
    ),
  );
  await db.databases.for("import-sessions").inHousehold(p.householdId, async (q) => {
    await q.query(
      `INSERT INTO batches (household_id, id, state, created_by, version, created_at, last_action_at)
       VALUES ($1, $2, 'applied', $3, 1, now(), now())`,
      [p.householdId, batch, p.accountId],
    );
    await q.query(
      `INSERT INTO batch_files (household_id, id, batch_id, position, file_name, rejection_code)
       VALUES ($1, $2, $3, 1, 'synthetic.csv', 'UNSUPPORTED_FORMAT')`,
      [p.householdId, file, batch],
    );
    await q.query(
      `INSERT INTO skipped_rows (household_id, batch_id, batch_file_id, row_number, account_id, of_transaction_id, of_batch_id)
       VALUES ($1, $2, $3, 3, $4, $5, $6)`,
      [p.householdId, batch, file, account, randomUUID(), randomUUID()],
    );
  });
  await db.databases.for("transactions").inHousehold(p.householdId, async (q) => {
    await q.query(
      `INSERT INTO transactions (household_id, id, account_id, subaccount_id, amount, currency, occurred_on, counterparty,
         source, import_batch_id, import_file_id, import_row, bank_description)
       VALUES ($1, $2, $3, $4, $5, 'EUR', $6, 'Синтетичний магазин', 'imported', $7, $8, 1, $9)`,
      [
        p.householdId,
        randomUUID(),
        account,
        randomUUID(),
        STATEMENT_ROW.amount,
        STATEMENT_ROW.date,
        batch,
        file,
        STATEMENT_ROW.description,
      ],
    );
    await q.query(
      `INSERT INTO import_writes (household_id, import_batch_id, counts, written_by, written_at)
       VALUES ($1, $2, '{"import":1}'::jsonb, $3, now())`,
      [p.householdId, batch, p.accountId],
    );
  });
  return { account, key };
}

/** What the next import of the same statement would look up in a space: its file by SHA-256, its rows as candidates. */
async function lookups(householdId: string, accountId: string) {
  const { rows } = await db.owner.query<{ n: string }>(
    `SELECT count(*)::text AS n FROM file_storage.files WHERE household_id = $1 AND sha256 = $2`,
    [householdId, STATEMENT_SHA],
  );
  const candidates = await createImportCandidates(db.databases.for("transactions")).page(householdId, {
    accountId,
    from: "2026-09-01",
    to: "2026-12-31",
    limit: 100,
  });
  return { sameFiles: Number(rows[0]!.n), candidates };
}

describe("ACC-07@accounts AC6, FR 6: after the clear the same statement is imported as the first one, with no duplicates", () => {
  it("ACC-07@accounts AC6: the duplicate keys (file SHA-256, imported rows, write records), import sessions and stored files are gone; the same rows plan as new", async () => {
    const p = await person("ac6");
    const seeded = await importOnce(p);
    const before = await lookups(p.householdId, seeded.account);
    expect(before.sameFiles).toBe(1);
    expect(before.candidates).toHaveLength(1);
    const incoming = [
      {
        row: 1,
        date: STATEMENT_ROW.date,
        amount: Money.of(STATEMENT_ROW.amount, "EUR"),
        description: STATEMENT_ROW.description,
        balance: null,
        status: "posted" as const,
      },
    ];
    const plan = (householdId: string, rows: Awaited<ReturnType<typeof lookups>>["candidates"]) =>
      planImport({ candidates: { page: async () => rows } }, householdId, {
        batchId: randomUUID(),
        accountId: seeded.account,
        rows: incoming,
        sameFileAppliedIn: null,
      });
    expect((await plan(p.householdId, before.candidates)).map((o) => o.kind)).toEqual(["duplicate"]);

    const { requestId } = (await clear(p.cookie)).json() as { requestId: string };
    await runner(requestId);

    // The old space has not one row left anywhere, and the stored file's object is gone.
    expect(await leftOf(p.householdId)).toEqual([]);
    expect(await lookups(p.householdId, seeded.account)).toEqual({ sameFiles: 0, candidates: [] });
    expect([...objects.objects.keys()].filter((k) => k.startsWith(`spaces/${p.householdId}/`))).toEqual([]);
    expect(objects.objects.has(seeded.key)).toBe(false);
    // The fresh space has nothing to match against: the same statement is new there, not a duplicate.
    await returnTo(p.cookie);
    const [fresh] = await spacesOf(p.accountId);
    const after = await lookups(fresh!, seeded.account);
    expect(after).toEqual({ sameFiles: 0, candidates: [] });
    expect((await plan(fresh!, after.candidates)).map((o) => o.kind)).toEqual(["import"]);
    const rows = await spaceRows(db, fresh!);
    for (const table of [
      "transactions.transactions",
      "transactions.import_writes",
      "import_sessions.batches",
      "import_sessions.skipped_rows",
      "file_storage.files",
    ])
      expect(rows[table] ?? "0:").toMatch(/^0:/);
  });

  it("ACC-07@accounts AC6, rights: the run touches no other space's file keys, imported rows or objects", async () => {
    const mine = await person("ac6-mine");
    const theirs = await person("ac6-theirs");
    const mineSeed = await importOnce(mine);
    const theirSeed = await importOnce(theirs);
    const before = await lookups(theirs.householdId, theirSeed.account);
    const { requestId } = (await clear(mine.cookie)).json() as { requestId: string };
    await runner(requestId);
    expect(await lookups(mine.householdId, mineSeed.account)).toEqual({ sameFiles: 0, candidates: [] });
    expect(await lookups(theirs.householdId, theirSeed.account)).toEqual(before);
    expect(objects.objects.has(theirSeed.key)).toBe(true);
    expect(objects.objects.has(mineSeed.key)).toBe(false);
  });
});

describe("ACC-07@accounts EC1: there is no recovery period and no way back", () => {
  it("ACC-07@accounts EC1: one run at the moment of the request removes the data (no 30-day wait) and the app offers no restore", async () => {
    const p = await person("ec1");
    const seeded = await importOnce(p);
    const { requestId } = (await clear(p.cookie)).json() as { requestId: string };
    const asked = t;
    await runner(requestId);
    expect(t).toBe(asked);
    expect(await leftOf(p.householdId)).toEqual([]);
    expect(objects.objects.has(seeded.key)).toBe(false);
    for (const url of ["/v1/space/clear-data/restore", "/v1/space/clear-data/cancel"])
      expect((await send("POST", url, p.cookie, {})).statusCode).toBe(404);
    // A repeated clear with a new confirmation is a new request for the fresh space, not a restore of the old one.
    expect(((await send("GET", "/v1/space/clear-data", p.cookie)).json() as { state: string }).state).toBe(
      "completed",
    );
  });
});

describe("ACC-07@accounts EC2: a run is not complete until every part is erased; the repeat finishes it", () => {
  it("ACC-07@accounts EC2: a stored file that cannot be deleted keeps the run «running» and the key; the repeat completes (no bank connections exist in this release)", async () => {
    const p = await person("ec2");
    const seeded = await importOnce(p);
    const { requestId } = (await clear(p.cookie)).json() as { requestId: string };
    const good = objects;
    objects = {
      ...good,
      objects: good.objects,
      delete: async () => {
        throw new Error("the storage is unreachable");
      },
    };
    await expect(runner(requestId)).rejects.toThrow("the storage is unreachable");
    expect(((await send("GET", "/v1/space/clear-data", p.cookie)).json() as { state: string }).state).toBe(
      "running",
    );
    expect((await recordsOf(p.accountId)).map((r) => r.kind)).toEqual(["requested"]);
    expect(await spacesOf(p.accountId)).toEqual([p.householdId]);
    const { rows } = await db.owner.query(`SELECT 1 FROM household.households WHERE household_id = $1`, [
      p.householdId,
    ]);
    expect(rows).toHaveLength(1);
    expect(good.objects.has(seeded.key)).toBe(true);
    objects = good;
    await runner(requestId);
    expect(good.objects.has(seeded.key)).toBe(false);
    expect(await leftOf(p.householdId)).toEqual([]);
    expect((await recordsOf(p.accountId)).map((r) => r.kind)).toEqual(["requested", "completed"]);
    expect(await spacesOf(p.accountId)).toEqual([]);
  });
});

describe("ACC-07@accounts EC3: closing the tab does not stop the run", () => {
  it("ACC-07@accounts EC3: with no further request of the client the run completes; the next sign-in shows «completed» and the empty space", async () => {
    const p = await person("ec3");
    const { requestId } = (await clear(p.cookie)).json() as { requestId: string };
    // The client is gone: nothing asks again until the worker is done.
    await runner(requestId);
    const login = await send("POST", "/v1/sessions", undefined, { email: p.email, password: PASSWORD });
    expect(login.statusCode).toBe(200);
    const cookie = ([login.headers["set-cookie"]].flat() as string[])
      .find((c) => c.startsWith("session="))!
      .split(";")[0]!;
    expect(((await send("GET", "/v1/space/clear-data", cookie)).json() as { state: string }).state).toBe(
      "completed",
    );
    const [fresh] = await spacesOf(p.accountId);
    expect(fresh).not.toBe(p.householdId);
    expect(await leftOf(p.householdId)).toEqual([]);
  });
});

describe("ACC-07@accounts: GET /v1/space/clear-data without erasure services is 500 INTERNAL (not 503)", () => {
  it("answers 500 INTERNAL, as documented on the route, when the process has no erasure services", async () => {
    const bare = buildServer({
      readiness: async () => ({ ready: true }),
      api: (a) =>
        mountApi(a, {
          databases: db.databases,
          entitlements: "all-enabled",
          flags: { ...fakeFlags(), isEnabledForAll: async () => true },
          allowedOrigins: new Set([WEB]),
        }),
    });
    await bare.ready();
    try {
      const res = await bare.inject({
        method: "GET",
        url: "/v1/space/clear-data",
        headers: { origin: WEB },
      });
      expect(res.statusCode).toBe(500);
      expect(code(res as Res)).toBe("INTERNAL");
    } finally {
      await bare.close();
    }
  });
});

describe("ACC-07@accounts AC6, rights (security review #1332): another space's import data is byte-for-byte untouched", () => {
  it("ACC-07@accounts AC6: every row of the other space (files, batches, skipped rows, transactions, write records) keeps its digest", async () => {
    const mine = await person("ac6-digest-mine");
    const theirs = await person("ac6-digest-theirs");
    await importOnce(mine);
    const theirSeed = await importOnce(theirs);
    const before = await spaceRows(db, theirs.householdId);
    for (const table of [
      "file_storage.files",
      "import_sessions.batches",
      "import_sessions.skipped_rows",
      "transactions.transactions",
      "transactions.import_writes",
    ])
      expect(before[table]).toMatch(/^1:/);
    const { requestId } = (await clear(mine.cookie)).json() as { requestId: string };
    await runner(requestId);
    expect(await leftOf(mine.householdId)).toEqual([]);
    expect(await spaceRows(db, theirs.householdId)).toEqual(before);
    expect(objects.objects.get(theirSeed.key)?.toString()).toBe("synthetic statement bytes");
  });
});

describe("ACC-07@accounts (security review #1332): the 500 of GET /v1/space/clear-data without erasure services leaks nothing", () => {
  it("the body is the generic problem only: no configuration name, path, stack, cookie or ids, for a signed-in caller too", async () => {
    const p = await person("no-services");
    const bare = buildServer({
      readiness: async () => ({ ready: true }),
      api: (a) =>
        mountApi(a, {
          databases: db.databases,
          entitlements: "all-enabled",
          flags: { ...fakeFlags(), isEnabledForAll: async () => true },
          allowedOrigins: new Set([WEB]),
        }),
    });
    await bare.ready();
    try {
      for (const cookie of [undefined, p.cookie]) {
        const res = await bare.inject({
          method: "GET",
          url: "/v1/space/clear-data",
          headers: cookie ? { origin: WEB, cookie } : { origin: WEB },
        });
        expect(res.statusCode).toBe(500);
        const body = leakText(res.body);
        expect(code(res as Res)).toBe("INTERNAL");
        for (const secret of [
          "WS_ERASURE",
          "erasure",
          "stack",
          "services",
          logDir,
          p.householdId,
          p.accountId,
          p.email,
        ])
          expect(body).not.toContain(secret);
        if (cookie) expect(body).not.toContain(cookie.split("=")[1]!);
      }
    } finally {
      await bare.close();
    }
  });
});

/** A second own space of the account, with its owner person (ACC-08@accounts FR 4). */
async function ownSpace(accountId: string): Promise<string> {
  const made = await householdSpaces(db).createSpace({
    accountId,
    displayName: "Олена Очищення",
    name: "Ще одна синтетична",
  });
  expect(made.kind).toBe("created");
  return (made as { householdId: string }).householdId;
}
const join = (accountId: string, householdId: string) =>
  db.owner.query(
    `INSERT INTO household.account_spaces (account_id, space_id, role) VALUES ($1, $2, 'viewer')`,
    [accountId, householdId],
  );
const status = async (cookie: string) =>
  (await send("GET", "/v1/space/clear-data", cookie)).json() as {
    state: string;
    failed: boolean;
    requestId?: string;
  };
/** The worker's side with a storage that fails on the files of one space: the run stops there. */
function failingAt(householdId: string): ObjectStorage {
  const good = objects;
  return {
    put: (k, b) => good.put(k, b),
    get: (k) => good.get(k),
    delete: (k) => good.delete(k),
    list: async (prefix) => {
      if (prefix.includes(householdId)) throw new Error("the storage is unreachable");
      return good.list(prefix);
    },
  };
}
const runWith = (requestId: string, storage: ObjectStorage) =>
  withTestErasureDatabases(db, (erasureDatabases) =>
    createDataErasure({
      databases: db.databases,
      erasureDatabases,
      log: log(),
      objects: storage,
      now: () => t,
    }).runClearData(requestId),
  );
const requestIdOf = (r: Res) => (r.json() as { requestId: string }).requestId;

describe("ACC-08@accounts FR 10: «clear all data» over several spaces", () => {
  it("ACC-08@accounts AC13, NFR-12@accounts AC3: every own space goes with its key and files, a space the account is a member of stays; the return makes one Owner space; the log lists each space without content", async () => {
    const p = await person("ac13", "Europe/Lisbon");
    const second = await ownSpace(p.accountId);
    const theirs = await person("ac13-theirs");
    await join(p.accountId, theirs.householdId);
    const untouched = await rowCount(db, theirs.householdId);
    const fileKey = `spaces/${second}/files/${randomUUID()}`;
    await objects.put(fileKey, Buffer.from("synthetic"));
    // Named: the space of the others. The own ones are cleared all the same.
    const res = await send(
      "POST",
      "/v1/space/clear-data",
      p.cookie,
      { confirmation: CLEAR_DATA_WORD, stepUpToken: await stepUp(p.cookie) },
      theirs.householdId,
    );
    expect(res.statusCode).toBe(200);
    await runner(requestIdOf(res));
    for (const id of [p.householdId, second]) expect(await leftOf(id)).toEqual([]);
    expect(objects.objects.has(fileKey)).toBe(false);
    expect(await rowCount(db, theirs.householdId)).toBe(untouched);
    expect(await spacesOf(p.accountId)).toEqual([theirs.householdId]);
    const records = await recordsOf(p.accountId);
    expect(records.map((r) => r.kind)).toEqual(["requested", "completed"]);
    expect([...records[1]!.householdIds].sort()).toEqual([p.householdId, second].sort());
    expect(JSON.stringify(records)).not.toContain("синтетична");
    // Leaving the others' space (no such action yet): with no space at all the return makes exactly one.
    await db.owner.query(`DELETE FROM household.account_spaces WHERE account_id = $1`, [p.accountId]);
    await returnTo(p.cookie);
    const { rows } = await db.owner.query(
      `SELECT m.role, h.time_zone, h.reporting_currency AS currency FROM household.account_spaces m
         JOIN household.households h ON h.household_id = m.space_id WHERE m.account_id = $1`,
      [p.accountId],
    );
    expect(rows).toEqual([{ role: "owner", time_zone: "Europe/Lisbon", currency: "EUR" }]);
  });

  it("ACC-08@accounts AC14: one own space with another member → 409 SPACE_SHARED for all, nothing erased or recorded, the confirmation kept", async () => {
    const p = await person("ac14");
    const second = await ownSpace(p.accountId);
    const other = await person("ac14-other");
    await join(other.accountId, second);
    const before = [await rowCount(db, p.householdId), await rowCount(db, second)];
    const token = await stepUp(p.cookie);
    const res = await clear(p.cookie, { stepUpToken: token });
    expect(res.statusCode).toBe(409);
    expect(code(res)).toBe("SPACE_SHARED");
    expect([await rowCount(db, p.householdId), await rowCount(db, second)]).toEqual(before);
    expect(await recordsOf(p.accountId)).toEqual([]);
    await db.owner.query(`DELETE FROM household.account_spaces WHERE account_id = $1 AND space_id = $2`, [
      other.accountId,
      second,
    ]);
    expect((await clear(p.cookie, { stepUpToken: token })).statusCode).toBe(200);
  });

  it("ACC-08@accounts AC14: a member who joins the second space before the run keeps every space; during the run no one joins", async () => {
    const p = await person("join-race");
    const second = await ownSpace(p.accountId);
    const other = await person("join-race-other");
    const requestId = requestIdOf(await clear(p.cookie));
    await join(other.accountId, second);
    const before = await rowCount(db, p.householdId);
    await expect(runner(requestId)).rejects.toMatchObject({ code: "SPACE_SHARED" });
    expect(await rowCount(db, p.householdId)).toBe(before);
    await db.owner.query(`DELETE FROM household.account_spaces WHERE account_id = $1 AND space_id = $2`, [
      other.accountId,
      second,
    ]);
    await expect(runWith(requestId, failingAt(second))).rejects.toThrow("the storage is unreachable");
    await expect(join(other.accountId, second)).rejects.toThrow("the space is being erased");
  });

  it("ACC-08@accounts FR 10: no space is created while the clearing is not finished", async () => {
    const p = await person("no-create");
    const requestId = requestIdOf(await clear(p.cookie));
    const owner = { accountId: p.accountId, displayName: "Олена Очищення", name: "Під час очищення" };
    expect((await householdSpaces(db).createSpace(owner)).kind).toBe("clearing");
    await runner(requestId);
    expect((await householdSpaces(db).createSpace(owner)).kind).toBe("created");
  });

  it("ACC-08@accounts FR 10: a creation at the same moment as the request is either cleared with the rest or refused", async () => {
    const p = await person("create-race");
    const [res, made] = await Promise.all([
      clear(p.cookie),
      householdSpaces(db).createSpace({
        accountId: p.accountId,
        displayName: "Олена Очищення",
        name: "Одночасна",
      }),
    ]);
    await runner(requestIdOf(res));
    expect(["created", "clearing"]).toContain(made.kind);
    expect(await spacesOf(p.accountId)).toEqual([]);
  });

  it("ACC-08@accounts FR 10: a run that stops after one space resumes; a repeated request is the same one", async () => {
    const p = await person("resume");
    const second = await ownSpace(p.accountId);
    const requestId = requestIdOf(await clear(p.cookie));
    const last = [p.householdId, second].sort()[1]!;
    await expect(runWith(requestId, failingAt(last))).rejects.toThrow("the storage is unreachable");
    expect(await spacesOf(p.accountId)).toEqual([last]);
    const repeat = await send(
      "POST",
      "/v1/space/clear-data",
      p.cookie,
      { confirmation: CLEAR_DATA_WORD, stepUpToken: await stepUp(p.cookie) },
      last,
    );
    expect(requestIdOf(repeat)).toBe(requestId);
    await runner(requestId);
    expect(await spacesOf(p.accountId)).toEqual([]);
    expect((await status(p.cookie)).state).toBe("completed");
  });

  it("ACC-08@accounts FR 10: the state is the account's whole run — an older dead request is not hidden by a newer done one, and the retry takes it", async () => {
    const p = await person("whole-run");
    const second = await ownSpace(p.accountId);
    // Two requests, one per space, as the release before this one recorded them.
    const [older, newer] = [randomUUID(), randomUUID()];
    for (const [requestId, householdId] of [
      [older, p.householdId],
      [newer, second],
    ] as const) {
      await log().append({
        kind: "requested",
        requestId,
        accountId: p.accountId,
        householdIds: [householdId],
        at: new Date(t).toISOString(),
        dueAt: new Date(t + 30 * 24 * 60 * MINUTE).toISOString(),
        scope: "space",
      });
      await db.owner.query(
        `INSERT INTO data_erasure.jobs (household_id, name, dedupe_key, payload, state, attempts, finished_at)
         VALUES ($1, 'data-erasure.clear-space', $2, $3, 'dead', 8, $4)`,
        [householdId, requestId, { requestId, timeZone: null }, new Date(t).toISOString()],
      );
    }
    await runner(newer);
    expect(await status(p.cookie)).toMatchObject({ state: "running", failed: true, requestId: older });
    expect((await send("POST", "/v1/space/clear-data/retry", p.cookie, {})).statusCode).toBe(200);
    expect((await status(p.cookie)).failed).toBe(false);
    await runner(older);
    expect((await status(p.cookie)).state).toBe("completed");
  });

  it("ACC-08@accounts FR 10: the check waits for a space being created at that moment and takes it with the rest", async () => {
    const p = await person("ac13-lock");
    const spaces = createSpaceErasure(
      db.databases.for("household"),
      createAuditLog(db.databases.for("audit")),
    );
    let answered = false;
    const gate = await db.databases.for("household").transaction(async (q) => {
      // What a creation holds until it commits (application/spaces.ts `lockAccount`).
      await q.query(`SELECT pg_advisory_xact_lock(hashtext('household:first-space'), hashtext($1))`, [
        p.accountId,
      ]);
      const waiting = spaces
        .gate({ accountId: p.accountId, ownedOnly: true, mode: "request" })
        .finally(() => (answered = true));
      await new Promise((done) => setTimeout(done, 400));
      expect(answered).toBe(false);
      return { waiting };
    });
    expect(await gate.waiting).toMatchObject({ kind: "ok", householdIds: [p.householdId] });
  });

  it("ACC-08@accounts FR 10: a request the log could not record leaves no space marked", async () => {
    const p = await person("unrecorded");
    const good = log();
    const clearData = createClearData({
      databases: db.databases,
      log: {
        records: () => good.records(),
        append: async () => {
          throw new Error("the log is unreachable");
        },
      },
      session: {
        account: async () => ({ accountId: p.accountId }),
        membership: async () => null,
        spendStepUp: async () => "used",
      },
    });
    await expect(clearData.start(p.accountId)).rejects.toThrow("the log is unreachable");
    expect(await clearData.clearing(p.householdId)).toBe(false);
    await ownSpace(p.accountId);
  });
});

/** A hold as the operator's script writes it. */
async function hold(kind: "space" | "account", id: string): Promise<void> {
  await db.owner.query(
    `INSERT INTO household.legal_holds (subject_kind, subject_id, reason_ref) VALUES ($1, $2, 'CASE-9001')`,
    [kind, id],
  );
  if (kind === "account")
    await db.owner.query(
      `INSERT INTO identity.account_holds (account_id, reason_ref) VALUES ($1, 'CASE-9001')`,
      [id],
    );
}
async function lift(id: string): Promise<void> {
  await db.owner.query(`UPDATE household.legal_holds SET lifted_at = now() WHERE subject_id = $1`, [id]);
  await db.owner.query(`UPDATE identity.account_holds SET lifted_at = now() WHERE account_id = $1`, [id]);
}
/** The operator's script, over the log records of these accounts only (the file's log holds every test's). */
const erasureScript = <T>(
  accountIds: readonly string[],
  work: (e: ReturnType<typeof createDataErasure>) => Promise<T>,
) =>
  withTestErasureDatabases(db, (erasureDatabases) =>
    work(
      createDataErasure({
        databases: db.databases,
        erasureDatabases,
        log: {
          append: (record) => log().append(record),
          records: async () => (await log().records()).filter((r) => accountIds.includes(r.accountId)),
        },
        objects: memoryObjectStorage(),
        now: () => t,
      }),
    ),
  );

describe("NFR-12@accounts FR 4, FR 6: a legal hold stops every final deletion until it is lifted", () => {
  for (const kind of ["space", "account"] as const)
    it(`NFR-12@accounts AC1: a hold on the ${kind} → «clear all data» answers 409 DELETION_UNAVAILABLE without the reason and erases nothing; after the lift it runs`, async () => {
      const p = await person(`hold-${kind}`);
      const second = await ownSpace(p.accountId);
      const subject = kind === "space" ? second : p.accountId;
      await hold(kind, subject);
      const before = await rowCount(db, p.householdId);
      const token = await stepUp(p.cookie);
      const res = await clear(p.cookie, { stepUpToken: token });
      expect(res.statusCode).toBe(409);
      expect(code(res)).toBe("DELETION_UNAVAILABLE");
      expect(res.body).toContain("contact support");
      expect(leakText(res.body)).not.toContain("CASE-9001");
      expect(leakText(res.body)).not.toContain(second);
      expect(await rowCount(db, p.householdId)).toBe(before);
      expect(await recordsOf(p.accountId)).toEqual([]);
      await lift(subject);
      const again = await clear(p.cookie, { stepUpToken: token });
      expect(again.statusCode).toBe(200);
      await runner(requestIdOf(again));
      expect(await spacesOf(p.accountId)).toEqual([]);
    });

  it("NFR-12@accounts FR 6: a hold placed after the request stops the queued run and the retry; after the lift the same request finishes", async () => {
    const p = await person("hold-late");
    const second = await ownSpace(p.accountId);
    const requestId = requestIdOf(await clear(p.cookie));
    await hold("space", second);
    const before = await rowCount(db, p.householdId);
    await expect(runner(requestId)).rejects.toMatchObject({ code: "LEGAL_HOLD" });
    expect(await rowCount(db, p.householdId)).toBe(before);
    const retry = await send("POST", "/v1/space/clear-data/retry", p.cookie, {});
    expect(code(retry)).toBe("DELETION_UNAVAILABLE");
    await lift(second);
    await runner(requestId);
    expect(await spacesOf(p.accountId)).toEqual([]);
  });

  it.each(["space", "account"] as const)(
    "NFR-12@accounts FR 6: a hold on the %s placed while a run is going stops it before the next step, and the key stays",
    async (kind) => {
      const p = await person("hold-midway");
      const requestId = requestIdOf(await clear(p.cookie));
      const good = objects;
      const placing: ObjectStorage = {
        put: (k, b) => good.put(k, b),
        get: (k) => good.get(k),
        delete: (k) => good.delete(k),
        list: async (prefix) => {
          await hold(kind, kind === "space" ? p.householdId : p.accountId);
          return good.list(prefix);
        },
      };
      await expect(runWith(requestId, placing)).rejects.toMatchObject({ code: "LEGAL_HOLD" });
      const { rows } = await db.owner.query(`SELECT 1 FROM household.space_keys WHERE household_id = $1`, [
        p.householdId,
      ]);
      expect(rows).toHaveLength(1);
    },
  );

  it("NFR-12@accounts FR 6: the database itself keeps a held space and account, also from an older release, and the module's role cannot touch a hold", async () => {
    const p = await person("hold-db");
    await hold("account", p.accountId);
    const household = db.databases.for("household");
    await expect(
      household.transaction((q) =>
        q.query(`DELETE FROM account_spaces WHERE account_id = $1`, [p.accountId]),
      ),
    ).rejects.toThrow("legal hold");
    const deleted = await db.databases
      .for("identity")
      .transaction((q) => q.query(`DELETE FROM accounts WHERE id = $1`, [p.accountId]));
    expect(deleted.rowCount).toBe(0);
    for (const [module, table] of [
      ["household", "legal_holds"],
      ["identity", "account_holds"],
    ] as const)
      await expect(
        db.databases.for(module).transaction((q) => q.query(`DELETE FROM ${table}`)),
      ).rejects.toThrow(/permission denied/);
  });

  it("NFR-12@accounts FR 6: the operator's account erasure refuses a held account and keeps it; a re-application skips it until the lift", async () => {
    const p = await person("hold-operator");
    const { requestId } = await erasureScript([p.accountId], (e) => e.request({ accountId: p.accountId }));
    await hold("account", p.accountId);
    await expect(erasureScript([p.accountId], (e) => e.run(requestId))).rejects.toMatchObject({
      code: "LEGAL_HOLD",
    });
    expect(await rowCount(db, p.householdId)).toBeGreaterThan(0);
    const account = () => db.owner.query(`SELECT 1 FROM identity.accounts WHERE id = $1`, [p.accountId]);
    expect((await account()).rows).toHaveLength(1);
    await lift(p.accountId);
    await erasureScript([p.accountId], (e) => e.run(requestId));
    expect((await account()).rows).toEqual([]);

    // A copy restored with a hold on an erased person: the re-application leaves it, without failing.
    const q = await person("hold-reapply");
    const cleared = requestIdOf(await clear(q.cookie));
    await runner(cleared);
    const reapply = () => erasureScript([q.accountId], (e) => e.reapply());
    expect(await reapply()).toBe(1);
    await hold("account", q.accountId);
    const states = async () =>
      (
        await db.owner.query<{ after: string }>(
          `SELECT c->>'after' AS after FROM audit.platform_entries, jsonb_array_elements(changes) c
            WHERE entity_id = $1 AND c->>'field' = 'state' ORDER BY occurred_at`,
          [cleared],
        )
      ).rows.map((r) => r.after);
    const applied = (await states()).filter((s) => s === "reapplied").length;
    expect(await reapply()).toBe(0);
    // The log only grows: a skipped request must never read as one applied again.
    expect((await states()).filter((s) => s === "reapplied")).toHaveLength(applied);
    expect((await states()).at(-1)).toBe("held");
    await lift(q.accountId);
    expect(await reapply()).toBe(1);
  });

  it("NFR-12@accounts FR 6: a hold that lands just before the account's row goes stops the run: no completion is recorded and the lifted request finishes", async () => {
    const p = await person("hold-account-race");
    await runner(requestIdOf(await clear(p.cookie)));
    const { requestId } = await erasureScript([p.accountId], (e) => e.request({ accountId: p.accountId }));
    // An account with no space left: nothing after the account step asks about the hold again.
    const audit = createAuditLog(db.databases.for("audit"));
    const erasing = createIdentityErasure({
      db: db.databases.for("identity"),
      audit: {
        recordPlatform: async (entry) => {
          const done = await audit.recordPlatform(entry);
          await hold("account", p.accountId);
          return done;
        },
      },
    });
    await expect(erasing.eraseAccount(p.accountId)).rejects.toThrow("legal hold");
    await lift(p.accountId);
    expect((await erasureScript([p.accountId], (e) => e.run(requestId))).state).toBe("completed");
    expect(
      (await db.owner.query(`SELECT 1 FROM identity.accounts WHERE id = $1`, [p.accountId])).rows,
    ).toEqual([]);
  });

  it("NFR-12@accounts FR 6: a held account is refused before anything is recorded as deleted", async () => {
    const p = await person("hold-account-record");
    await hold("account", p.accountId);
    let recorded = 0;
    const audit = createAuditLog(db.databases.for("audit"));
    const erasing = createIdentityErasure({
      db: db.databases.for("identity"),
      audit: {
        recordPlatform: (entry) => {
          recorded += 1;
          return audit.recordPlatform(entry);
        },
      },
    });
    await expect(erasing.eraseAccount(p.accountId)).rejects.toThrow("legal hold");
    expect(recorded).toBe(0);
  });

  it("NFR-12@accounts AC1: the daily deletion of unconfirmed accounts skips a held one and takes it after the lift", async () => {
    const email = `acc07-hold-daily.${++seq}@example.test`;
    await send("POST", "/v1/registrations", undefined, {
      name: "Олена Очищення",
      email,
      password: PASSWORD,
      captchaToken: SYNTHETIC_CAPTCHA_PASS,
      timeZone: "Europe/Kyiv",
    });
    await Promise.all(pending.splice(0));
    const found = () =>
      db.owner.query<{ id: string }>(`SELECT id FROM identity.accounts WHERE email_normalized = $1`, [email]);
    const id = (await found()).rows[0]!.id;
    await hold("account", id);
    const daily = createIdentityMaintenance({
      db: db.databases.for("identity"),
      audit: createAuditLog(db.databases.for("audit")),
      spaces: householdSpaces(db),
      now: () => t + 60 * 24 * 60 * MINUTE,
    });
    await daily.dailyCleanup();
    expect((await found()).rows).toHaveLength(1);
    await lift(id);
    await daily.dailyCleanup();
    expect((await found()).rows).toEqual([]);
  });

  it.each(["space", "account"] as const)(
    "NFR-12@accounts FR 6: the daily deletion of unfinished imports skips a space held through the %s",
    async (kind) => {
      const subjectOf = (x: { householdId: string; accountId: string }) =>
        kind === "space" ? x.householdId : x.accountId;
      const p = await person("hold-import");
      const batch = randomUUID();
      await db.databases.for("import-sessions").inHousehold(p.householdId, (q) =>
        q.query(
          `INSERT INTO batches (household_id, id, state, created_by, version, created_at, last_action_at)
         VALUES ($1, $2, 'uploaded', $3, 1, $4, $4)`,
          [p.householdId, batch, p.accountId, new Date(t).toISOString()],
        ),
      );
      const task = schedulerDailyTasks({
        databases: db.databases,
        audit: createAuditLog(db.databases.for("audit")),
        spaces: createHouseholdSpaces(
          db.databases.for("household"),
          createAuditLog(db.databases.for("audit")),
          unavailableKeyManagement({}),
        ),
        files: {
          store: async () => {
            throw new Error("unused");
          },
          receive: async () => {
            throw new Error("unused");
          },
          remove: async () => {},
          link: async () => {
            throw new Error("unused");
          },
          open: async () => {
            throw new Error("unused");
          },
        },
        now: () => t + 60 * 24 * 60 * MINUTE,
      }).find((d) => d.name === "import-sessions.cleanup")!;
      const batches = () =>
        db.owner.query(`SELECT 1 FROM import_sessions.batches WHERE household_id = $1 AND id = $2`, [
          p.householdId,
          batch,
        ]);
      await hold(kind, subjectOf(p));
      await task.run();
      expect((await batches()).rows).toHaveLength(1);
      await lift(subjectOf(p));
      await task.run();
      expect((await batches()).rows).toEqual([]);
    },
  );
});
