import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { localKeyManagement } from "../src/platform/adapters/kms/index.ts";
import { memoryObjectStorage } from "../src/platform/adapters/object-storage/index.ts";
import type { buildServer } from "../src/platform/process/server.ts";
import { createWorker } from "../src/platform/queue/index.ts";
import { testTelemetryForFile } from "../src/platform/telemetry/testing.ts";
import type { AccountDirectory, PostingAccount } from "../src/modules/accounts/index.ts";
import { createAuditLog, type AuditLog } from "../src/modules/audit/index.ts";
import { isolatedStatementParser } from "../src/modules/file-parsers/index.ts";
import { createFileStorage, linkKey, type FileStorage } from "../src/modules/file-storage/index.ts";
import { csv as statement, zip } from "../src/modules/file-storage/synthetic-files.ts";
import { createSpaceKeys, type HouseholdSpaces, type SpaceKeys } from "../src/modules/household/index.ts";
import { createImportRecipesReader } from "../src/modules/import-recipes/index.ts";
import {
  createHistoryDerivationRows,
  createImportSessionsWorkerQueue,
} from "../src/modules/import-sessions/index.ts";
import { principalHeader } from "./http.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";
import { testParts, testServer } from "./test-server.ts";

/**
 * ENG-05@engine AC 15: no full account or card number is kept in a file's name or shown on a history file's screen,
 * through the real API, worker and PostgreSQL. Every number, name and amount is synthetic.
 */
const WEB = "http://localhost:5173";
const clock = { now: () => Date.parse("2026-12-30T10:00:00Z") };
testTelemetryForFile();

const CARD_A = "5375410000001111";
const CARD_B = "4111111111111111";
const ACCOUNT = "26001234567890";
const FULL = new RegExp(`${CARD_A}|${CARD_B}|${ACCOUNT}`);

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
  readonly one: string;
  readonly two: string;
}

async function newSpace(): Promise<Space> {
  const accountId = randomUUID();
  const { householdId } = await spaces.ensureFirstSpace({ accountId, displayName: "Олена Синтетична" });
  const [one, two] = [randomUUID(), randomUUID()];
  for (const id of [one, two])
    accountsOf.set(`${householdId}/${id}`, {
      accountId: id,
      kind: "current",
      status: "active",
      subaccounts: [{ subaccountId: randomUUID(), currency: "UAH", ledgerAccountId: randomUUID() }],
    });
  return { accountId, householdId, one, two };
}

const headers = (space: Space) => ({
  origin: WEB,
  ...principalHeader({ userId: space.accountId, householdId: space.householdId }),
});

const call = (space: Space, method: "GET" | "POST", url: string, body?: unknown) =>
  app.inject({
    method,
    url,
    headers: { ...headers(space), ...(body !== undefined ? { "content-type": "application/json" } : {}) },
    ...(body !== undefined ? { payload: JSON.stringify(body) } : {}),
  });

function upload(space: Space, url: string, parts: readonly { name: string; bytes: Buffer }[]) {
  const boundary = `ws-${randomUUID()}`;
  return app.inject({
    method: "POST",
    url,
    headers: { ...headers(space), "content-type": `multipart/form-data; boundary=${boundary}` },
    payload: Buffer.concat([
      ...parts.flatMap((p) => [
        Buffer.from(
          `--${boundary}\r\nContent-Disposition: form-data; name="files"; filename="${p.name}"\r\nContent-Type: application/octet-stream\r\n\r\n`,
        ),
        p.bytes,
        Buffer.from("\r\n"),
      ]),
      Buffer.from(`--${boundary}--\r\n`),
    ]),
  });
}

const csv = (lines: readonly string[]) => Buffer.from(lines.join("\r\n") + "\r\n", "utf8");
const HISTORY = csv([
  "Дата;Сума;Опис;Категорія;Тип;Рахунок;Теги",
  `01.03.2026;-120,50;SILPO KYIV;Картка ${CARD_B};витрата;${CARD_A};картка ${CARD_A}`,
  `02.03.2026;-45,00;Кава;Кав'ярні;витрата;${CARD_B};`,
  "03.03.2026;-80,00;SILPO LVIV;Їжа;витрата;Готівка;",
  `04.03.2026;-1 000,00;На свою картку;;Переказ на картку ${CARD_A};${CARD_A};`,
  `05.03.2026;-5,00;На свою картку;;Переказ на картку ${CARD_A};${CARD_B};`,
]);

