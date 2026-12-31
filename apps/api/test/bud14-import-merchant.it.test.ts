import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { localKeyManagement } from "../src/platform/adapters/kms/index.ts";
import { memoryObjectStorage } from "../src/platform/adapters/object-storage/index.ts";
import type { buildServer } from "../src/platform/process/server.ts";
import { createWorker } from "../src/platform/queue/index.ts";
import type { AccountDirectory, PostingAccount } from "../src/modules/accounts/index.ts";
import { createAuditLog, type AuditLog } from "../src/modules/audit/index.ts";
import { isolatedStatementParser } from "../src/modules/file-parsers/index.ts";
import { createFileStorage, linkKey, type FileStorage } from "../src/modules/file-storage/index.ts";
import { createSpaceKeys, type HouseholdSpaces, type SpaceKeys } from "../src/modules/household/index.ts";
import { createImportRecipesReader } from "../src/modules/import-recipes/index.ts";
import { createImportSessionsWorkerQueue } from "../src/modules/import-sessions/index.ts";
import { createImportMerchants } from "../src/modules/categorization/index.ts";
import { createMerchantDirectory } from "../src/modules/merchants/index.ts";
import { createLedger } from "../src/modules/ledger/index.ts";
import { createImportedTransactions } from "../src/modules/transactions/index.ts";
import { principalHeader } from "./http.ts";
import { leakText } from "./leak-text.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";
import { testParts, testServer } from "./test-server.ts";

/**
 * BUD-14@poc FR 19 / AC20 (owner, 2026-12-01): a file without a counterparty column gives the imported row its merchant
 * and counterparty from the description text, by the history's rule; so does a row with an empty cell in a counterparty
 * column (AC21), a filled cell stays. Real
 * PostgreSQL, the real API and parse worker. Synthetic data only. (Harness as imp01-apply.it.test.ts; the original:
 * «Застосувати» (IMP-01@poc FR 11; IMP-04@poc FR 3, FR 4, FR 7, AC9, AC10; #637) on a real PostgreSQL through the real
 * API, the real parse worker and module transactions: nothing is written before the apply; the apply writes each row
 * once (batch, file, row) under the import lock of the account — also for two applies of one batch, or two batches of
 * one account, at once; a retry after a crash goes on where it stopped and writes nothing twice; another space and a
 * scoped member are «not found». The accounts module is the test's port (an EUR account). Synthetic data only; the
 * clock is the test's.
 */
const WEB = "http://localhost:5173";
const now = Date.parse("2026-11-20T10:00:00Z");
const clock = { now: () => now };
// A synthetic IBAN built so no real-looking literal sits in the source.
const OTHER_IBAN = ["UA", "00", "111111", "0000000", "222222", "334821"].join("");

let db: RealModulesDatabase;
let spaces: HouseholdSpaces;
let audit: AuditLog;
let files: FileStorage;
let keys: SpaceKeys;
let app: ReturnType<typeof buildServer>;
const accountsOf = new Map<string, PostingAccount>();
const accounts: Pick<AccountDirectory, "postingAccount"> = {
  postingAccount: async (householdId, accountId) => accountsOf.get(`${householdId}/${accountId}`) ?? null,
};

interface Space {
  readonly accountId: string;
  readonly householdId: string;
  readonly eur: string;
}

async function newSpace(): Promise<Space> {
  const accountId = randomUUID();
  const { householdId } = await spaces.ensureFirstSpace({ accountId, displayName: "Олена Синтетична" });
  const eur = randomUUID();
  accountsOf.set(`${householdId}/${eur}`, {
    accountId: eur,
    kind: "current",
    status: "active",
    subaccounts: [{ subaccountId: randomUUID(), currency: "EUR", ledgerAccountId: randomUUID() }],
  });
  return { accountId, householdId, eur };
}

