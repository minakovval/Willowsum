import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mountApi } from "../../api.ts";
import { buildServer } from "../../platform/process/server.ts";
import { fileKeyManagement } from "../../platform/adapters/kms/key-file.ts";
import { fixedLabelSource, localKeyManagement } from "../../platform/adapters/kms/index.ts";
import { fakeFlags, principalHeader, testAuthenticate } from "../../../test/http.ts";
import { leakText } from "../../../test/leak-text.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "../../../test/real-modules.ts";
import { createAuditLog } from "../audit/index.ts";
import { draftPurpose } from "./application/index.ts";
import {
  createFormDraftCleanup,
  createHouseholdServices,
  createSpaceErasure,
  createSpaceKeys,
  householdResealPart,
  type HouseholdSpaces,
  type SpaceKeys,
} from "./index.ts";

/**
 * ACC-04@accounts FR 3 (server part): the draft of an unsaved form, through the real API on a real PostgreSQL. The
 * session is the test's principal header (restoring after a real sign-in: test/acc04-form-drafts-session.it.test.ts);
 * the clock is the test's own (`t`). Synthetic data only.
 */
const WEB = "http://localhost:5173";
const DAY = 24 * 60 * 60 * 1000;
const RECORD = "01890a5d-ac96-774b-bcce-b302099a8057";
const SECRET = "Синтетичний платіж 4815162342";
const PAYLOAD = { note: SECRET, amount: "1250.40", currency: "UAH", tags: ["а", "б"] };

let db: RealModulesDatabase;
let spaces: HouseholdSpaces;
let keys: SpaceKeys;
let app: ReturnType<typeof buildServer>;
let t = Date.UTC(2026, 11, 22, 10, 0, 0);
const off = new Set<string>();
const kms = localKeyManagement();

interface Who {
  readonly accountId: string;
  readonly householdId: string;
}

async function newSpace(accountId: string = randomUUID()): Promise<Who> {
  const { householdId } = await spaces.ensureFirstSpace({ accountId, displayName: "Олена Чернеткова" });
  return { accountId, householdId };
}

function call(
  who: Who,
  method: "GET" | "PUT" | "DELETE",
  formKey: string | null,
  body?: unknown,
  principal: { role?: string; scoped?: boolean } = {},
) {
  return app.inject({
    method,
    url: formKey === null ? "/v1/form-drafts" : `/v1/form-drafts/${encodeURIComponent(formKey)}`,
    headers: {
      origin: WEB,
      ...principalHeader({ userId: who.accountId, householdId: who.householdId, ...principal }),
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
    },
    ...(body !== undefined ? { payload: JSON.stringify(body) } : {}),
  });
}

const save = (who: Who, formKey: string, payload: unknown = PAYLOAD) =>
  call(who, "PUT", formKey, { payload });

const listed = async (who: Who): Promise<string[]> =>
  (await call(who, "GET", null)).json<{ drafts: { formKey: string }[] }>().drafts.map((d) => d.formKey);

async function rows(householdId: string) {
  const res = await db.owner.query<{ account_id: string; form_key: string; sealed_payload: Buffer }>(
    `SELECT account_id, form_key, sealed_payload FROM household.space_form_drafts WHERE household_id = $1 ORDER BY form_key`,
    [householdId],
  );
  return res.rows;
}

beforeAll(async () => {
  db = await setupRealModules(4);
  spaces = householdSpaces(db);
  const audit = createAuditLog(db.databases.for("audit"));
  keys = createSpaceKeys(db.databases.for("household"), audit, kms);
  const base = fakeFlags();
  app = buildServer({
    readiness: async () => ({ ready: true }),
    api: (a) =>
      mountApi(a, {
        databases: db.databases,
        entitlements: "all-enabled",
        flags: { ...base, isEnabled: async (_householdId, flag) => !off.has(flag) },
        authenticate: testAuthenticate,
        household: createHouseholdServices({ audit, keys, now: () => t }),
        allowedOrigins: new Set([WEB]),
      }),
  });
  await app.ready();
});

