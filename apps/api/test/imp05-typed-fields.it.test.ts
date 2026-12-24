import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mountApi } from "../src/api.ts";
import { localKeyManagement } from "../src/platform/adapters/kms/index.ts";
import { memoryObjectStorage } from "../src/platform/adapters/object-storage/index.ts";
import { buildServer } from "../src/platform/process/server.ts";
import { createWorker } from "../src/platform/queue/index.ts";
import type { AccountDirectory, PostingAccount } from "../src/modules/accounts/index.ts";
import { createAuditLog, type AuditLog } from "../src/modules/audit/index.ts";
import { isolatedStatementParser } from "../src/modules/file-parsers/index.ts";
import { createFileStorage, linkKey, type FileStorage } from "../src/modules/file-storage/index.ts";
import { createSpaceKeys, type HouseholdSpaces, type SpaceKeys } from "../src/modules/household/index.ts";
import { createImportRecipesReader } from "../src/modules/import-recipes/index.ts";
import {
  createImportSessionsServices,
  createImportSessionsWorkerQueue,
} from "../src/modules/import-sessions/index.ts";
import { createLedger } from "../src/modules/ledger/index.ts";
import { createImportCandidates, createImportedTransactions } from "../src/modules/transactions/index.ts";
import { fakeFlags, principalHeader, testAuthenticate } from "./http.ts";
import { createBatchBeside } from "./legacy-batches.ts";
import { leakText } from "./leak-text.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";

/**
 * IMP-05@main-flows FR 7–9 on a real PostgreSQL through the real API, the parse worker and module transactions: the
 * fields of a row typed by hand, shown beside what was read, written, kept apart from the bank's values, and a second
 * import of the same statement that writes nothing twice. Synthetic data only; the clock is the test's.
 */
const WEB = "http://localhost:5173";
const now = Date.parse("2026-11-20T10:00:00Z");
const clock = { now: () => now };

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
  /** A currency of three decimals: «1.234» reads both ways (IMP-05 FR 7). */
  readonly kwd: string;
}

