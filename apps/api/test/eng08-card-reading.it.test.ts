import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mountApi } from "../src/api.ts";
import type { AccountDirectory, PostingAccount } from "../src/modules/accounts/index.ts";
import { createAuditLog, type AuditLog } from "../src/modules/audit/index.ts";
import { isolatedStatementParser } from "../src/modules/file-parsers/index.ts";
import { createFileStorage, linkKey, type FileStorage } from "../src/modules/file-storage/index.ts";
import { createSpaceKeys, type HouseholdSpaces, type SpaceKeys } from "../src/modules/household/index.ts";
import {
  createImportRecipesReader,
  createImportRecipesServices,
} from "../src/modules/import-recipes/index.ts";
import {
  createImportParsePorts,
  createImportSessionsServices,
  createImportSessionsWorkerQueue,
} from "../src/modules/import-sessions/index.ts";
import { localKeyManagement } from "../src/platform/adapters/kms/index.ts";
import { memoryObjectStorage } from "../src/platform/adapters/object-storage/index.ts";
import { buildServer } from "../src/platform/process/server.ts";
import { createWorker } from "../src/platform/queue/index.ts";
import { fakeFlags, principalHeader, testAuthenticate } from "./http.ts";
import { createBatchBeside } from "./legacy-batches.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";

/**
 * ENG-08@engine FR 2 and ENG-06@engine FR 8: what the confirmation card is shown from, on a real PostgreSQL
 * through the real API, the real isolated workers and the space's real key. The flag is the test's port. Every file
 * here is invented.
 */
const WEB = "http://localhost:5173";
const now = Date.parse("2026-12-27T10:00:00Z");
const clock = { now: () => now };

let db: RealModulesDatabase;
let spaces: HouseholdSpaces;
let audit: AuditLog;
let files: FileStorage;
let keys: SpaceKeys;
let app: ReturnType<typeof buildServer>;
/** ENG-07@engine FR 12: the balance the app has before the file's first operation (accounts' port is faked). */
const APP_START = "73519.00";
const accountsOf = new Map<string, PostingAccount>();
const accounts: Pick<AccountDirectory, "postingAccount"> = {
  postingAccount: async (householdId, accountId) => accountsOf.get(`${householdId}/${accountId}`) ?? null,
};
const parser = isolatedStatementParser();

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

type Who = { readonly role?: "owner" | "admin" | "editor" | "viewer"; readonly scoped?: boolean };

function call(space: Space, method: "GET" | "POST", url: string, body?: unknown, who: Who = {}) {
  return app.inject({
    method,
    url,
    headers: {
      origin: WEB,
      ...principalHeader({ userId: space.accountId, householdId: space.householdId, ...who }),
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
    },
    ...(body !== undefined ? { payload: JSON.stringify(body) } : {}),
  });
}

const parseModules = () => ({
  files,
  keys,
  recipes: createImportRecipesReader(db.databases.for("import-recipes")),
  accounts,
  parser,
  newEngine: () => Promise.resolve(true),
  startBalances: { balanceBefore: () => Promise.resolve(APP_START) },
  readEngine: (...[bytes, input, answers]: Parameters<NonNullable<EnginePort>>) =>
    parser.readEngine(() => Promise.resolve(bytes), input, answers),
  readBoth: (...[bytes, statement, input, answers]: Parameters<NonNullable<BothPort>>) =>
    parser.readBoth(() => Promise.resolve(bytes), statement, input, answers),
});
type EnginePort = Parameters<typeof createImportParsePorts>[0]["readEngine"];
type BothPort = Parameters<typeof createImportParsePorts>[0]["readBoth"];

