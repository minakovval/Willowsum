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
import {
  createImportSessionsWorkerQueue,
  createOriginalService,
} from "../src/modules/import-sessions/index.ts";
import { principalHeader } from "./http.ts";
import { createBatchBeside } from "./legacy-batches.ts";
import { sheetXml, workbook, zip } from "./xlsx.test-helper.ts";
import { leakText } from "./leak-text.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";
import { testParts, testServer } from "./test-server.ts";

/**
 * The server part of the rule editor's raw table (IMP-09@poc FR 2 (server window), AC9 (server: the size for the caption), EC1, EC2) on a real PostgreSQL through the real
 * API and the real parse worker: a window of an XLSX original's sheet as text, a sheet chosen by name, an IBAN masked,
 * reading changes nothing. Another space, a scoped member, a text file and an unknown sheet are «not found». Synthetic
 * data only; the clock is the test's.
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

const LONG = "Довгий опис ".repeat(30);
const SHEET = [
  ["Виписка", "", ""],
  ["Дата", "Сума", "Опис"],
  ...Array.from({ length: 310 }, (_, i) => [
    `${String((i % 28) + 1).padStart(2, "0")}.03.2026`,
    `${(i + 1).toFixed(2)}`,
    i === 300 ? `Платіж ${OTHER_IBAN}` : i === 301 ? LONG : `Покупка ${i + 1}`,
  ]),
];
const BOOK = workbook(SHEET, [
  ["Дата", "Сума"],
  ["01.04.2026", "1.00"],
]);

/** The same workbook with its first sheet only. */
function oneSheet(rows: readonly (readonly string[])[]): Buffer {
  const main = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
  const office = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
  const packaged = "http://schemas.openxmlformats.org/package/2006";
  const types = "application/vnd.openxmlformats";
  return zip([
    {
      name: "[Content_Types].xml",
      xml: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="${packaged}/content-types"><Default Extension="rels" ContentType="${types}-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${types}-officedocument.spreadsheetml.sheet.main+xml"/></Types>`,
    },
    {
      name: "_rels/.rels",
      xml: `<Relationships xmlns="${packaged}/relationships"><Relationship Id="rId1" Type="${office}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    },
    {
      name: "xl/workbook.xml",
      xml: `<workbook xmlns="${main}" xmlns:r="${office}"><sheets><sheet name="Виписка" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    },
    {
      name: "xl/_rels/workbook.xml.rels",
      xml: `<Relationships xmlns="${packaged}/relationships"><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>`,
    },
    {
      name: "xl/worksheets/sheet1.xml",
      xml: `<worksheet xmlns="${main}"><sheetData>${sheetXml(rows)}</sheetData></worksheet>`,
    },
  ]);
}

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
          `--${boundary}\r\nContent-Disposition: form-data; name="files"; filename="${p.name}"\r\nContent-Type: ${p.name.endsWith(".xlsx") ? "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" : "text/csv"}\r\n\r\n`,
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

async function parsed(space: Space, bytes: Buffer, accountId: string, name = "berezen.xlsx") {
  const batch = await batchWith(space, [{ name, bytes }]);
  const started = await call(space, "POST", `/v1/import/batches/${batch.batchId}/parse`, {
    files: batch.fileIds.map((fileId) => ({ fileId, accountId })),
  });
  expect(started.statusCode, started.body).toBe(200);
  await work(space.householdId);
  return { batchId: batch.batchId, fileId: batch.fileIds[0]! };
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
      parse: {
        recipes: createImportRecipesReader(db.databases.for("import-recipes")),
        accounts,
        keys,
        original: createOriginalService({
          files,
          recipes: createImportRecipesReader(db.databases.for("import-recipes")),
          reader: isolatedStatementParser(),
        }),
      },
    }),
  });
  await app.ready();
});

afterAll(async () => {
  await app?.close();
  await db?.close();
});

const fileUrl = (b: { batchId: string; fileId: string }, tail: string) =>
  `/v1/import/batches/${b.batchId}/files/${b.fileId}/${tail}`;

interface Win {
  sheets: string[];
  sheet: string;
  totalRows: number;
  from: number;
  columns: number;
  width: number;
  rows: { row: number; cells: string[] }[];
}

const table = (space: Space, b: { batchId: string; fileId: string }, query = "") =>
  call(space, "GET", fileUrl(b, `review/table${query}`));

describe("IMP-09@poc FR 2: the raw table of the stored workbook for the rule editor", () => {
  it("IMP-09@poc FR 2 (server window), AC9 (server: the size for the caption): the window is 200 rows by default with the sheets and the size, so «показано 50 з 312 рядків» can be written; the next window goes on from the row after", async () => {
    const space = await newSpace();
    const b = await parsed(space, BOOK, space.eur);
    const first = (await table(space, b)).json() as Win;
    expect(first).toMatchObject({
      sheets: ["Виписка", "Другий"],
      sheet: "Виписка",
      totalRows: 312,
      from: 1,
      columns: 3,
      width: 3,
    });
    expect(first.rows).toHaveLength(200);
    expect(first.rows[1]).toEqual({ row: 2, cells: ["Дата", "Сума", "Опис"] });
    const small = (await table(space, b, "?rows=50")).json() as Win;
    expect([small.rows.length, small.totalRows]).toEqual([50, 312]);
    const next = (await table(space, b, "?from=201&rows=500")).json() as Win;
    expect(next.rows.map((r) => r.row)).toEqual(Array.from({ length: 112 }, (_, i) => 201 + i));
    expect((await table(space, b, "?rows=501")).statusCode).toBe(400);
    expect((await table(space, b, "?from=0")).statusCode).toBe(400);
  });

  it("IMP-09@poc FR 2: the sheet is chosen by name", async () => {
    const space = await newSpace();
    const b = await parsed(space, BOOK, space.eur);
    const second = (await table(space, b, `?sheet=${encodeURIComponent("Другий")}`)).json() as Win;
    expect(second).toMatchObject({ sheet: "Другий", totalRows: 2, columns: 2 });
    expect(second.rows[1]).toEqual({ row: 2, cells: ["01.04.2026", "1.00"] });
  });

  it("IMP-09@poc FR 2: an IBAN keeps its last 4 characters and a long cell is cut — the window holds nothing of the file beyond its cells", async () => {
    const space = await newSpace();
    const b = await parsed(space, BOOK, space.eur);
    const w = (await table(space, b, "?from=300&rows=5")).json() as Win;
    expect(w.rows.find((r) => r.row === 303)!.cells[2]).toBe("Платіж …4821");
    const long = w.rows.find((r) => r.row === 304)!.cells[2]!;
    expect(long.length).toBe(201);
    expect(long.endsWith("…")).toBe(true);
    expect(JSON.stringify(w)).not.toContain(OTHER_IBAN);
  });

  it("IMP-09@poc FR 2: reading changes nothing — the same window twice is the same, and the batch is as it was", async () => {
    const space = await newSpace();
    const b = await parsed(space, BOOK, space.eur);
    const one = (await table(space, b, "?rows=20")).body;
    expect((await table(space, b, "?rows=20")).body).toBe(one);
    const batch = await call(space, "GET", `/v1/import/batches/${b.batchId}`);
    expect(batch.json()).toMatchObject({ state: "needs-review", version: 5 });
  });

  it("IMP-09@poc FR 2: another space, a scoped member and a file not of the batch — «not found»; an unparsed file — 409 without a value", async () => {
    const space = await newSpace();
    const stranger = await newSpace();
    const b = await parsed(space, BOOK, space.eur);
    expect((await table(stranger, b)).statusCode).toBe(404);
    expect((await call(space, "GET", fileUrl(b, "review/table"), undefined, true)).statusCode).toBe(404);
    expect((await table(space, { ...b, fileId: randomUUID() })).statusCode).toBe(404);
    const pending = await batchWith(space, [{ name: "berezen.xlsx", bytes: BOOK }]);
    await call(space, "POST", `/v1/import/batches/${pending.batchId}/parse`, {});
    const res = await table(space, { batchId: pending.batchId, fileId: pending.fileIds[0]! });
    expect(res.statusCode).toBe(409);
    expect(leakText(res.body)).not.toContain("Покупка");
  });

  it("IMP-09@poc EC2: an unknown sheet is «Частину таблиці не знайдено» — 404", async () => {
    const space = await newSpace();
    const b = await parsed(space, BOOK, space.eur);
    expect((await table(space, b, "?sheet=Немає")).statusCode).toBe(404);
  });

  it("IMP-09@poc EC1: a text file has no server window — 404; its table comes from the original in the browser", async () => {
    const space = await newSpace();
    const b = await parsed(
      space,
      text(["Дата;Сума;Опис", "01.03.2026;10.00;Кава"]),
      space.eur,
      "berezen.csv",
    );
    expect((await table(space, b)).statusCode).toBe(404);
  });

  it("ENG-05@engine FR 6, IMP-08@poc FR 4: a short account number in a one-sheet workbook shows its last 4 through the route", async () => {
    const space = await newSpace();
    const number = ["26001", "234567"].join("");
    const rows = [1, 2, 3, 4].map((d) => [`0${d}.03.2026`, number, `${d}.50`, `Покупка ${d}`]);
    const book = oneSheet([["Дата", "Рахунок", "Сума", "Опис"], ...rows]);
    const res = await table(space, await parsed(space, book, space.eur));
    expect((res.json() as Win).rows[1]!.cells[1]).toBe("…4567");
    expect(leakText(res.body)).not.toContain(number);
  });
});
