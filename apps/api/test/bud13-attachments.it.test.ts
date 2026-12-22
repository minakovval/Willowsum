import { randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { localErasureLog } from "../src/platform/adapters/erasure-log/index.ts";
import { Money } from "@willowsum/domain-kernel";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { mountApi } from "../src/api.ts";
import { buildServer } from "../src/platform/process/server.ts";
import { localKeyManagement } from "../src/platform/adapters/kms/index.ts";
import {
  memoryObjectStorage,
  type MemoryObjectStorage,
} from "../src/platform/adapters/object-storage/index.ts";
import { createListTotals } from "../src/platform/lists/list-total.ts";
import { createWorker } from "../src/platform/queue/index.ts";
import { testTelemetryForFile } from "../src/platform/telemetry/testing.ts";
import { workerQueues } from "../src/wiring.ts";
import { fakeFlags, principalHeader, testAuthenticate } from "./http.ts";
import { personWithSpace, withTestErasureDatabases } from "./erasure-helpers.ts";
import { createClearData, createDataErasure } from "../src/modules/data-erasure/index.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";
import { createAuditLog, type AuditLog } from "../src/modules/audit/index.ts";
import { createSpaceKeys, type HouseholdSpaces } from "../src/modules/household/index.ts";
import { createLedger, type Ledger } from "../src/modules/ledger/index.ts";
import { createLiabilities } from "../src/modules/liabilities/index.ts";
import { createFxRates, createFxReporting, officialDatedRates } from "../src/modules/fx-rates/index.ts";
import {
  createAccountDirectory,
  createAccountsServices,
  type AccountDirectory,
} from "../src/modules/accounts/index.ts";
import { createCategoriesServices, createCategoryDirectory } from "../src/modules/categories/index.ts";
import {
  createFileStorage,
  eicarTestString,
  linkKey,
  missingVirusScanner,
  testVirusScanner,
  type FileStorage,
} from "../src/modules/file-storage/index.ts";
import { pdf } from "../src/modules/file-storage/synthetic-files.ts";
import { createImportedTransactions, createTransactionsServices } from "../src/modules/transactions/index.ts";
import {
  createDuplicateCheck,
  createDuplicateMatchingServices,
} from "../src/modules/duplicate-matching/index.ts";
import { createDuplicateCandidates } from "../src/modules/transactions/index.ts";

/**
 * BUD-13@import FR 4 and EC6, IMP-19@import FR 6: the attachments of a transaction through the real API on a real
 * PostgreSQL. Every file, name and amount is synthetic; the session is the test's principal header.
 */
const WEB = "http://localhost:5173";
const TODAY = "2026-10-17";
const NOW = Date.parse(`${TODAY}T10:00:00Z`);
let now = NOW;
let checkerDown = false;
let uploads = 0;

let db: RealModulesDatabase;
let spaces: HouseholdSpaces;
let audit: AuditLog;
let ledger: Ledger;
let directory: AccountDirectory;
let objects: MemoryObjectStorage;
let files: FileStorage;
let app: ReturnType<typeof buildServer>;
testTelemetryForFile();

interface Space {
  readonly accountId: string;
  readonly householdId: string;
  readonly role?: string;
  readonly scoped?: boolean;
}

async function newSpace(): Promise<Space> {
  const accountId = randomUUID();
  const { householdId } = await spaces.ensureFirstSpace({ accountId, displayName: "Олена Синтетична" });
  return { accountId, householdId };
}

const who = (space: Space) =>
  principalHeader({
    userId: space.accountId,
    householdId: space.householdId,
    ...(space.role ? { role: space.role, scoped: space.scoped ?? false } : {}),
  });

function call(
  space: Space,
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
  url: string,
  body?: unknown,
) {
  return app.inject({
    method,
    url,
    headers: {
      origin: WEB,
      ...who(space),
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
    },
    ...(body !== undefined ? { payload: JSON.stringify(body) } : {}),
  });
}

async function runWorker(householdId: string): Promise<void> {
  const worker = createWorker({ ...workerQueues(db.databases), households: async () => [householdId] });
  try {
    for (let i = 0; i < 20; i++) {
      const handled = await worker.tick();
      await worker.idle();
      if (handled === 0) break;
    }
  } finally {
    await worker.stop();
  }
}

async function createAccount(space: Space, amount: string): Promise<string> {
  const res = await call(space, "POST", "/v1/accounts", {
    kind: "current",
    name: `Синтетичний EUR ${randomUUID().slice(0, 6)}`,
    balance: { amount, currency: "EUR" },
    balanceDate: "2026-01-01",
  });
  expect(res.statusCode, res.body).toBe(201);
  await runWorker(space.householdId);
  return res.json().id as string;
}

async function manual(space: Space, accountId: string, amount: string, date: string): Promise<string> {
  const res = await call(space, "POST", "/v1/transactions", {
    accountId,
    amount: { amount, currency: "EUR" },
    date,
    counterparty: "Синтетична кав'ярня",
  });
  expect(res.statusCode, res.body).toBe(201);
  return res.json().id as string;
}

/** One statement row written by the import's apply step (module transactions' `createImportedTransactions`). */
async function imported(
  space: Space,
  accountId: string,
  amount: string,
  date: string,
  texts: { readonly counterparty: string; readonly description: string } = {
    counterparty: "SYNTH CAFE",
    description: "SYNTH CAFE *0001",
  },
): Promise<string> {
  const fileId = randomUUID();
  await createImportedTransactions(db.databases.for("transactions"), {
    accounts: directory,
    ledger,
    audit,
    newId: randomUUID,
    now: () => NOW,
  }).write(
    space.householdId,
    {
      batchId: randomUUID(),
      attemptId: randomUUID(),
      actorId: space.accountId,
      accountIds: [accountId],
      fileIds: [fileId],
    },
    async (context) => {
      await context.create([
        {
          fileId,
          row: 1,
          accountId,
          amount: Money.of(amount, "EUR"),
          date,
          description: texts.description,
          counterparty: texts.counterparty,
          balanceAfter: null,
        },
      ]);
      return { imported: 1 };
    },
  );
  await runWorker(space.householdId);
  const { rows } = await db.owner.query<{ id: string }>(
    `SELECT id FROM transactions.transactions WHERE household_id = $1 AND import_file_id = $2`,
    [space.householdId, fileId],
  );
  expect(rows).toHaveLength(1);
  return rows[0]!.id;
}

const list = (space: Space, id: string) => call(space, "GET", `/v1/transactions/${id}/attachments`);
const ids = async (space: Space, id: string) => {
  const res = await list(space, id);
  expect(res.statusCode, res.body).toBe(200);
  return (res.json().items as { id: string }[]).map((i) => i.id);
};

/** A `multipart/form-data` upload of one file. */
function upload(space: Space, id: string, bytes: Buffer, name = "receipt.jpg") {
  const boundary = `ws-${randomUUID()}`;
  const payload = Buffer.concat([
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="files"; filename="${name}"\r\nContent-Type: application/octet-stream\r\n\r\n`,
    ),
    bytes,
    Buffer.from(`\r\n--${boundary}--\r\n`),
  ]);
  return app.inject({
    // Each request from its own address: the upload rate limit (30 a minute) is not what these tests are about.
    remoteAddress: `10.${(++uploads >> 8) & 255}.${uploads & 255}.1`,
    method: "POST",
    url: `/v1/transactions/${id}/attachments`,
    headers: { origin: WEB, ...who(space), "content-type": `multipart/form-data; boundary=${boundary}` },
    payload,
  });
}

/** Synthetic bytes that start as a JPEG; `tail` makes each file its own. */
const jpg = (tail: string = randomUUID()) =>
  Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from(`synthetic ${tail}`)]);

async function attachNew(space: Space, id: string, bytes: Buffer = jpg()): Promise<string> {
  const res = await upload(space, id, bytes);
  expect(res.statusCode, res.body).toBe(201);
  return res.json().attachment.id as string;
}

async function setup(): Promise<{ space: Space; account: string; tx: string }> {
  const space = await newSpace();
  const account = await createAccount(space, "100.00");
  const tx = await manual(space, account, "-30.00", "2026-10-10");
  return { space, account, tx };
}

async function n(sql: string, ...values: unknown[]): Promise<number> {
  const { rows } = await db.owner.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${sql}`, values);
  return rows[0]!.n;
}
const storedOf = (s: Space) => n("file_storage.files WHERE household_id = $1", s.householdId);
const objectsOf = (s: Space) => [...objects.objects.keys()].filter((k) => k.includes(s.householdId)).length;
const linksOf = (s: Space) =>
  n("transactions.transaction_attachments WHERE household_id = $1", s.householdId);

beforeAll(async () => {
  db = await setupRealModules(8);
  spaces = householdSpaces(db);
  audit = createAuditLog(db.databases.for("audit"));
  ledger = createLedger(db.databases.for("ledger"));
  directory = createAccountDirectory(db.databases.for("accounts"));
  objects = memoryObjectStorage();
  files = createFileStorage({
    db: db.databases.for("file-storage"),
    audit,
    keys: createSpaceKeys(db.databases.for("household"), audit, localKeyManagement()),
    objects,
    linkKey: linkKey(randomBytes(32)),
    scanner: { scan: (b) => (checkerDown ? missingVirusScanner() : testVirusScanner()).scan(b) },
    now: () => new Date(now),
  });
  const fx = createFxRates({ db: db.databases.for("fx-rates"), now: () => NOW });
  const categories = createCategoryDirectory({
    db: db.databases.for("categories"),
    audit,
    newId: randomUUID,
  });
  app = buildServer({
    readiness: async () => ({ ready: true }),
    api: (a) =>
      mountApi(a, {
        databases: db.databases,
        entitlements: "all-enabled",
        flags: fakeFlags(),
        authenticate: testAuthenticate,
        accounts: createAccountsServices({
          walletUsage: [],
          pendingPostings: [],
          ledger,
          liabilities: createLiabilities(db.databases.for("liabilities"), audit),
          keys: createSpaceKeys(db.databases.for("household"), audit, localKeyManagement()),
          fx: createFxReporting({ db: db.databases.for("fx-rates"), now: () => NOW }),
          audit,
          clock: { now: () => NOW },
          newId: randomUUID,
        }),
        transactions: createTransactionsServices({
          accounts: directory,
          ledger,
          totals: createListTotals({ rates: officialDatedRates(fx), now: () => NOW }),
          audit,
          clock: { now: () => NOW },
          newId: randomUUID,
          categories,
          flags: fakeFlags(),
          rates: (requests) => fx.rates(requests),
          duplicates: createDuplicateCheck(),
          files,
        }),
        duplicateMatching: createDuplicateMatchingServices({
          candidates: createDuplicateCandidates(db.databases.for("transactions")),
        }),
        categories: createCategoriesServices({
          audit,
          clock: { now: () => NOW },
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

afterEach(() => {
  now = NOW;
  checkerDown = false;
});

describe("BUD-13@import FR 4: attachments of a transaction", () => {
  it("BUD-13@import FR 4: a receipt is stored, listed and read through a signed link; audit names no file", async () => {
    const { space, tx } = await setup();
    const bytes = jpg();
    const res = await upload(space, tx, bytes, "synthetic-receipt-name.jpg");
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json()).toMatchObject({
      duplicate: false,
      attachment: {
        fileName: "synthetic-receipt-name.jpg",
        contentType: "image/jpeg",
        sizeBytes: bytes.length,
      },
    });
    const fileId = res.json().attachment.id as string;
    expect(await ids(space, tx)).toEqual([fileId]);
    const link = await call(space, "POST", `/v1/transactions/${tx}/attachments/${fileId}/link`);
    expect(link.statusCode, link.body).toBe(200);
    expect(Date.parse(link.json().expiresAt) - now).toBeLessThanOrEqual(15 * 60_000);
    const url = `/v1/transactions/${tx}/attachments/${fileId}/content?token=${link.json().token}`;
    const got = await call(space, "GET", url);
    expect(got.statusCode, got.body).toBe(200);
    expect(got.rawPayload.equals(bytes)).toBe(true);
    expect(got.headers["content-disposition"]).toContain("attachment");
    expect(got.headers["x-content-type-options"]).toBe("nosniff");

    now += 16 * 60_000;
    expect((await call(space, "GET", url)).statusCode).toBe(404);

    const { rows } = await db.owner.query(
      "SELECT row_to_json(e)::text AS t FROM audit.entries e WHERE e.household_id = $1",
      [space.householdId],
    );
    const text = rows.map((r: { t: string }) => r.t).join("\n");
    expect(text).toContain(fileId);
    expect(text).not.toContain("synthetic-receipt-name");
  });

  it("BUD-13@import FR 4: a link of one file opens no other", async () => {
    const { space, tx } = await setup();
    const [a, b] = [await attachNew(space, tx), await attachNew(space, tx)];
    const link = await call(space, "POST", `/v1/transactions/${tx}/attachments/${a}/link`);
    const res = await call(
      space,
      "GET",
      `/v1/transactions/${tx}/attachments/${b}/content?token=${link.json().token}`,
    );
    expect(res.statusCode, res.body).toBe(404);
  });

  it("BUD-13@import FR 4: an attachment whose file the storage no longer has is «not found»; the others are listed", async () => {
    const { space, tx } = await setup();
    const [a, b] = [await attachNew(space, tx), await attachNew(space, tx)];
    await files.remove(space.householdId, a, space.accountId);
    expect(await ids(space, tx)).toEqual([b]);
    const link = await call(space, "POST", `/v1/transactions/${tx}/attachments/${a}/link`);
    expect(link.statusCode, link.body).toBe(404);
  });

  it("BUD-13@import FR 4: PNG, HEIC and PDF are taken; another type and a file over 20 МБ are refused with the reason and not stored", async () => {
    const { space, tx } = await setup();
    const png = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      Buffer.from("png"),
    ]);
    const heic = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from("ftypheic"), Buffer.alloc(16)]);
    for (const bytes of [png, heic, pdf()]) await attachNew(space, tx, bytes);
    const text = await upload(space, tx, Buffer.from("a,b\n1,2\n"), "notes.jpg");
    expect(text.statusCode, text.body).toBeGreaterThanOrEqual(400);
    expect(text.json()).toMatchObject({ code: "FILE_REJECTED", rejection: { code: "ATTACHMENT_TYPE" } });
    const big = Buffer.alloc(20 * 1024 * 1024 + 1);
    jpg().copy(big);
    const large = await upload(space, tx, big);
    expect(large.statusCode, large.body.slice(0, 300)).toBe(413);
    expect(large.json()).toMatchObject({
      code: "FILE_TOO_LARGE",
      rejection: { code: "ATTACHMENT_TOO_LARGE" },
    });
    expect(await storedOf(space)).toBe(3);
    expect(objectsOf(space)).toBe(3);
  });

  it("IMP-19@import FR 6 (BUD-13@import FR 4): an infected file is not stored; without a checker 503 and nothing is stored", async () => {
    const { space, tx } = await setup();
    const infected = Buffer.concat([jpg(), Buffer.from(eicarTestString())]);
    const bad = await upload(space, tx, infected);
    expect(bad.json()).toMatchObject({ code: "FILE_REJECTED", rejection: { code: "INFECTED" } });
    checkerDown = true;
    const down = await upload(space, tx, jpg());
    expect(down.statusCode, down.body).toBe(503);
    expect(await storedOf(space)).toBe(0);
    expect(objectsOf(space)).toBe(0);
    expect(await linksOf(space)).toBe(0);
  });

  it("BUD-13@import EC6: the same bytes are not stored twice — a warning on the second transaction and on the same one", async () => {
    const { space, account, tx } = await setup();
    const other = await manual(space, account, "-5.00", "2026-10-11");
    const bytes = jpg();
    const id = await attachNew(space, tx, bytes);
    for (const target of [other, tx]) {
      const res = await upload(space, target, bytes, "again.jpg");
      expect(res.statusCode, res.body).toBe(201);
      expect(res.json()).toMatchObject({ duplicate: true, attachment: { id } });
    }
    expect(await storedOf(space)).toBe(1);
    expect(objectsOf(space)).toBe(1);
    expect(await linksOf(space)).toBe(2);

    // The file stays while another transaction has it, and goes with its last link.
    const remove = (t: string) => call(space, "DELETE", `/v1/transactions/${t}/attachments/${id}`);
    expect((await remove(tx)).statusCode).toBe(200);
    expect(await storedOf(space)).toBe(1);
    expect((await remove(other)).statusCode).toBe(200);
    expect(await storedOf(space)).toBe(0);
    expect(objectsOf(space)).toBe(0);
    expect((await remove(other)).statusCode).toBe(404);
  });

  it("BUD-13@import FR 4: at most 10 files, also for uploads at once; a refused one leaves no file", async () => {
    const { space, tx } = await setup();
    for (let i = 0; i < 9; i++) await attachNew(space, tx);
    const results = await Promise.all([0, 1, 2].map(() => upload(space, tx, jpg())));
    expect(results.map((r) => r.statusCode).sort()).toEqual([201, 409, 409]);
    expect(results.find((r) => r.statusCode === 409)!.json().code).toBe("ATTACHMENTS_LIMIT");
    const after = await upload(space, tx, jpg());
    expect(after.statusCode, after.body).toBe(409);
    expect(await ids(space, tx)).toHaveLength(10);
    expect(await storedOf(space)).toBe(10);
    expect(objectsOf(space)).toBe(10);
  });

  it("BUD-13@import FR 4: rights are the transaction's — every role; a scoped member and another space get «not found»", async () => {
    const { space, tx } = await setup();
    const fileId = await attachNew(space, tx);
    const routes = (s: Space, t: string) => [
      () => list(s, t),
      () => call(s, "POST", `/v1/transactions/${t}/attachments/${fileId}/link`),
      () => call(s, "GET", `/v1/transactions/${t}/attachments/${fileId}/content?token=abc.def`),
      () => upload(s, t, jpg()),
      () => call(s, "DELETE", `/v1/transactions/${t}/attachments/${fileId}`),
    ];
    for (const role of ["viewer", "advisor"]) {
      const member = { ...space, role };
      expect((await list(member, tx)).statusCode).toBe(200);
      expect(
        (await call(member, "POST", `/v1/transactions/${tx}/attachments/${fileId}/link`)).statusCode,
      ).toBe(200);
      expect((await upload(member, tx, jpg())).statusCode).toBe(403);
      expect((await call(member, "DELETE", `/v1/transactions/${tx}/attachments/${fileId}`)).statusCode).toBe(
        403,
      );
    }
    for (const role of ["admin", "editor"]) {
      const member = { ...space, role };
      const added = await upload(member, tx, jpg());
      expect(added.statusCode, added.body).toBe(201);
      const gone = await call(
        member,
        "DELETE",
        `/v1/transactions/${tx}/attachments/${added.json().attachment.id}`,
      );
      expect(gone.statusCode, gone.body).toBe(200);
    }
    for (const role of ["owner", "viewer"])
      for (const request of routes({ ...space, role, scoped: true }, tx)) {
        const res = await request();
        expect([403, 404], res.body).toContain(res.statusCode);
        if (res.statusCode === 403) expect(res.json().code).not.toBe("MODULE_UNAVAILABLE");
      }
    for (const request of routes({ ...space, role: "viewer", scoped: true }, tx).slice(0, 3))
      expect((await request()).statusCode).toBe(404);
    const stranger = await setup();
    for (const request of routes(stranger.space, tx)) {
      const res = await request();
      expect(res.statusCode, res.body).toBe(404);
    }
    // Their own transaction with this space's file.
    for (const request of routes(stranger.space, stranger.tx).filter((_, i) => i !== 0 && i !== 3)) {
      const res = await request();
      expect(res.statusCode, res.body).toBe(404);
    }
    expect(await ids(space, tx)).toEqual([fileId]);
    expect(await storedOf(space)).toBe(1);
    expect(await storedOf(stranger.space)).toBe(0);
  });

  it("BUD-13@import FR 4: attachments come back with «Відмінити» of a deleted transaction", async () => {
    const { space, tx } = await setup();
    const id = await attachNew(space, tx);
    expect((await call(space, "DELETE", `/v1/transactions/${tx}`)).statusCode).toBe(200);
    expect((await list(space, tx)).statusCode).toBe(404);
    const back = await call(space, "POST", `/v1/transactions/${tx}/restore`);
    expect(back.statusCode, back.body).toBe(200);
    expect(await ids(space, tx)).toEqual([id]);
  });

  it("BUD-13@import FR 4 (IMP-04@import FR 9): «Об'єднати» keeps the manual one's attachments on the record that stays; «Роз'єднати» gives them back", async () => {
    const { space, account, tx: hand } = await setup();
    const id = await attachNew(space, hand);
    const bank = await imported(space, account, "-30.00", "2026-10-10");
    const merge = await call(space, "POST", `/v1/transactions/${hand}/merge`, { duplicateId: bank });
    expect(merge.statusCode, merge.body).toBe(200);
    expect(await ids(space, bank)).toEqual([id]);
    const refused = await upload(space, hand, jpg());
    expect(refused.statusCode, refused.body).toBe(409);
    expect(refused.json().code).toBe("TRANSACTION_MERGED");
    const added = await attachNew(space, bank);
    expect((await call(space, "DELETE", `/v1/transactions/${bank}/merge`)).statusCode).toBe(200);
    expect(await ids(space, hand)).toEqual([id]);
    expect(await ids(space, bank)).toEqual([added]);
    // Merged again, the record that stays may take the copy's file off.
    expect(
      (await call(space, "POST", `/v1/transactions/${hand}/merge`, { duplicateId: bank })).statusCode,
    ).toBe(200);
    expect((await call(space, "DELETE", `/v1/transactions/${bank}/attachments/${id}`)).statusCode).toBe(200);
    expect(await ids(space, bank)).toEqual([added]);
    expect(await storedOf(space)).toBe(1);
  });

  it("BUD-13@import FR 4: a closed account takes no change of attachments; they are still read", async () => {
    const { space, account, tx } = await setup();
    const id = await attachNew(space, tx);
    const closed = await call(space, "POST", `/v1/accounts/${account}/close`, {
      closedOn: TODAY,
      settlement: { kind: "adjustment" },
    });
    expect(closed.statusCode, closed.body).toBe(200);
    for (const res of [
      await upload(space, tx, jpg()),
      await call(space, "DELETE", `/v1/transactions/${tx}/attachments/${id}`),
    ]) {
      expect(res.statusCode, res.body).toBe(409);
      expect(res.json().code).toBe("ACCOUNT_CLOSED");
    }
    expect(await ids(space, tx)).toEqual([id]);
    expect(await storedOf(space)).toBe(1);
  });
});

describe("BUD-13@import FR 4: «Очистити всі дані»", () => {
  it("BUD-13@import FR 4 (NFR-12@PoC FR 3): the links and the files of the space are erased", async () => {
    const person = await personWithSpace(db, "bud13-clear");
    const account = await createAccount(person, "100.00");
    const tx = await manual(person, account, "-30.00", "2026-10-10");
    await attachNew(person, tx);
    expect(await linksOf(person)).toBe(1);
    const dir = mkdtempSync(path.join(tmpdir(), "ws-bud13-"));
    const log = localErasureLog({ dir });
    const { requestId } = await createClearData({
      databases: db.databases,
      log,
      session: {
        account: async () => ({ accountId: person.accountId }),
        membership: async () => ({ householdId: person.householdId, role: "owner" }),
        spendStepUp: async () => "used",
      },
    }).start({ accountId: person.accountId, householdId: person.householdId });
    await withTestErasureDatabases(db, (erasureDatabases) =>
      createDataErasure({
        databases: db.databases,
        erasureDatabases,
        log,
        objects,
        spaces: householdSpaces(db),
      }).runClearData(requestId, null),
    );
    expect(await linksOf(person)).toBe(0);
    expect(await storedOf(person)).toBe(0);
    expect(objectsOf(person)).toBe(0);
    rmSync(dir, { recursive: true, force: true });
  });
});