async function work(householdId: string): Promise<void> {
  const parser = isolatedStatementParser();
  const worker = createWorker({
    queues: [
      createImportSessionsWorkerQueue(db.databases.for("import-sessions"), audit, {
        modules: {
          files,
          keys,
          recipes: createImportRecipesReader(db.databases.for("import-recipes")),
          accounts,
          parser,
          history: parser,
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

async function history(space: Space, name: string) {
  const res = await upload(space, "/v1/import/history-files", [{ name, bytes: HISTORY }]);
  expect(res.statusCode, res.body).toBe(201);
  const batchId = res.json().batch.id as string;
  await work(space.householdId);
  const view = await call(space, "GET", `/v1/import/history-files/${batchId}`);
  expect(view.statusCode, view.body).toBe(200);
  return { batchId, uploadBody: res.body, body: view.body, view: view.json() };
}

/** Every name either module keeps for the space, and its audit entries. */
async function kept(householdId: string): Promise<string> {
  const rows = await Promise.all(
    [
      "SELECT file_name FROM file_storage.files WHERE household_id = $1",
      "SELECT file_name FROM import_sessions.batch_files WHERE household_id = $1",
      "SELECT changes FROM audit.entries WHERE household_id = $1",
    ].map((sql) => db.owner.query(sql, [householdId])),
  );
  return JSON.stringify(rows.map((r) => r.rows));
}

beforeAll(async () => {
  db = await setupRealModules(6);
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
      history: { keys, accounts },
    }),
  });
  await app.ready();
});

afterAll(async () => {
  await app?.close();
  await db?.close();
});

describe("ENG-05@engine AC 15: a file's name holds no full account or card number", () => {
  it("ENG-05@engine AC 15: an upload, a ZIP's member and a refused file are kept and answered by the last 4 digits", async () => {
    const space = await newSpace();
    const batchId = (await call(space, "POST", "/v1/import/batches", {})).json().id as string;
    const url = `/v1/import/batches/${batchId}/files`;
    const res = await upload(space, url, [
      { name: `vypyska_${ACCOUNT}.csv`, bytes: statement() },
      {
        name: `arkhiv ${CARD_A}.zip`,
        bytes: zip([{ name: `karta ${CARD_B}.csv`, data: "Date,Amount\n2026-01-02,-2.00\n" }]),
      },
      { name: `foto ${CARD_A}.pdf`, bytes: Buffer.from("%PDF-1.4 synthetic") },
    ]);
    expect(res.statusCode, res.body).toBe(201);
    const detail = await call(space, "GET", `/v1/import/batches/${batchId}`);
    for (const text of [res.body, detail.body, await kept(space.householdId)]) expect(text).not.toMatch(FULL);
    expect(detail.json().fileList.map((f: { fileName: string }) => f.fileName)).toEqual([
      "vypyska_…7890.csv",
      "karta …1111.csv",
      "foto …1111.pdf",
    ]);
  });

  it("ENG-05@engine AC 15: a name kept in full before is answered shortened", async () => {
    const space = await newSpace();
    const batchId = (await call(space, "POST", "/v1/import/batches", {})).json().id as string;
    await upload(space, `/v1/import/batches/${batchId}/files`, [{ name: "a.csv", bytes: statement() }]);
    for (const table of ["file_storage.files", "import_sessions.batch_files"])
      await db.owner.query(`UPDATE ${table} SET file_name = $2 WHERE household_id = $1`, [
        space.householdId,
        `vypyska ${ACCOUNT}.csv`,
      ]);
    const detail = await call(space, "GET", `/v1/import/batches/${batchId}`);
    expect(detail.json().fileList[0].fileName).toBe("vypyska …7890.csv");
    // The original downloaded by its signed link carries the shortened name too (sec2981).
    const { rows } = await db.owner.query<{ id: string }>(
      "SELECT id FROM file_storage.files WHERE household_id = $1",
      [space.householdId],
    );
    const { token } = await files.link(space.householdId, rows[0]!.id);
    const { headers: sent } = await files.open(space.householdId, token);
    expect(sent["content-disposition"]).toContain(encodeURIComponent("vypyska …7890.csv"));
    expect(sent["content-disposition"]).not.toMatch(FULL);
  });
});

describe("ENG-05@engine AC 15: a history file's screen shows no full account or card number", () => {
  it("ENG-05@engine AC 15: a full number in the confirmation is refused alike whether or not the file holds it", async () => {
    const space = await newSpace();
    const { batchId, view } = await history(space, "istoriya.csv");
    const refusal = async (answers: object) => {
      const url = `/v1/import/history-files/${batchId}/confirm`;
      const res = await call(space, "POST", url, { parseId: view.parseId, ...answers });
      expect(res.statusCode, res.body).toBeGreaterThanOrEqual(400);
      expect(res.statusCode, res.body).toBeLessThan(500);
      return { ...res.json(), supportId: null };
    };
    // The guess first, a value of no file second: the refused index must not tell the two guesses apart.
    const absent = "4999999999999999";
    const accounts = (card: string) => ({
      accounts: [card, "немає"].map((value) => ({ value, accountId: null })),
    });
    const transfers = (card: string) => ({ transferValues: [`Переказ на картку ${card}`, "немає"] });
    for (const answers of [accounts, transfers])
      expect(await refusal(answers(CARD_A))).toEqual(await refusal(answers(absent)));
  });

  it("ENG-05@engine AC 15: the name, the accounts, the categories, the tags and the transfer values; two accounts with one ending stay two to the end", async () => {
    const space = await newSpace();
    const { batchId, uploadBody, body, view } = await history(space, `istoriya ${ACCOUNT}.csv`);
    for (const text of [uploadBody, body]) expect(text).not.toMatch(FULL);
    expect(view.batch.fileName).toBe("istoriya …7890.csv");
    const values = view.recognition.accounts.values.map((v: { value: string }) => v.value);
    expect(values.sort()).toEqual(["Готівка", "…1111", "…1111 (2)"]);
    const transfer = view.recognition.transfers.values.find((v: { value: string }) =>
      v.value.startsWith("Переказ"),
    ).value;
    expect(transfer).toBe("Переказ на картку …1111");
    const res = await call(space, "POST", `/v1/import/history-files/${batchId}/confirm`, {
      parseId: view.parseId,
      transferValues: [transfer],
      accounts: [
        { value: "…1111", accountId: space.one },
        { value: "…1111 (2)", accountId: space.two },
      ],
    });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.body).not.toMatch(FULL);
    const derived = async () => {
      const rows = await createHistoryDerivationRows({
        db: db.databases.for("import-sessions"),
        keys,
        accounts,
      }).rows(space.householdId, batchId);
      expect(JSON.stringify(rows)).not.toMatch(FULL);
      return rows!.map((r) => [r.accountId, r.transfer]);
    };
    // Without the matching of labels no category is chosen, so the derivation takes the transfer row alone.
    expect(await derived()).toEqual([
      [space.one, true],
      [space.two, true],
    ]);

    // An answer saved before the values were masked names them as the file writes them.
    const { rows } = await db.owner.query<{ batch_file_id: string; parse_id: string }>(
      "SELECT batch_file_id, parse_id FROM import_sessions.history_parses WHERE batch_id = $1",
      [batchId],
    );
    const purpose = `history-answers:${rows[0]!.batch_file_id.replaceAll("-", "")}${rows[0]!.parse_id.replaceAll("-", "")}`;
    const raw = {
      v: 1,
      transferValues: [`Переказ на картку ${CARD_A}`],
      accounts: [
        { value: CARD_A, accountId: space.two },
        { value: CARD_B, accountId: space.one },
      ],
    };
    await db.owner.query(
      "UPDATE import_sessions.history_parses SET answers_sealed = $2 WHERE batch_id = $1",
      [
        batchId,
        Buffer.from(
          await keys.sealBytes(space.householdId, purpose, new TextEncoder().encode(JSON.stringify(raw))),
        ),
      ],
    );
    expect(await derived()).toEqual([
      [space.two, true],
      [space.one, true],
    ]);
    const old = await call(space, "GET", `/v1/import/history-files/${batchId}`);
    expect(old.body).not.toMatch(FULL);
    expect(
      Object.fromEntries(
        old
          .json()
          .recognition.accounts.values.map((v: { value: string; accountId: string | null }) => [
            v.value,
            v.accountId,
          ]),
      ),
    ).toEqual({ "…1111": space.two, "…1111 (2)": space.one, Готівка: null });
  });
});
