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
import { leakText } from "./leak-text.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";
import { testParts, testServer } from "./test-server.ts";

/**
 * The server part of the pane «оригінал» of the wizard's step «Перевірка розпізнавання» (IMP-08@poc FR 4, AC2, AC15) on
 * a real PostgreSQL through the real API and the real parse worker: a page of the original's cells, the row numbers of
 * the review, an IBAN masked, no bytes of the file. Another space and a scoped member are «not found». Synthetic data
 * only; the clock is the test's.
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

/** 60 rows: two pages of the original (50 a page); one row has an IBAN, direction characters, one a long text. */
const LONG = "Довгий опис ".repeat(30);
const BIG = text([
  "Дата;Сума;Опис",
  ...Array.from(
    { length: 58 },
    (_, i) => `${String((i % 28) + 1).padStart(2, "0")}.03.2026;${(i + 1).toFixed(2)};Покупка ${i + 1}`,
  ),
  `15.03.2026;5.00;Платіж ${OTHER_IBAN}`,
  `16.03.2026;6.00;Зі\u200f\u202eмінено ${LONG}`,
]);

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

interface Page {
  page: number;
  pages: number;
  lines: number;
  headerRow: number | null;
  columns: number;
  width: number;
  rows: { row: number; cells: string[] }[];
}

const original = (space: Space, b: { batchId: string; fileId: string }, query = "") =>
  call(space, "GET", fileUrl(b, `review/original${query}`));

describe("IMP-08@poc FR 4: the original of the file for the pane", () => {
  it("IMP-08@poc FR 4, AC15: the original comes as pages of cells — the header at row 1, 50 rows a page, «1 / N»; the next page goes on from the row after", async () => {
    const space = await newSpace();
    const b = await parsed(space, BIG, space.eur);
    const first = (await original(space, b)).json() as Page;
    expect(first).toMatchObject({ page: 1, pages: 2, lines: 61, headerRow: 1, columns: 3, width: 3 });
    expect(first.rows).toHaveLength(50);
    expect(first.rows[0]).toEqual({ row: 1, cells: ["Дата", "Сума", "Опис"] });
    expect(first.rows[1]).toEqual({ row: 2, cells: ["01.03.2026", "1.00", "Покупка 1"] });
    const second = (await original(space, b, "?page=2")).json() as Page;
    expect(second).toMatchObject({ page: 2, pages: 2 });
    expect(second.rows.map((r) => r.row)).toEqual(Array.from({ length: 11 }, (_, i) => 51 + i));
    expect((await original(space, b, "?page=3")).json().rows).toEqual([]);
  });

  it("IMP-08@poc AC2: a row of the review is the same row of the original — the number is the file's own, so a row chosen on the right is found on the left", async () => {
    const space = await newSpace();
    const b = await parsed(space, BIG, space.eur);
    const reviewed = (await call(space, "GET", fileUrl(b, "review/rows?limit=100"))).json().items as {
      row: number;
    }[];
    const page = (await original(space, b, "?page=2")).json() as Page;
    const last = reviewed.at(-1)!.row;
    expect(page.rows.find((r) => r.row === last)?.cells[0]).toBe("16.03.2026");
    expect(reviewed[0]!.row).toBe(2);
  });

  it("IMP-08@poc FR 4: an IBAN keeps its last 4 characters, direction marks are blanks, a long cell is cut — the page holds no byte of the file beyond its cells", async () => {
    const space = await newSpace();
    const b = await parsed(space, BIG, space.eur);
    const page = (await original(space, b, "?page=2")).json() as Page;
    const [iban, odd] = page.rows.slice(-2);
    expect(iban!.cells[2]).toBe("Платіж …4821");
    expect(odd!.cells[2]!.startsWith("Зі  мінено Довгий опис")).toBe(true);
    expect(odd!.cells[2]!.length).toBeLessThanOrEqual(121);
    expect(odd!.cells[2]!.endsWith("…")).toBe(true);
    const whole = JSON.stringify(page);
    expect(whole).not.toContain(OTHER_IBAN);
    expect([...whole].some((ch) => ch.codePointAt(0)! <= 0x1f || (ch >= "\u202a" && ch <= "\u202e"))).toBe(
      false,
    );
  });

  it("IMP-08@poc FR 4: another space, a scoped member and a file not of the batch — «not found»; an unparsed file — 409 without a value; a bad page — 400", async () => {
    const space = await newSpace();
    const stranger = await newSpace();
    const b = await parsed(space, BIG, space.eur);
    expect((await original(stranger, b)).statusCode).toBe(404);
    expect((await call(space, "GET", fileUrl(b, "review/original"), undefined, true)).statusCode).toBe(404);
    expect((await original(space, { ...b, fileId: randomUUID() })).statusCode).toBe(404);
    expect((await original(space, b, "?page=0")).statusCode).toBe(400);
    const pending = await batchWith(space, [{ name: "berezen.csv", bytes: BIG }]);
    await call(space, "POST", `/v1/import/batches/${pending.batchId}/parse`, {});
    const res = await original(space, { batchId: pending.batchId, fileId: pending.fileIds[0]! });
    expect(res.statusCode).toBe(409);
    expect(leakText(res.body)).not.toContain("Покупка");
  });

  it("ENG-05@engine FR 6, IMP-08@poc FR 4: a short account number in the account column shows its last 4 through the route", async () => {
    const space = await newSpace();
    const number = ["26001", "234567"].join("");
    const rows = [1, 2, 3, 4].map((d) => `0${d}.03.2026;${number};${d}.50;Покупка ${d}`);
    const b = await parsed(space, text(["Дата;Рахунок;Сума;Опис", ...rows]), space.eur);
    const res = await original(space, b);
    expect((res.json() as Page).rows[1]!.cells[1]).toBe("…4567");
    expect(leakText(res.body)).not.toContain(number);
  });
});