function call(space: Space, method: "GET" | "POST", url: string, body?: unknown, scoped = false) {
  return app.inject({
    method,
    url,
    headers: {
      origin: WEB,
      ...principalHeader({
        userId: space.accountId,
        householdId: space.householdId,
        ...(scoped ? { role: "editor", scoped: true } : {}),
      }),
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
    },
    ...(body !== undefined ? { payload: JSON.stringify(body) } : {}),
  });
}

const text = (lines: readonly string[]) => Buffer.from(lines.join("\r\n") + "\r\n", "utf8");

/** 1 000,00 → 1 440,00 EUR, its figures agree: nothing to review with its account. */
const CLEAN = text([
  "Вхідний залишок:;1000.00 EUR",
  "Дата;Сума;Опис",
  "15.03.2026;500.00;Зарплата ТОВ «Вигадка»",
  `20.03.2026;-60.00;Переказ на ${OTHER_IBAN}`,
  "Кінцевий залишок:;1440.00 EUR",
]);

async function batchWith(space: Space, parts: readonly { name: string; bytes: Buffer }[]) {
  const created = await call(space, "POST", "/v1/import/batches", {});
  expect(created.statusCode, created.body).toBe(201);
  const batchId = created.json().id as string;
  const boundary = `ws-${randomUUID()}`;
  const body = Buffer.concat([
    ...parts.map((p) =>
      Buffer.concat([
        Buffer.from(
          `--${boundary}\r\nContent-Disposition: form-data; name="files"; filename="${p.name}"\r\nContent-Type: text/csv\r\n\r\n`,
        ),
        p.bytes,
        Buffer.from("\r\n"),
      ]),
    ),
    Buffer.from(`--${boundary}--\r\n`),
  ]);
  const res = await app.inject({
    method: "POST",
    url: `/v1/import/batches/${batchId}/files`,
    headers: {
      origin: WEB,
      ...principalHeader({ userId: space.accountId, householdId: space.householdId }),
      "content-type": `multipart/form-data; boundary=${boundary}`,
    },
    payload: body,
  });
  expect(res.statusCode, res.body).toBe(201);
  return { batchId, fileIds: (res.json().files as { id: string }[]).map((f) => f.id) };
}

/** Runs the space's import queue until nothing is due (the parse jobs, then their audit hand-offs). */
async function work(householdId: string): Promise<void> {
  const worker = createWorker({
    queues: [
      createImportSessionsWorkerQueue(db.databases.for("import-sessions"), audit, {
        modules: {
          files,
          keys,
          recipes: createImportRecipesReader(db.databases.for("import-recipes")),
          accounts,
          parser: isolatedStatementParser(),
        },
        now: clock.now,
        newId: randomUUID,
      }),
    ],
    households: async () => [householdId],
    retryDelayMs: () => 0,
  });
  try {
    for (let i = 0; i < 8; i++) {
      if ((await worker.tick()) === 0) break;
      await worker.idle();
    }
  } finally {
    await worker.stop();
  }
}

/** A batch of these files parsed for the space's EUR account (or for none). */
async function parsedBatch(
  space: Space,
  parts: readonly { name: string; bytes: Buffer }[] = [{ name: "berezen.csv", bytes: CLEAN }],
  withAccount = true,
) {
  const batch = await batchWith(space, parts);
  const started = await call(space, "POST", `/v1/import/batches/${batch.batchId}/parse`, {
    files: batch.fileIds.map((fileId) => ({ fileId, ...(withAccount ? { accountId: space.eur } : {}) })),
  });
  expect(started.statusCode, started.body).toBe(200);
  await work(space.householdId);
  return batch;
}

const apply = (space: Space, batchId: string, scoped = false) =>
  call(space, "POST", `/v1/import/batches/${batchId}/apply`, undefined, scoped);

async function stored(householdId: string) {
  const { rows } = await db.owner.query<{
    counterparty: string | null;
    description: string | null;
    bank_description: string | null;
  }>(
    `SELECT counterparty, description, bank_description FROM transactions.transactions
      WHERE household_id = $1 ORDER BY import_row`,
    [householdId],
  );
  return rows;
}