async function work(householdId: string): Promise<void> {
  const worker = createWorker({
    queues: [
      createImportSessionsWorkerQueue(db.databases.for("import-sessions"), audit, {
        modules: parseModules(),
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

interface Batch {
  readonly batchId: string;
  readonly fileId: string;
}

async function parsed(space: Space, csv: string): Promise<Batch> {
  const created = await createBatchBeside(db.owner, space, () =>
    call(space, "POST", "/v1/import/batches", {}),
  );
  expect(created.statusCode, created.body).toBe(201);
  const batchId = created.json().id as string;
  const boundary = `ws-${randomUUID()}`;
  const res = await app.inject({
    method: "POST",
    url: `/v1/import/batches/${batchId}/files`,
    headers: {
      origin: WEB,
      ...principalHeader({ userId: space.accountId, householdId: space.householdId }),
      "content-type": `multipart/form-data; boundary=${boundary}`,
    },
    payload: Buffer.concat([
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="files"; filename="invented.csv"\r\nContent-Type: text/csv\r\n\r\n`,
      ),
      Buffer.from(csv),
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]),
  });
  expect(res.statusCode, res.body).toBe(201);
  const fileId = (res.json().files as { id: string }[])[0]!.id;
  const parse = await call(space, "POST", `/v1/import/batches/${batchId}/parse`, {
    files: [{ fileId, accountId: space.eur }],
  });
  expect(parse.statusCode, parse.body).toBe(200);
  await work(space.householdId);
  return { batchId, fileId };
}

const reading = (b: Batch) => `/v1/import/batches/${b.batchId}/files/${b.fileId}/reading`;
const answers = (b: Batch) => `${reading(b)}/answers`;

type Read = { record: number; date: string | null; amount: string | null; magnitude: string | null } | null;
interface Reading {
  readonly parseId: string;
  readonly open: {
    readonly field: string;
    readonly blocks: boolean;
    readonly example: number | null;
    readonly variants: { answers: unknown; reads?: Read[] }[];
  }[];
  readonly tables: {
    readonly firstRecord: number;
    readonly rows: number;
    readonly columns: { header: string | null; role: string | null }[];
  }[];
  readonly lines: { record: number; row: number; text: string | null }[];
}

async function shown(space: Space, b: Batch): Promise<Reading> {
  const res = await call(space, "GET", reading(b));
  expect(res.statusCode, res.body).toBe(200);
  return res.json().reading as Reading;
}

async function refusals(space: Space, b: Batch): Promise<string[]> {
  const res = await call(space, "GET", `/v1/import/batches/${b.batchId}/readiness`);
  expect(res.statusCode, res.body).toBe(200);
  return (res.json().refusals as { code: string }[]).map((r) => r.code);
}

/** `rows` are `date;description;amount`, one a line. */
const csv = (...rows: string[]) => ["Date;Description;Amount", ...rows, ""].join("\r\n");
const AMBIGUOUS = csv("03.04.2026;Secretshop;-10.00", "05.04.2026;B;-5.00", "07.04.2026;C;100.00");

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
          parse: {
            recipes: createImportRecipesReader(db.databases.for("import-recipes")),
            accounts,
            keys,
            reparse: createImportParsePorts(parseModules()),
          },
        }),
        importRecipes: createImportRecipesServices({ keys, audit, clock, newId: randomUUID, accounts }),
        allowedOrigins: new Set([WEB]),
      }),
  });
  await app.ready();
});

afterAll(async () => {
  await app?.close();
  await db?.close();
});

describe("ENG-08@engine FR 2: what the card is shown from", () => {
  it("ENG-08@engine FR2: each example row comes with the review's row number and its words, reads are exact decimal texts, and the table says how many rows it has", async () => {
    const space = await newSpace();
    const b = await parsed(space, AMBIGUOUS);
    const view = await shown(space, b);
    const date = view.open.find((o) => o.field === "date-order")!;
    const line = view.lines.find((l) => l.record === date.example)!;
    const review = await call(space, "GET", `/v1/import/batches/${b.batchId}/files/${b.fileId}/review/rows`);
    const items = review.json().items as { row: number }[];
    expect(items.map((item) => item.row)).toContain(line.row);
    expect(line.text).toBe("Secretshop");
    const read = date.variants[0]!.reads![0]!;
    expect(read.record).toBe(date.example);
    expect(read.date).toMatch(/^2026-0[34]-0[34]$/);
    expect(read.magnitude).toBe("10");
    expect(typeof read.amount).toBe("string");
    expect(view.tables.map((t) => t.rows)).toEqual([3]);
  });

  it("ENG-08@engine AC3: readings with the same operations ask nothing", async () => {
    const space = await newSpace();
    const b = await parsed(space, csv("04.04.2026;A;-10.00", "05.05.2026;B;-5.00"));
    expect((await shown(space, b)).open.map((o) => o.field)).not.toContain("date-order");
  });

  it("ENG-08@engine AC5: the date order unanswered — the batch cannot be applied", async () => {
    const space = await newSpace();
    const b = await parsed(space, AMBIGUOUS);
    const view = await shown(space, b);
    const date = view.open.find((o) => o.field === "date-order")!;
    expect(date.blocks).toBe(true);
    expect(await refusals(space, b)).toContain("engine-fields");
  });

  it("ENG-08@engine AC6: two columns fit the amount — it is a blocking open field with several readings", async () => {
    const space = await newSpace();
    const b = await parsed(
      space,
      "Date;Description;Amount;Charged\r\n21.04.2026;A;-10.00;-12.00\r\n23.04.2026;B;-5.00;-7.00\r\n",
    );
    const amount = (await shown(space, b)).open.find((o) => o.field === "amount")!;
    expect(amount.blocks).toBe(true);
    const read = new Set(amount.variants.map((v) => v.reads![0]!.magnitude));
    expect([...read].sort()).toEqual(["10", "12"]);
    expect(await refusals(space, b)).toContain("engine-fields");
  });
});

describe("ENG-06@engine FR 8: the columns of a reading", () => {
  it("ENG-06@engine FR 8: a column of branch codes has no role, and every other column says its role", async () => {
    const space = await newSpace();
    const b = await parsed(
      space,
      "Date;Branch code;Description;Amount;Balance\r\n21.04.2026;0412;A;-10.00;90.00\r\n23.04.2026;0877;B;-5.00;85.00\r\n25.04.2026;0412;C;40.00;125.00\r\n",
    );
    const before = await shown(space, b);
    const amount = before.open.find((o) => o.field === "amount");
    if (amount) {
      const set = amount.variants[0]!.answers;
      const res = await call(space, "POST", answers(b), { parseId: before.parseId, set });
      expect(res.statusCode, res.body).toBe(200);
    }
    const [table] = (await shown(space, b)).tables;
    const column = (header: string) => table!.columns.find((c) => c.header === header)!;
    expect([null, "unused"]).toContain(column("Branch code").role);
    for (const header of ["Date", "Description", "Amount"]) {
      expect(column(header).role).not.toBeNull();
    }
  });
});

describe("ENG-06@engine FR 7: the basis of each column's role", () => {
  it("ENG-06@engine AC4: the reading says each role's basis through the API — by the numbers, by the look, and «person» after an answer — and nothing else of the rule", async () => {
    const space = await newSpace();
    const b = await parsed(
      space,
      "Date;Branch code;Description;Amount;Balance\r\n21.04.2026;0412;A;-10.00;90.00\r\n23.04.2026;0877;B;-5.00;85.00\r\n25.04.2026;0412;C;40.00;125.00\r\n26.04.2026;0877;D;-1.00;124.00\r\n27.04.2026;0412;E;-2.00;122.00\r\n28.04.2026;0877;F;-3.00;119.00\r\n29.04.2026;0412;G;-4.00;115.00\r\n",
    );
    const columnsOf = async () => {
      const [table] = (await shown(space, b)).tables;
      return new Map(table!.columns.map((c) => [c.header, c]));
    };
    const read = await columnsOf();
    expect(read.get("Amount")).toEqual({
      column: 3,
      header: "Amount",
      role: "amount",
      basis: "proof",
      because: "balance-chain",
    });
    expect(read.get("Date")).toMatchObject({ role: "date", basis: "proof", because: "cell-shape" });
    expect(read.get("Description")).toMatchObject({ role: "description", basis: "strong" });
    const before = await shown(space, b);
    const roles = { amount: 3, balance: 4 };
    const res = await call(space, "POST", answers(b), {
      parseId: before.parseId,
      set: { tables: { [(await shown(space, b)).tables[0]!.firstRecord]: { roles } } },
    });
    expect(res.statusCode, res.body).toBe(200);
    expect((await columnsOf()).get("Amount")).toMatchObject({
      role: "amount",
      basis: "person",
      because: "person-answer",
    });
  });
});

describe("the answer on a long file (timing is told, not asserted: no item is covered here)", () => {
  it("5000 rows with an unproven date order are read again with the answer through the API", async () => {
    const space = await newSpace();
    const rows = Array.from({ length: 5000 }, (_, i) =>
      i % 2 ? `05.04.2026;Shop ${i};-5.00` : `03.04.2026;Shop ${i};-10.00`,
    );
    const b = await parsed(space, csv(...rows));
    const before = await shown(space, b);
    const date = before.open.find((o) => o.field === "date-order")!;
    const started = performance.now();
    const res = await call(space, "POST", answers(b), {
      parseId: before.parseId,
      set: date.variants[0]!.answers,
    });
    const took = performance.now() - started;
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().rowsAfter).toBe(5000);
    expect((await shown(space, b)).open.map((o) => o.field)).not.toContain("date-order");
    // The 2 s of AC 1 is asserted on the engine's re-read (read-engine-file.test.ts); the whole request, with the
    // duplicates and the database, is only told here.
    process.stdout.write(`ENG-08: the answer on 5000 rows took ${Math.round(took)} ms\n`);
  }, 60_000);
});

/** Days past the twelfth and numbers that read two ways: only the number is in question. */
const THREE_DIGITS = csv("23.04.2026;A;-1.234", "24.04.2026;B;-2.500", "25.04.2026;C;4.125");

type After = { amount: string | null; date: string | null };
const answered = async (space: Space, b: Batch, view: Reading, set: unknown): Promise<After[]> => {
  const res = await call(space, "POST", answers(b), { parseId: view.parseId, set });
  expect(res.statusCode, res.body).toBe(200);
  return (res.json().changes as { after: After }[]).map((c) => c.after);
};

describe("IMP-05@engine, IMP-08@engine: the questions of a file", () => {
  it("IMP-05@engine AC6: numbers like «1.234» with nothing to prove them are asked with one row in both readings, and the chosen one reads the whole column", async () => {
    const space = await newSpace();
    const b = await parsed(space, THREE_DIGITS);
    const view = await shown(space, b);
    const number = view.open.find((o) => o.field === "number")!;
    const amount = view.open.find((o) => o.field === "amount")!;
    // One list of row readings for both: the card asks it once.
    expect(amount.variants.map((v) => v.answers)).toEqual(number.variants.map((v) => v.answers));
    const sums = number.variants.map((v) => v.reads![0]!.magnitude);
    expect([...new Set(sums)].sort()).toEqual(["1.234", "1234"]);
    const thousands = number.variants.find((v) => v.reads![0]!.amount === "-1234")!;
    const after = await answered(space, b, view, thousands.answers);
    expect(after.map((r) => r.amount)).toEqual(["-1234", "-2500", "4125"]);
    expect((await shown(space, b)).open).toEqual([]);
  });

  it("IMP-05@engine AC8: a column of dates with no day past the twelfth is one question of the day and month, on one row", async () => {
    const space = await newSpace();
    const view = await shown(space, await parsed(space, AMBIGUOUS));
    expect(view.open.filter((o) => o.field === "date-order")).toHaveLength(1);
    const date = view.open.find((o) => o.field === "date-order")!;
    expect(date.example).not.toBeNull();
    expect(new Set(date.variants.map((v) => v.reads![0]!.record))).toEqual(new Set([date.example]));
  });

  it("IMP-08@engine: the direction the person chose is the direction of every row", async () => {
    const space = await newSpace();
    const b = await parsed(space, csv("23.04.2026;A;12.50", "24.04.2026;B;3.00", "25.04.2026;C;4.00"));
    const view = await shown(space, b);
    // The engine names the field by the sum: its two readings differ only in the direction.
    const [direction] = view.open;
    expect(view.open).toHaveLength(1);
    const spent = direction!.variants.find((v) => v.reads![0]!.amount!.startsWith("-"))!;
    const after = await answered(space, b, view, spent.answers);
    expect(after.map((r) => r.amount)).toEqual(["-12.5", "-3", "-4"]);
  });
});
