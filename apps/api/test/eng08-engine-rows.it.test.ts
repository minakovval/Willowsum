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
import { leakText } from "./leak-text.ts";
import { createBatchBeside } from "./legacy-batches.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";

/**
 * ENG-08@engine FR 10, FR 11: the rows of a reading and the parse a person's confirmation is of, on a real PostgreSQL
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
/** The port `newEngine`, on unless a test turns it off. */
let on = true;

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
  newEngine: () => Promise.resolve(on),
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
  await answerOpen(space, { batchId, fileId });
  return { batchId, fileId };
}

/** Every field that holds the file is answered by the first variant offered, as a person would. */
async function answerOpen(space: Space, b: Batch): Promise<void> {
  for (let i = 0; i < 6; i++) {
    const got = (await call(space, "GET", reading(b))).json() as {
      reading: { parseId: string; open: { blocks: boolean; variants: { answers: unknown }[] }[] } | null;
    };
    const set = got.reading?.open.find((open) => open.blocks)?.variants[0]?.answers;
    if (!set) return;
    const res = await call(space, "POST", `${reading(b)}/answers`, { parseId: got.reading!.parseId, set });
    expect(res.statusCode, res.body).toBe(200);
    await work(space.householdId);
  }
}

const base = (b: Batch) => `/v1/import/batches/${b.batchId}`;
const reading = (b: Batch) => `${base(b)}/files/${b.fileId}/reading`;

interface Row {
  record: number;
  row: number | null;
  class: string;
  reason: string | null;
  text: string | null;
  date: string | null;
  amount: string | null;
  balance: string | null;
}
interface Page {
  parseId: string | null;
  items: Row[];
  nextCursor: string | null;
}

async function page(space: Space, b: Batch, query: string, who: Who = {}) {
  const res = await call(space, "GET", `${reading(b)}/rows?${query}`, undefined, who);
  return { status: res.statusCode, body: res.body, ...(res.json() as Page & { code?: string }) };
}

const counts = async (space: Space, b: Batch) =>
  (await call(space, "GET", reading(b))).json().reading.counts as {
    operations: number;
    skipped: { class: string; count: number }[];
  };

const decide = (space: Space, b: Batch, decision: Record<string, unknown>) =>
  call(space, "POST", `${base(b)}/decisions`, { decisions: [{ fileId: b.fileId, ...decision }] });

const CARD = "4111111111111111";
const IBAN = "DE89370400440532013000";
const FILE = [
  "Date;Description;Amount;Balance",
  `13.04.2026;Card ${CARD};-10.00;90.00`,
  `15.04.2026;To ${IBAN};-5.00;85.00`,
  "17.04.2026;C;40.00;125.00",
  "18.04.2026;D;-0.50;124.50",
  `soon;Unread ${CARD};-7.00;`,
  ";Total;24.50;",
  ";Total;24.50;",
  ";Closing balance;;124.50",
  "",
].join("\r\n");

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