async function newSpace(): Promise<Space> {
  const accountId = randomUUID();
  const { householdId } = await spaces.ensureFirstSpace({ accountId, displayName: "Олена Синтетична" });
  const [eur, kwd] = [randomUUID(), randomUUID()];
  for (const [id, currency] of [
    [eur, "EUR"],
    [kwd, "KWD"],
  ] as const)
    accountsOf.set(`${householdId}/${id}`, {
      accountId: id,
      kind: "current",
      status: "active",
      subaccounts: [{ subaccountId: randomUUID(), currency, ledgerAccountId: randomUUID() }],
    });
  return { accountId, householdId, eur, kwd };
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

async function batchWith(space: Space, parts: readonly { name: string; bytes: Buffer }[]) {
  const created = await createBatchBeside(db.owner, space, () =>
    call(space, "POST", "/v1/import/batches", {}),
  );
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

async function parsed(space: Space, bytes: Buffer, accountId: string) {
  const batch = await batchWith(space, [{ name: "berezen.csv", bytes }]);
  const started = await call(space, "POST", `/v1/import/batches/${batch.batchId}/parse`, {
    files: batch.fileIds.map((fileId) => ({ fileId, accountId })),
  });
  expect(started.statusCode, started.body).toBe(200);
  await work(space.householdId);
  return { batchId: batch.batchId, fileId: batch.fileIds[0]! };
}

const fileUrl = (b: { batchId: string; fileId: string }, tail: string) =>
  `/v1/import/batches/${b.batchId}/files/${b.fileId}/${tail}`;

const decide = (space: Space, batchId: string, decisions: unknown[]) =>
  call(space, "POST", `/v1/import/batches/${batchId}/decisions`, { decisions });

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
  app = buildServer({
    readiness: async () => ({ ready: true }),
    api: (a) =>
      mountApi(a, {
        databases: db.databases,
        entitlements: "all-enabled",
        flags: fakeFlags(),
        authenticate: testAuthenticate,
        importSessions: createImportSessionsServices({
          files,
          audit,
          clock,
          newId: randomUUID,
          parse: { recipes: createImportRecipesReader(db.databases.for("import-recipes")), accounts, keys },
          apply: {
            transactions: createImportedTransactions(db.databases.for("transactions"), {
              accounts,
              ledger: createLedger(db.databases.for("ledger")),
              audit,
              newId: randomUUID,
              now: clock.now,
            }),
          },
          preview: { candidates: createImportCandidates(db.databases.for("transactions")) },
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

const HEADER = "Дата;Сума;Опис";
/** Three plain rows; the last one has no amount. */
const STATEMENT = text([HEADER, "15.03.2026;-60.00;Кава", "16.03.2026;-25.00;Книга", "17.03.2026;;Таксі"]);

async function transactionsOf(space: Space) {
  const { rows } = await db.owner.query<Record<string, string | string[] | number | null>>(
    `SELECT import_row, amount::float8::text AS amount, occurred_on::text AS date, description,
            bank_amount::float8::text AS bank_amount, bank_date::text AS bank_date, bank_description,
            array(SELECT unnest(manual_fields) ORDER BY 1) AS manual_fields
       FROM transactions.transactions WHERE household_id = $1 ORDER BY import_row`,
    [space.householdId],
  );
  return rows;
}

const typed = (b: { fileId: string }, row: number, fields: Record<string, string> | null) => ({
  kind: "row-fields",
  fileId: b.fileId,
  row,
  fields,
});

describe("IMP-05@main-flows: fields of a row typed by hand, over HTTP", () => {
  it("IMP-05@main-flows FR 7, FR 8, FR 9, AC7: typed values are shown beside the read ones and written; the same statement again writes nothing", async () => {
    const space = await newSpace();
    const b = await parsed(space, STATEMENT, space.eur);
    const sent = await decide(space, b.batchId, [
      typed(b, 2, { date: "2026-03-01", amount: "-12.50", description: "Вписана кава" }),
      typed(b, 4, { amount: "-7" }),
    ]);
    expect(sent.statusCode, sent.body).toBe(200);
    expect(sent.json().decisions.map((d: { decision: unknown }) => d.decision)).toContainEqual(
      typed(b, 4, { amount: "-7" }),
    );

    const listed = await call(space, "GET", fileUrl(b, "review/rows"));
    expect(listed.statusCode, listed.body).toBe(200);
    const [first, second, third] = listed.json().items;
    expect(first.typed).toEqual([
      { field: "date", value: "2026-03-01", original: "2026-03-15" },
      { field: "amount", value: "-12.5", original: "-60" },
      { field: "description", value: "Вписана кава", original: "Кава" },
    ]);
    expect(second.typed).toBeUndefined();
    expect([third.state, third.issue, third.typed]).toEqual([
      "ok",
      null,
      [{ field: "amount", value: "-7", original: null }],
    ]);
    const errors = await call(space, "GET", `/v1/import/batches/${b.batchId}/error-rows`);
    expect(errors.statusCode, errors.body).toBe(200);
    expect(errors.json().rowCount).toBe(0);
    expect(errors.json().files[0].typed.map((t: { row: number }) => t.row)).toEqual([2, 4]);

    const applied = await call(space, "POST", `/v1/import/batches/${b.batchId}/apply`, {});
    expect(applied.statusCode, applied.body).toBe(200);
    const written = await transactionsOf(space);
    expect(written).toEqual([
      {
        import_row: 2,
        amount: "-12.5",
        date: "2026-03-01",
        description: "Вписана кава",
        bank_amount: "-60",
        bank_date: "2026-03-15",
        bank_description: "Кава",
        manual_fields: ["amount", "date", "description"],
      },
      expect.objectContaining({ import_row: 3, amount: "-25", manual_fields: [] }),
      expect.objectContaining({ import_row: 4, amount: "-7", bank_amount: "-7", manual_fields: ["amount"] }),
    ]);

    // The same rows in another file (another byte), so the file itself is no repeat: every row is found.
    const again = await parsed(space, Buffer.concat([STATEMENT, Buffer.from("\r\n")]), space.eur);
    await decide(space, again.batchId, [typed(again, 4, { amount: "-7" })]);
    const second_ = await call(space, "POST", `/v1/import/batches/${again.batchId}/apply`, {});
    expect(second_.statusCode, second_.body).toBe(200);
    expect(await transactionsOf(space)).toEqual(written);
  });

  it("IMP-05@main-flows FR 8, FR 9: a fee typed over an empty one is taken off as the file's other fees are; the same statement again writes nothing", async () => {
    const space = await newSpace();
    const lines = [
      "Дата;Сума;Валюта;Комісія;Опис",
      "15.03.2026;-60.00;EUR;2.00;Кава",
      "16.03.2026;-10.00;EUR;;Книга",
    ];
    const b = await parsed(space, text(lines), space.eur);
    expect((await decide(space, b.batchId, [typed(b, 3, { fee: "1" })])).statusCode).toBe(200);
    const applied = await call(space, "POST", `/v1/import/batches/${b.batchId}/apply`, {});
    expect(applied.statusCode, applied.body).toBe(200);
    const written = await transactionsOf(space);
    expect(written.map((t) => [t["amount"], t["bank_amount"]])).toEqual([
      ["-62", "-62"],
      ["-11", "-10"],
    ]);
    const again = await parsed(space, text([...lines, ""]), space.eur);
    const second = await call(space, "POST", `/v1/import/batches/${again.batchId}/apply`, {});
    expect(second.statusCode, second.body).toBe(200);
    expect(await transactionsOf(space)).toEqual(written);
  });

  it("IMP-05@main-flows FR 9, IMP-04@main-flows FR 3: a table imported again with far dates typed shows its rows as unchanged, as the apply finds them", async () => {
    const space = await newSpace();
    const lines = ["Дата;Сума;Категорія;Опис", "15.03.2026;-60.00;Їжа;Кава", "16.03.2026;-25.00;Книги;Книга"];
    const first = await parsed(space, text(lines), space.eur);
    expect((await call(space, "POST", `/v1/import/batches/${first.batchId}/apply`, {})).statusCode).toBe(200);
    const again = await parsed(space, text([...lines, ""]), space.eur);
    const far = [2, 3].map((row) => typed(again, row, { date: "2024-01-05" }));
    expect((await decide(space, again.batchId, far)).statusCode).toBe(200);
    const compared = await call(space, "GET", fileUrl(again, "comparison"));
    expect(compared.statusCode, compared.body).toBe(200);
    expect([compared.json().reimport, compared.json().counts]).toEqual([
      true,
      { all: 2, changed: 0, new: 0, missing: 0, unchanged: 2 },
    ]);
  });

  it("IMP-05@main-flows FR 7, AC8, AC9: a wrong value, an unknown row and another space are refused and nothing is stored; taken back, the read values return; the audit holds no value", async () => {
    const space = await newSpace();
    const other = await newSpace();
    const b = await parsed(space, STATEMENT, space.eur);
    const good = typed(b, 2, { description: "Секретне слово" });
    for (const [bad, code] of [
      [typed(b, 2, { date: "2026-02-30" }), "IMPORT_DECISION_INVALID"],
      [typed(b, 2, { amount: "0" }), "IMPORT_DECISION_INVALID"],
      [typed(b, 2, { amount: "1.005" }), "READING_TOO_PRECISE"],
      [typed(b, 2, { currency: "ZZZ" }), "IMPORT_DECISION_INVALID"],
      [typed(b, 99, { amount: "-1" }), "IMPORT_DECISION_INVALID"],
    ] as const) {
      const res = await decide(space, b.batchId, [good, bad]);
      expect(res.json().error?.code ?? res.json().code, res.body).toBe(code);
    }
    expect((await decide(other, b.batchId, [good])).statusCode).toBe(404);
    const rowOf = async () => (await call(space, "GET", fileUrl(b, "review/rows"))).json().items[0];
    expect((await rowOf()).typed).toBeUndefined();

    expect((await decide(space, b.batchId, [good])).statusCode).toBe(200);
    expect((await rowOf()).typed).toHaveLength(1);
    expect((await decide(space, b.batchId, [typed(b, 2, null)])).statusCode).toBe(200);
    expect([(await rowOf()).typed, (await rowOf()).changed]).toEqual([undefined, false]);

    await work(space.householdId);
    const { rows } = await db.owner.query<{ changes: unknown }>(
      `SELECT changes FROM audit.entries WHERE household_id = $1`,
      [space.householdId],
    );
    expect(JSON.stringify(rows)).toContain("row-fields");
    expect(leakText(JSON.stringify(rows))).not.toContain("Секретне");
  });

  const post = (space: Space, batchId: string, payload: string, principal: object = {}) =>
    app.inject({
      method: "POST",
      url: `/v1/import/batches/${batchId}/decisions`,
      headers: {
        origin: WEB,
        "content-type": "application/json",
        ...principalHeader({ userId: space.accountId, householdId: space.householdId, ...principal }),
      },
      payload,
    });
  const storedFor = async (batchId: string) =>
    (
      await db.owner.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM import_sessions.decisions WHERE batch_id = $1 AND slot LIKE 'row-fields:%'`,
        [batchId],
      )
    ).rows[0]!.n;

  it("IMP-05@main-flows FR 8: the fee typed for an unreadable fee cell is taken off in a file that states fees apart", async () => {
    const space = await newSpace();
    // One fee cell of eight does not read: the column is still the fee's, and the other rows state fees apart.
    const lines = Array.from(
      { length: 8 },
      (_, i) => `0${i + 1}.03.2026;-${100 + i}.00;${i === 1 ? "abc" : "1.00"};EUR;Рядок ${i}`,
    );
    const b = await parsed(space, text(["Дата;Сума;Комісія;Валюта;Опис", ...lines]), space.eur);
    const issues = async () =>
      (await call(space, "GET", `/v1/import/batches/${b.batchId}/error-rows`)).json().rowCount;
    expect(await issues()).toBe(1);
    expect((await decide(space, b.batchId, [typed(b, 3, { fee: "2" })])).statusCode).toBe(200);
    expect(await issues()).toBe(0);
    const applied = await call(space, "POST", `/v1/import/batches/${b.batchId}/apply`, {});
    expect(applied.statusCode, applied.body).toBe(200);
    // Row 2: −100 and its fee of 1; row 3: −101 and the typed fee of 2.
    expect((await transactionsOf(space)).slice(0, 2).map((t) => [t.import_row, t.amount])).toEqual([
      [2, "-101"],
      [3, "-103"],
    ]);
  });

  it("IMP-05@main-flows FR 7: a date on the last day the books take is written, never a server error", async () => {
    const space = await newSpace();
    const b = await parsed(space, STATEMENT, space.eur);
    const sent = await decide(space, b.batchId, [
      typed(b, 2, { date: "9999-12-31" }),
      typed(b, 4, { amount: "-7" }),
    ]);
    expect(sent.statusCode, sent.body).toBe(200);
    const applied = await call(space, "POST", `/v1/import/batches/${b.batchId}/apply`, {});
    expect(applied.statusCode, applied.body).toBe(200);
  });

  it("IMP-05@main-flows FR 7: a viewer, a scoped member and an unknown key store nothing; an applied batch takes no field; the values go with the batch", async () => {
    const space = await newSpace();
    const b = await parsed(space, STATEMENT, space.eur);
    const good = typed(b, 4, { amount: "-7" });
    const body = JSON.stringify({ decisions: [good] });
    expect((await post(space, b.batchId, body, { role: "viewer" })).statusCode).toBe(403);
    expect((await post(space, b.batchId, body, { role: "editor", scoped: true })).statusCode).toBe(403);
    for (const key of ["__proto__", "constructor", "reference"]) {
      const sent = `{"decisions":[{"kind":"row-fields","fileId":"${b.fileId}","row":2,"fields":{"amount":"-1","${key}":"x"}}]}`;
      expect((await post(space, b.batchId, sent)).statusCode).toBe(400);
    }
    expect(await storedFor(b.batchId)).toBe(0);

    // Two parallel requests for one row: one slot, one of the two values, never a mix.
    const both = await Promise.all([
      decide(space, b.batchId, [typed(b, 4, { amount: "-7" })]),
      decide(space, b.batchId, [typed(b, 4, { description: "Інше" })]),
    ]);
    expect(both.map((r) => r.statusCode)).toEqual([200, 200]);
    expect(await storedFor(b.batchId)).toBe(1);

    const gone = await parsed(space, Buffer.concat([STATEMENT, Buffer.from("\r\n")]), space.eur);
    expect((await decide(space, gone.batchId, [typed(gone, 2, { description: "Лишок" })])).statusCode).toBe(
      200,
    );
    expect(await storedFor(gone.batchId)).toBe(1);
    const deleted = await app.inject({
      method: "DELETE",
      url: `/v1/import/batches/${gone.batchId}`,
      headers: {
        origin: WEB,
        ...principalHeader({ userId: space.accountId, householdId: space.householdId }),
      },
    });
    expect(deleted.statusCode, deleted.body).toBeLessThan(300);
    expect(await storedFor(gone.batchId)).toBe(0);

    await decide(space, b.batchId, [good]);
    const applied = await call(space, "POST", `/v1/import/batches/${b.batchId}/apply`, {});
    expect(applied.statusCode, applied.body).toBe(200);
    const before = await transactionsOf(space);
    expect((await decide(space, b.batchId, [typed(b, 4, { amount: "-999" })])).statusCode).toBe(409);
    expect(await transactionsOf(space)).toEqual(before);
  });
});