beforeAll(async () => {
  db = await setupRealModules(8);
  spaces = householdSpaces(db);
  audit = createAuditLog(db.databases.for("audit"));
  keys = createSpaceKeys(db.databases.for("household"), audit, localKeyManagement());
  files = createFileStorage({
    db: db.databases.for("file-storage"),
    audit,
    keys,
    objects: memoryObjectStorage(),
    linkKey: linkKey(randomBytes(32)),
    now: () => new Date(clock.now()),
  });
  app = testServer(db, {
    importSessions: testParts(db, { clock, audit }).importSessions({
      files,
      parse: { recipes: createImportRecipesReader(db.databases.for("import-recipes")), accounts, keys },
      apply: {
        transactions: createImportedTransactions(db.databases.for("transactions"), {
          accounts,
          ledger: createLedger(db.databases.for("ledger")),
          audit,
          newId: randomUUID,
          now: clock.now,
        }),
        merchants: createImportMerchants(createMerchantDirectory(db.databases.for("merchants"))),
      },
    }),
  });
  await app.ready();
});

afterAll(async () => {
  await app?.close();
  await db?.close();
});

const NO_COUNTERPARTY = text([
  "Вхідний залишок:;1000.00 EUR",
  "Дата;Сума;Опис",
  "15.03.2026;-500.00;D 0012345678 ACME ENERGY",
  "16.03.2026;-20.00;Кава на розі",
  "Кінцевий залишок:;480.00 EUR",
]);
const WITH_COUNTERPARTY = text([
  "Вхідний залишок:;1000.00 EUR",
  "Дата;Сума;Контрагент;Опис",
  "15.03.2026;-500.00;Північна Крамниця;D 0012345678 ACME ENERGY",
  "Кінцевий залишок:;500.00 EUR",
]);