describe("ENG-08@engine FR 11: the rows of a reading", () => {
  it("ENG-08@engine FR11: pages give every row once, in file order, as many as the reading counts", async () => {
    const space = await newSpace();
    const b = await parsed(space, FILE);
    const told = await counts(space, b);
    const all: Row[] = [];
    for (const view of ["operations", "skipped"]) {
      let cursor: string | null = null;
      const seen: Row[] = [];
      do {
        const got: Awaited<ReturnType<typeof page>> = await page(
          space,
          b,
          `view=${view}&limit=2${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`,
        );
        expect(got.status, got.body).toBe(200);
        expect(got.items.length).toBeLessThanOrEqual(2);
        seen.push(...got.items);
        cursor = got.nextCursor;
      } while (cursor);
      expect(seen.map((r) => r.record)).toEqual(seen.map((r) => r.record).sort((x, y) => x - y));
      expect(seen).toHaveLength(
        view === "operations" ? told.operations : told.skipped.reduce((n, c) => n + c.count, 0),
      );
      all.push(...seen);
    }
    expect(new Set(all.map((r) => r.record)).size).toBe(all.length);
    const operations = all.filter((r) => r.reason === null);
    expect(operations.map((r) => [r.date, r.amount])).toEqual([
      ["2026-04-13", "-10"],
      ["2026-04-15", "-5"],
      ["2026-04-17", "40"],
      ["2026-04-18", "-0.5"],
    ]);
    // Filtered by a class, the page holds that class alone, as many as counted.
    for (const { class: kind, count } of told.skipped) {
      const got = await page(space, b, `view=skipped&class=${kind}`);
      expect(got.items.map((r) => r.class)).toEqual(Array.from({ length: count }, () => kind));
    }
  });

  it("ENG-08@engine FR11: a card number and an IBAN keep 4 characters, and no digest is in the answer", async () => {
    const space = await newSpace();
    const b = await parsed(space, FILE);
    for (const view of ["operations", "skipped"]) {
      const got = await page(space, b, `view=${view}`);
      expect(leakText(got.body)).not.toContain(CARD);
      expect(leakText(got.body)).not.toContain(IBAN);
      expect(leakText(got.body)).not.toContain("cells");
      expect(got.items.some((r) => r.text?.includes("…1111"))).toBe(true);
    }
  });

  it("ENG-08@engine FR11: another household gets 404, a viewer 403, a scoped member nothing", async () => {
    const space = await newSpace();
    const b = await parsed(space, FILE);
    const other = await newSpace();
    expect((await page(other, b, "view=skipped")).status).toBe(404);
    expect((await page(space, b, "view=skipped", { role: "viewer" })).status).toBe(403);
    // A scoped member is refused before the batch is read (the platform's permission or «not found»).
    expect([403, 404]).toContain(
      (await page(space, b, "view=skipped", { role: "editor", scoped: true })).status,
    );
    expect((await page(space, b, "view=skipped", { role: "editor" })).status).toBe(200);
    expect((await page(space, b, "view=skipped", { role: "admin" })).status).toBe(200);
  });

  it("ENG-08@engine FR11: with the port off there is nothing, as for the reading", async () => {
    const space = await newSpace();
    const b = await parsed(space, FILE);
    on = false;
    try {
      expect(await page(space, b, "view=skipped")).toMatchObject({
        status: 200,
        parseId: null,
        items: [],
        nextCursor: null,
      });
    } finally {
      on = true;
    }
  });

  it("ENG-08@engine FR10: a cursor of another parse of the file is 409", async () => {
    const space = await newSpace();
    const b = await parsed(space, FILE);
    const first = await page(space, b, "view=operations&limit=1");
    await call(space, "POST", `${base(b)}/parse`, { files: [{ fileId: b.fileId }] });
    await work(space.householdId);
    const stale = await page(space, b, `view=operations&cursor=${encodeURIComponent(first.nextCursor!)}`);
    expect([stale.status, stale.code]).toEqual([409, "BATCH_STATE_CONFLICT"]);
    expect((await page(space, b, "view=operations")).parseId).not.toBe(first.parseId);
  });
});

describe("ENG-08@engine FR 10: what the person confirms is the reading they looked at", () => {
  it.each([
    ["rows-reviewed", { kind: "rows-reviewed" }, FILE],
    [
      "the balance choice",
      { kind: "balance", choice: "keep" },
      "Date;Description;Amount;Balance\r\n13.04.2026;A;-10.00;90.00\r\n15.04.2026;B;-5.00;85.00\r\n17.04.2026;C;40.00;126.00\r\n",
    ],
  ])("ENG-08@engine FR10: %s of another parse is 409 and nothing is stored", async (_, decision, csvText) => {
    const space = await newSpace();
    const b = await parsed(space, csvText);
    const { parseId } = await page(space, b, "view=operations");
    const stale = await decide(space, b, { ...decision, parseId: randomUUID() });
    expect([stale.statusCode, stale.json().code], stale.body).toEqual([409, "BATCH_STATE_CONFLICT"]);
    expect((await call(space, "GET", `${base(b)}/decisions`)).json().decisions).toEqual([]);
    const held = await decide(space, b, { ...decision, parseId });
    expect(held.statusCode, held.body).toBe(200);
    expect(leakText(held.body)).not.toContain("parseId");
    // ENG-08@engine FR 10: a decision that does not say which reading it was made on is refused.
    const plain = await decide(space, b, decision);
    expect([plain.statusCode, plain.json().code], plain.body).toEqual([422, "IMPORT_DECISION_INVALID"]);
  });
});
