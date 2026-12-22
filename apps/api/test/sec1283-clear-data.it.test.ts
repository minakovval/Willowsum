import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { localErasureLog } from "../src/platform/adapters/erasure-log/index.ts";
import { memoryObjectStorage, type ObjectStorage } from "../src/platform/adapters/object-storage/index.ts";
import { createLedger } from "../src/modules/ledger/index.ts";
import { createClearData, createDataErasure } from "../src/modules/data-erasure/index.ts";
import { personWithSpace, spaceRows, withTestErasureDatabases } from "./erasure-helpers.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";

/**
 * Security review of PR #1283 (NFR-12 / ACC-07@accounts «Очистити всі дані»): the run itself, on a real PostgreSQL.
 * 1. The session stays alive during the run and the space's membership goes only at the key step, so a write the
 *    person makes mid-run lands in a module already erased; nothing may be left of the old space (FR 2, AC4, AC7).
 * 2. Another member who joined the space while the request waited in the queue keeps their space (FR 4, AC11).
 */
let db: RealModulesDatabase;
let logDir: string;
const log = () => localErasureLog({ dir: logDir });

beforeAll(async () => {
  logDir = mkdtempSync(path.join(tmpdir(), "ws-sec1283-"));
  db = await setupRealModules(4);
});
afterAll(async () => {
  await db?.close();
  rmSync(logDir, { recursive: true, force: true });
});

/** The API side with the route's checks already passed (Owner, word, step-up): records the request and queues it. */
function request(accountId: string, householdId: string) {
  return createClearData({
    databases: db.databases,
    log: log(),
    session: {
      account: async () => ({ accountId }),
      membership: async () => ({ householdId, role: "owner" }),
      spendStepUp: async () => "used",
    },
  }).start(accountId);
}

function run(requestId: string, objects: ObjectStorage = memoryObjectStorage()) {
  return withTestErasureDatabases(db, (erasureDatabases) =>
    createDataErasure({
      databases: db.databases,
      erasureDatabases,
      log: log(),
      objects,
    }).runClearData(requestId),
  );
}

const left = async (householdId: string) =>
  Object.entries(await spaceRows(db, householdId)).filter(
    ([k, v]) => !k.startsWith("data_erasure") && !v.startsWith("0:"),
  );

describe("sec #1283: a write made while the clearing runs leaves nothing of the old space", () => {
  it("a ledger account opened after the ledger step (the session is still a member) is erased by the run", async () => {
    const p = await personWithSpace(db, "sec1283-late");
    const { requestId } = await request(p.accountId, p.householdId);
    const objects = memoryObjectStorage();
    let wrote = false;
    // The file step runs after the ledger step and before the key step: the person's membership still holds, so the
    // API still accepts a write into the old space (here the ledger's own call, as an account creation makes it).
    const lateWriter: ObjectStorage = {
      put: (k, b) => objects.put(k, b),
      get: (k) => objects.get(k),
      delete: (k) => objects.delete(k),
      list: async (prefix) => {
        if (!wrote) {
          wrote = true;
          await createLedger(db.databases.for("ledger")).openAccount(
            p.householdId,
            { module: "accounts", id: randomUUID() },
            { type: "asset", currency: "EUR" },
          );
        }
        return objects.list(prefix);
      },
    };
    await run(requestId, lateWriter);
    expect(wrote).toBe(true);
    expect(await left(p.householdId)).toEqual([]);
  });
});

describe("sec #1283: a member who joined while the request waited keeps the space (SPACE_SHARED at run time)", () => {
  it("the run refuses and erases nothing when the space has another member by then", async () => {
    const owner = await personWithSpace(db, "sec1283-owner");
    const other = await personWithSpace(db, "sec1283-other");
    const { requestId } = await request(owner.accountId, owner.householdId);
    // The job waits (no worker login yet, or a dead job); meanwhile a second member joins the space.
    await db.owner.query(
      `INSERT INTO household.account_spaces (account_id, space_id, role) VALUES ($1, $2, 'editor')`,
      [other.accountId, owner.householdId],
    );
    const before = await spaceRows(db, owner.householdId);
    await expect(run(requestId)).rejects.toThrow(/SPACE_SHARED/);
    expect(await spaceRows(db, owner.householdId)).toEqual(before);
  });
});

describe("sec #1283: the owner's `run` of a «clear all data» request never reaches the fresh space", () => {
  it("running the completed request again through the erasure script leaves the new space and the account", async () => {
    const p = await personWithSpace(db, "sec1283-rerun");
    const { requestId } = await request(p.accountId, p.householdId);
    await run(requestId);
    await householdSpaces(db).ensureFirstSpace({
      accountId: p.accountId,
      displayName: "Синтетична особа",
      timeZone: null,
    });
    const { rows } = await db.owner.query<{ space_id: string }>(
      `SELECT space_id FROM household.account_spaces WHERE account_id = $1`,
      [p.accountId],
    );
    const fresh = rows[0]!.space_id;
    const before = await spaceRows(db, fresh);
    await withTestErasureDatabases(db, (erasureDatabases) =>
      createDataErasure({
        databases: db.databases,
        erasureDatabases,
        log: log(),
        objects: memoryObjectStorage(),
      }).run(requestId),
    );
    expect(await spaceRows(db, fresh)).toEqual(before);
    const { rows: account } = await db.owner.query(`SELECT 1 FROM identity.accounts WHERE id = $1`, [
      p.accountId,
    ]);
    expect(account).toHaveLength(1);
  });
});