afterAll(async () => {
  await app?.close();
  await db?.close();
});

describe("ACC-04@accounts FR 3: the draft of an unsaved form is kept on the server", () => {
  it("ACC-04@accounts FR 3: saved, listed and read back; saving again replaces it; deleted after the form is saved", async () => {
    const who = await newSpace();
    const key = `account.edit:${RECORD}`;
    const first = await save(who, key);
    expect(first.statusCode).toBe(200);
    expect(first.json()).toEqual({
      formKey: key,
      savedAt: new Date(t).toISOString(),
      expiresAt: new Date(t + 7 * DAY).toISOString(),
    });
    t += 60_000;
    expect((await save(who, key, { note: "друга вкладка" })).statusCode).toBe(200);
    expect(await rows(who.householdId)).toHaveLength(1);

    const read = await call(who, "GET", key);
    expect(read.statusCode).toBe(200);
    expect(read.json()).toEqual({
      formKey: key,
      savedAt: new Date(t).toISOString(),
      expiresAt: new Date(t + 7 * DAY).toISOString(),
      payload: { note: "друга вкладка" },
    });
    expect((await save(who, "transaction.new")).statusCode).toBe(200);
    expect((await call(who, "GET", "transaction.new")).json().payload).toEqual(PAYLOAD);
    const list = await call(who, "GET", null);
    expect((await listed(who)).sort()).toEqual([key, "transaction.new"]);
    expect(leakText(list.body)).not.toContain("payload");

    expect((await call(who, "DELETE", key)).json()).toEqual({ deleted: true });
    expect((await call(who, "GET", key)).statusCode).toBe(404);
    expect((await call(who, "DELETE", key)).statusCode).toBe(404);
    expect(await listed(who)).toEqual(["transaction.new"]);
  });

  it("ACC-04@accounts FR 3: the stored value is sealed with the space's key and is not in the audit log", async () => {
    const who = await newSpace();
    expect((await save(who, "transaction.new")).statusCode).toBe(200);
    const [row] = await rows(who.householdId);
    for (const value of [SECRET, "1250.40", "currency"])
      expect(row!.sealed_payload.includes(Buffer.from(value, "utf8")), value).toBe(false);
    const log = await db.owner.query<{ n: string }>(
      `SELECT count(*)::text AS n FROM audit.entries e WHERE e.household_id = $1 AND (e::text LIKE '%4815162342%' OR e::text LIKE '%transaction.new%')`,
      [who.householdId],
    );
    expect(log.rows[0]!.n).toBe("0");
  });

  it("ACC-04@accounts FR 3: saving, replacing and deleting a draft write no audit entry (the owner's exception from П-10)", async () => {
    const who = await newSpace();
    const entries = async () =>
      (
        await db.owner.query<{ n: string }>(
          `SELECT count(*)::text AS n FROM audit.entries WHERE household_id = $1`,
          [who.householdId],
        )
      ).rows[0]!.n;
    // The first save creates the space's data key, which is audited on its own.
    expect((await save(who, "account.new")).statusCode).toBe(200);
    const before = await entries();
    expect((await save(who, "transaction.new")).statusCode).toBe(200);
    expect((await save(who, "transaction.new", { note: SECRET })).statusCode).toBe(200);
    expect((await call(who, "DELETE", "transaction.new")).statusCode).toBe(200);
    expect(await entries()).toBe(before);
  });

  it("ACC-04@accounts FR 3: only its author sees it, only in that space: another member, space and account get 404", async () => {
    const author = await newSpace();
    const otherSpaceSamePerson: Who = {
      accountId: author.accountId,
      householdId: (await newSpace()).householdId,
    };
    const otherMember: Who = { accountId: randomUUID(), householdId: author.householdId };
    const otherAccount = await newSpace();
    expect((await save(author, "transaction.new")).statusCode).toBe(200);

    for (const who of [otherSpaceSamePerson, otherMember, otherAccount]) {
      const read = await call(who, "GET", "transaction.new");
      expect(read.statusCode).toBe(404);
      expect(leakText(read.body)).not.toContain("4815162342");
      expect((await call(who, "DELETE", "transaction.new")).statusCode).toBe(404);
      expect(await listed(who)).toEqual([]);
    }
    // Another member saving the same form keeps a draft of their own.
    expect((await save(otherMember, "transaction.new", { note: "чужа" })).statusCode).toBe(200);
    expect((await call(author, "GET", "transaction.new")).json().payload).toEqual(PAYLOAD);
    expect(await rows(author.householdId)).toHaveLength(2);
  });

  it("ACC-04@accounts FR 3: a draft moved in the database to another author or form does not open", async () => {
    const who = await newSpace();
    expect((await save(who, "transaction.new")).statusCode).toBe(200);
    await db.owner.query(
      `UPDATE household.space_form_drafts SET form_key = 'account.new' WHERE household_id = $1`,
      [who.householdId],
    );
    const read = await call(who, "GET", "account.new");
    expect(read.statusCode).toBe(500);
    expect(leakText(read.body)).not.toContain("4815162342");
    // Nothing else in this database may hold a value no key opens (the key replacement below walks every space).
    await db.owner.query(`DELETE FROM household.space_form_drafts WHERE household_id = $1`, [
      who.householdId,
    ]);
  });

  it("ACC-04@accounts FR 3: a draft moved in the database to another member does not open for them", async () => {
    const author = await newSpace();
    const other: Who = { accountId: randomUUID(), householdId: author.householdId };
    expect((await save(author, "transaction.new")).statusCode).toBe(200);
    await db.owner.query(`UPDATE household.space_form_drafts SET account_id = $2 WHERE household_id = $1`, [
      author.householdId,
      other.accountId,
    ]);
    const read = await call(other, "GET", "transaction.new");
    expect(read.statusCode).toBe(500);
    expect(leakText(read.body)).not.toContain("4815162342");
    await db.owner.query(`DELETE FROM household.space_form_drafts WHERE household_id = $1`, [
      author.householdId,
    ]);
  });

  it("ACC-04@accounts FR 3: the limit is each member's own: saving neither counts nor removes another member's drafts", async () => {
    const full = await newSpace();
    const other: Who = { accountId: randomUUID(), householdId: full.householdId };
    for (let i = 0; i < 20; i++)
      expect(
        (await save(full, `goal.edit:${RECORD.slice(0, -2)}${String(i).padStart(2, "0")}`)).statusCode,
      ).toBe(200);
    expect((await save(other, "transaction.new")).statusCode).toBe(200);
    expect(await listed(full)).toHaveLength(20);
    t += 7 * DAY;
    expect((await save(other, "transaction.new")).statusCode).toBe(200);
    const kept = (await rows(full.householdId)).filter((r) => r.account_id === full.accountId);
    expect(kept).toHaveLength(20);
  });

  it.each([
    [{ role: "viewer" }],
    [{ role: "advisor" }],
    [{ role: "editor", scoped: true }],
    [{ role: "viewer", scoped: true }],
  ])("ACC-04@accounts FR 3: a read-only member %j keeps and reads no draft (403)", async (principal) => {
    const who = await newSpace();
    expect((await save(who, "transaction.new")).statusCode).toBe(200);
    for (const res of [
      await call(who, "PUT", "account.new", { payload: PAYLOAD }, principal),
      await call(who, "GET", "transaction.new", undefined, principal),
      await call(who, "GET", null, undefined, principal),
      await call(who, "DELETE", "transaction.new", undefined, principal),
    ])
      expect(res.statusCode).toBe(403);
    expect((await rows(who.householdId)).map((r) => r.form_key)).toEqual(["transaction.new"]);
  });

  it("ACC-04@accounts FR 3: an editor and an admin keep drafts of their own", async () => {
    const who = await newSpace();
    for (const role of ["admin", "editor"])
      expect((await call(who, "PUT", "goal.new", { payload: {} }, { role })).statusCode, role).toBe(200);
  });

  it("ACC-04@accounts FR 3: a form off the list, a payload too deep or not an object: 400, nothing kept, no value echoed", async () => {
    const who = await newSpace();
    const bad: [string, unknown][] = [
      ["password.change", { payload: PAYLOAD }],
      ["sign-in", { payload: PAYLOAD }],
      ["account.edit:моя картка", { payload: PAYLOAD }],
      ["account.edit", { payload: PAYLOAD }],
      ["transaction.new", { payload: [SECRET] }],
      ["transaction.new", { payload: SECRET }],
      ["transaction.new", { payload: { note: SECRET, deep: JSON.parse("[".repeat(40) + "]".repeat(40)) } }],
      ["transaction.new", { payload: PAYLOAD, extra: SECRET }],
      ["transaction.new", {}],
    ];
    for (const [key, body] of bad) {
      const res = await call(who, "PUT", key, body);
      expect(res.statusCode, `${key} ${JSON.stringify(body).slice(0, 60)}`).toBe(400);
      expect(res.json()).toMatchObject({ code: "VALIDATION_FAILED" });
      expect(leakText(res.body)).not.toContain("4815162342");
    }
    expect((await call(who, "GET", "password.change")).statusCode).toBe(400);
    expect((await call(who, "DELETE", "password.change")).statusCode).toBe(400);
    expect((await save(who, "transaction.new", { a: "x".repeat(210_000) })).statusCode).toBe(413);
    expect(await rows(who.householdId)).toEqual([]);
  });

  it("ACC-04@accounts FR 3: a draft of 100 KiB is kept, a byte more is 422 LIMIT_REACHED and nothing changes (NFR-15@poc FR 17)", async () => {
    const who = await newSpace();
    const fits = "x".repeat(100 * 1024 - JSON.stringify({ a: "" }).length);
    expect((await save(who, "transaction.new", { a: fits })).statusCode).toBe(200);
    for (const a of [`${fits}x`, `${fits.slice(1)}ї`]) {
      const over = await save(who, "transaction.new", { a });
      expect(over.statusCode).toBe(422);
      expect(over.json()).toMatchObject({ code: "LIMIT_REACHED", limit: 102_400 });
    }
    expect((await call(who, "GET", "transaction.new")).json().payload).toEqual({ a: fits });
  });

  it("ACC-04@accounts FR 3: 20 drafts of one person in a space; the 21st is 422 LIMIT_REACHED and removes none, also under concurrent saves (NFR-15@poc FR 17)", async () => {
    const who = await newSpace();
    const keyOf = (i: number) => `transaction.edit:${RECORD.slice(0, -2)}${String(i).padStart(2, "0")}`;
    for (let i = 0; i < 18; i++) expect((await save(who, keyOf(i))).statusCode).toBe(200);
    const results = await Promise.all([18, 19, 20, 21, 22].map((i) => save(who, keyOf(i))));
    expect(results.map((r) => r.statusCode).sort()).toEqual([200, 200, 422, 422, 422]);
    expect(results.find((r) => r.statusCode === 422)!.json()).toMatchObject({
      code: "LIMIT_REACHED",
      limit: 20,
    });
    expect(await rows(who.householdId)).toHaveLength(20);
    expect((await call(who, "GET", keyOf(0))).statusCode).toBe(200);
    // Replacing a kept one is not a new draft; an expired one does not count.
    expect((await save(who, keyOf(0))).statusCode).toBe(200);
    t += 7 * DAY;
    expect((await save(who, keyOf(30))).statusCode).toBe(200);
    expect(await rows(who.householdId)).toHaveLength(1);
  });

  it("ACC-04@accounts FR 3: a full card number in an account form is refused and not stored, as in the form itself (FIN-12@accounts FR 4)", async () => {
    const who = await newSpace();
    const edit = `account.edit:${RECORD}`;
    const card = "4111 1111 1111 1111";
    for (const [key, payload] of [
      ["account.new", { number: card }],
      ["account.new", { number: Number(card.replaceAll(" ", "")) }],
      [edit, { details: [{ number: card.replaceAll(" ", "-") }] }],
    ] as const) {
      const res = await save(who, key, payload);
      expect(res.statusCode, key).toBe(400);
      expect(res.json()).toMatchObject({
        errors: [{ in: "body", path: "payload", issue: "card_number_not_allowed" }],
      });
      expect(leakText(res.body)).not.toContain("1111");
    }
    expect(await rows(who.householdId)).toEqual([]);
    // The last 4 digits and an account number that is not a card's are what the form takes.
    for (const number of ["1111", "4111 1111 1111 1112", "UA213223130000026007233566001"])
      expect((await save(who, edit, { number })).statusCode, number).toBe(200);
  });

  it("ACC-04@accounts FR 3: after 7 days a draft is not returned, and the daily task removes it", async () => {
    const who = await newSpace();
    const other = await newSpace();
    expect((await save(who, "transaction.new")).statusCode).toBe(200);
    t += 7 * DAY - 1;
    expect((await call(who, "GET", "transaction.new")).statusCode).toBe(200);
    expect((await save(who, "account.new")).statusCode).toBe(200);
    expect((await save(other, "account.new")).statusCode).toBe(200);
    t += 1;
    expect((await call(who, "GET", "transaction.new")).statusCode).toBe(404);
    expect((await call(who, "DELETE", "transaction.new")).statusCode).toBe(404);
    expect(await listed(who)).toEqual(["account.new"]);

    const cleanup = createFormDraftCleanup(db.databases.for("household"), () => t);
    expect(await cleanup(who.householdId)).toBe(1);
    expect((await rows(who.householdId)).map((r) => r.form_key)).toEqual(["account.new"]);
    expect(await rows(other.householdId)).toHaveLength(1);
  });

  it("ACC-04@accounts FR 3: erasing the space (clear all data, account deletion) removes its drafts", async () => {
    const who = await newSpace();
    const kept = await newSpace();
    await save(who, "transaction.new");
    await save(kept, "transaction.new");
    const audit = createAuditLog(db.databases.for("audit"));
    await createSpaceErasure(db.databases.for("household"), audit).eraseSpace(who.householdId);
    expect(await rows(who.householdId)).toEqual([]);
    expect(await rows(kept.householdId)).toHaveLength(1);
  });

  it("ACC-04@accounts FR 3: replacing the space's data key seals its drafts again (NFR-01)", async () => {
    const who = await newSpace();
    expect((await save(who, "transaction.new")).statusCode).toBe(200);
    const before = (await rows(who.householdId))[0]!.sealed_payload;
    const dir = mkdtempSync(path.join(os.tmpdir(), "ws-drafts-"));
    try {
      const installation = fileKeyManagement({ file: path.join(dir, "key.json") });
      const audit = createAuditLog(db.databases.for("audit"));
      const rotated = createSpaceKeys(db.databases.for("household"), audit, installation);
      const source = fixedLabelSource();
      await rotated.rewrapFrom({ owns: (v) => v.startsWith("local-"), kms: source }, { dryRun: false });
      const result = await rotated.rotateDataKeys({
        source: { owns: (v) => v.startsWith("local-"), kms: source },
        parts: [householdResealPart(db.databases.for("household"))],
        dryRun: false,
        batchSize: 1,
      });
      expect(result.failed).toBe(0);
      const after = (await rows(who.householdId))[0]!;
      expect(after.sealed_payload.equals(before)).toBe(false);
      const opened = await rotated.openBytes(
        who.householdId,
        draftPurpose(who.accountId, "transaction.new"),
        after.sealed_payload,
      );
      expect(JSON.parse(opened.toString("utf8"))).toEqual(PAYLOAD);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("ACC-04@accounts FR 3: with its flag off the routes do not exist (404)", async () => {
    const who = await newSpace();
    off.add("household.form-drafts");
    try {
      expect((await save(who, "transaction.new")).statusCode).toBe(404);
      expect((await call(who, "GET", null)).statusCode).toBe(404);
    } finally {
      off.delete("household.form-drafts");
    }
    expect(await rows(who.householdId)).toEqual([]);
  });
});