describe("BUD-14@poc FR 19: the merchant from the description when a row has no counterparty", () => {
  it("BUD-14@poc FR 19 / AC20: the row gets the merchant «Acme Energy» as its counterparty, the original description stays", async () => {
    const space = await newSpace();
    const batch = await parsedBatch(space, [{ name: "bez-kontrahenta.csv", bytes: NO_COUNTERPARTY }]);
    const res = await apply(space, batch.batchId);
    expect(res.statusCode, res.body).toBe(200);
    const rows = await stored(space.householdId);
    expect(rows).toHaveLength(2);
    expect(rows[0]!.counterparty).toBe("Acme Energy");
    expect(rows[0]!.description).toBe("D 0012345678 ACME ENERGY");
    expect(rows[0]!.bank_description).toBe("D 0012345678 ACME ENERGY");
    // The merchant the rules «Мерчант дорівнює …» read for the stored counterparty is the history's one.
    const shown = await createMerchantDirectory(db.databases.for("merchants")).knownMerchants(
      space.householdId,
      [rows[0]!.counterparty!],
    );
    expect(shown.get("Acme Energy")?.name).toBe("Acme Energy");
    // No raw value in the response.
    expect(leakText(res.body)).not.toContain("ACME ENERGY");
  });

  it("BUD-14@poc FR 19: a filled counterparty cell is unchanged", async () => {
    const space = await newSpace();
    const batch = await parsedBatch(space, [{ name: "z-kontrahentom.csv", bytes: WITH_COUNTERPARTY }]);
    const res = await apply(space, batch.batchId);
    expect(res.statusCode, res.body).toBe(200);
    const rows = await stored(space.householdId);
    expect(rows[0]!.counterparty).toBe("Північна Крамниця");
  });

  it("BUD-14@poc FR 19: in a file with the column, a bank's general phrase gives an empty cell no merchant", async () => {
    const space = await newSpace();
    const bytes = text([
      "Дата;Сума;Контрагент;Опис",
      ...Array.from(
        { length: 10 },
        (_, i) => `15.03.2026;-${i + 1}.00;Крамниця ${"АБВГДЕЖЗИК"[i]};Оплата карткою`,
      ),
      "16.03.2026;-200.00;;Оплата карткою",
      "17.03.2026;200.00;;Оплата карткою",
    ]);
    const batch = await parsedBatch(space, [{ name: "zahalna.csv", bytes }]);
    const res = await apply(space, batch.batchId);
    expect(res.statusCode, res.body).toBe(200);
    const rows = await stored(space.householdId);
    expect(rows).toHaveLength(12);
    expect(rows.slice(10).map((r) => r.counterparty)).toEqual([null, null]);
  });

  const EMPTY_CELLS = text([
    "Вхідний залишок:;1000.00 EUR",
    "Дата;Сума;Контрагент;Опис",
    "15.03.2026;-500.00;Північна Крамниця;D 0012345678 ACME ENERGY",
    "16.03.2026;-20.00;;D 0012345678 ACME ENERGY",
    "Кінцевий залишок:;480.00 EUR",
  ]);

  it("BUD-14@poc FR 19 / AC21: an empty cell takes the merchant of the description; a repeated file is still a duplicate of rows saved with none", async () => {
    const space = await newSpace();
    const first = await parsedBatch(space, [{ name: "porozhni.csv", bytes: EMPTY_CELLS }]);
    expect((await apply(space, first.batchId)).statusCode).toBe(200);
    expect((await stored(space.householdId)).map((r) => r.counterparty)).toEqual([
      "Північна Крамниця",
      "Acme Energy",
    ]);
    expect((await stored(space.householdId)).map((r) => [r.description, r.bank_description])).toEqual(
      Array.from({ length: 2 }, () => Array.from({ length: 2 }, () => "D 0012345678 ACME ENERGY")),
    );
    // As the rows stood before this rule: saved with an empty counterparty. The duplicate key does not read it.
    await db.owner.query("UPDATE transactions.transactions SET counterparty = NULL WHERE household_id = $1", [
      space.householdId,
    ]);
    const again = await parsedBatch(space, [{ name: "porozhni-2.csv", bytes: EMPTY_CELLS }]);
    const res = await apply(space, again.batchId);
    expect(res.statusCode, res.body).toBe(200);
    expect(await stored(space.householdId)).toHaveLength(2);
  });

  it("BUD-14@poc AC21 (security): a card or IBAN in the description leaves only its last 4 in the counterparty", async () => {
    const card = ["4111", "1111", "1111", "1234"];
    const space = await newSpace();
    const bytes = text([
      "Дата;Сума;Контрагент;Опис",
      "13.03.2026;-1.00;Крамниця;Чай",
      `14.03.2026;-2.00;;${card.join(" ")}`,
      `15.03.2026;-3.00;;${card.join("")} SHOP`,
      `16.03.2026;-4.00;;${OTHER_IBAN}`,
    ]);
    const batch = await parsedBatch(space, [{ name: "maska.csv", bytes }]);
    const res = await apply(space, batch.batchId);
    expect(res.statusCode, res.body).toBe(200);
    expect((await stored(space.householdId)).map((r) => r.counterparty)).toEqual([
      "Крамниця",
      "1234",
      "1234 Shop",
      "4821",
    ]);
  });

  it("BUD-14@poc AC21 (security): the merchant's name is the one of the caller's space, never another space's", async () => {
    const [own, other, none] = [await newSpace(), await newSpace(), await newSpace()];
    await db.owner.query(
      `INSERT INTO merchants.merchants (household_id, match_key, name, intermediary)
       VALUES ($1, 'acme energy', 'Моя назва', false), ($2, 'acme energy', 'Чужа назва', false)`,
      [own.householdId, other.householdId],
    );
    for (const [space, name] of [
      [own, "Моя назва"],
      [none, "Acme Energy"],
    ] as const) {
      const batch = await parsedBatch(space, [{ name: "nazva.csv", bytes: EMPTY_CELLS }]);
      expect((await apply(space, batch.batchId)).statusCode).toBe(200);
      expect((await stored(space.householdId)).map((r) => r.counterparty)).toEqual([
        "Північна Крамниця",
        name,
      ]);
    }
  });
});
