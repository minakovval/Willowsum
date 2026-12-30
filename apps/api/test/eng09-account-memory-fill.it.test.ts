import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mountApi } from "../src/api.ts";
import type { AccountDirectory, PostingAccount } from "../src/modules/accounts/index.ts";
import { createAuditLog, type AuditLog } from "../src/modules/audit/index.ts";
import { isolatedStatementParser } from "../src/modules/file-parsers/index.ts";
import { createFileStorage, linkKey, type FileStorage } from "../src/modules/file-storage/index.ts";
import { createSpaceKeys, type HouseholdSpaces, type SpaceKeys } from "../src/modules/household/index.ts";
import {
  createImportRecipesAccountMemory,
  createImportRecipesReader,
  type ImportRecipesAccountMemory,
} from "../src/modules/import-recipes/index.ts";
import {
  createImportParsePorts,
  createImportSessionsServices,
  createImportSessionsWorkerQueue,
  type RememberedTable,
} from "../src/modules/import-sessions/index.ts";
import { parsePurpose } from "../src/modules/import-sessions/application/parse.ts";
import { createLedger } from "../src/modules/ledger/index.ts";
import { createImportCandidates, createImportedTransactions } from "../src/modules/transactions/index.ts";
import { localKeyManagement } from "../src/platform/adapters/kms/index.ts";
import { memoryObjectStorage } from "../src/platform/adapters/object-storage/index.ts";
import { buildServer } from "../src/platform/process/server.ts";
import { createWorker } from "../src/platform/queue/index.ts";
import { fakeFlags, principalHeader, testAuthenticate } from "./http.ts";
import { createBatchBeside } from "./legacy-batches.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";

/**
 * ENG-09: account memory written by «Застосувати» and offered for the open fields of a later file, on a real PostgreSQL
 * through the real API, workers and key. The engine's flag is the test's port. Every file here is invented.
 */
const WEB = "http://localhost:5173";
const now = Date.parse("2026-12-28T10:00:00Z");
const clock = { now: () => now };

let db: RealModulesDatabase;
let spaces: HouseholdSpaces;
let audit: AuditLog;
let files: FileStorage;
let keys: SpaceKeys;
let memory: ImportRecipesAccountMemory;
let app: ReturnType<typeof buildServer>;
/** The port of the new engine's flag, and whether the parse is wired to account memory at all. */
let on = true;
let wired = true;
const searches: string[] = [];
/** The accounts whose operations were read to be compared with hints. */
const compared: string[] = [];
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

function addAccount(householdId: string): string {
  const id = randomUUID();
  accountsOf.set(`${householdId}/${id}`, {
    accountId: id,
    kind: "current",
    status: "active",
    subaccounts: [{ subaccountId: randomUUID(), currency: "EUR", ledgerAccountId: randomUUID() }],
  });
  return id;
}

async function newSpace(): Promise<Space> {
  const accountId = randomUUID();
  const { householdId } = await spaces.ensureFirstSpace({ accountId, displayName: "Олена Синтетична" });
  return { accountId, householdId, eur: addAccount(householdId) };
}

const call = (space: Space, method: "GET" | "POST", url: string, body?: unknown) =>
  app.inject({
    method,
    url,
    headers: {
      origin: WEB,
      ...principalHeader({ userId: space.accountId, householdId: space.householdId }),
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
    },
    ...(body !== undefined ? { payload: JSON.stringify(body) } : {}),
  });

type EnginePort = NonNullable<Parameters<typeof createImportParsePorts>[0]["readEngine"]>;
type BothPort = NonNullable<Parameters<typeof createImportParsePorts>[0]["readBoth"]>;

const parseModules = () => ({
  files,
  keys,
  recipes: createImportRecipesReader(db.databases.for("import-recipes")),
  accounts,
  parser,
  newEngine: () => Promise.resolve(on),
  ...(wired
    ? {
        accountOperations: {
          page: (...[householdId, query]: Parameters<ReturnType<typeof createImportCandidates>["page"]>) => {
            compared.push(query.accountId);
            return createImportCandidates(db.databases.for("transactions")).page(householdId, query);
          },
        },
        accountMemory: {
          find: (...[householdId, accountId, table]: Parameters<ImportRecipesAccountMemory["find"]>) => {
            searches.push(accountId);
            return memory.find(householdId, accountId, table);
          },
        },
      }
    : {}),
  readEngine: (...[bytes, input, answers]: Parameters<EnginePort>) =>
    parser.readEngine(() => Promise.resolve(bytes), input, answers),
  readBoth: (...[bytes, statement, input, answers]: Parameters<BothPort>) =>
    parser.readBoth(() => Promise.resolve(bytes), statement, input, answers),
});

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

/** Dates that read two ways, so the order is asked; `state` adds a column of words no engine knows. */
const csv = (header: string, rows: readonly string[]) => Buffer.from([header, ...rows, ""].join("\r\n"));
const FIRST = csv("Date;Description;Amount", [
  "03.04.2026;Secretshop;-10.00",
  "05.04.2026;B;-5.00",
  "07.04.2026;C;100.00",
]);
const SECOND = csv("Date;Description;Amount", [
  "02.05.2026;D;-11.00",
  "04.05.2026;E;-6.00",
  "06.05.2026;F;90.00",
]);

interface Batch {
  readonly batchId: string;
  readonly fileId: string;
}

async function parsed(space: Space, bytes: Buffer, account = space.eur): Promise<Batch> {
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
      bytes,
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]),
  });
  expect(res.statusCode, res.body).toBe(201);
  const fileId = (res.json().files as { id: string }[])[0]!.id;
  const parse = await call(space, "POST", `/v1/import/batches/${batchId}/parse`, {
    files: [{ fileId, accountId: account }],
  });
  expect(parse.statusCode, parse.body).toBe(200);
  await work(space.householdId);
  return { batchId, fileId };
}

const reading = (b: Batch) => `/v1/import/batches/${b.batchId}/files/${b.fileId}/reading`;

async function shown(space: Space, b: Batch) {
  const res = await call(space, "GET", reading(b));
  expect(res.statusCode, res.body).toBe(200);
  return res.json().reading as { parseId: string; open: { field: string; blocks: boolean }[] };
}

/** The sealed parse as stored, opened with the space's key. */
async function sealed(space: Space, b: Batch) {
  const { rows } = await db.owner.query<{ parse_id: string; rows_sealed: Buffer }>(
    `SELECT parse_id, rows_sealed FROM import_sessions.file_parses WHERE batch_file_id = $1`,
    [b.fileId],
  );
  const purpose = parsePurpose(b.fileId, rows[0]!.parse_id);
  const plain = (await keys.openBytes(space.householdId, purpose, rows[0]!.rows_sealed)).toString("utf8");
  return { plain, remembered: (JSON.parse(plain) as { remembered?: RememberedTable[] }).remembered };
}

async function answer(space: Space, b: Batch, set: unknown) {
  const { parseId } = await shown(space, b);
  const res = await call(space, "POST", `${reading(b)}/answers`, { parseId, set });
  expect(res.statusCode, res.body).toBe(200);
  return res.json() as { reopened: { table: number | null; field: string }[] };
}

const apply = (space: Space, b: Batch) => call(space, "POST", `/v1/import/batches/${b.batchId}/apply`);

const formats = async (space: Space) =>
  (
    await db.owner.query(`SELECT * FROM import_recipes.account_formats WHERE household_id = $1`, [
      space.householdId,
    ])
  ).rows.length;

/** The offered answers as one body of the ordinary answers call. */
function offered(remembered: readonly RememberedTable[] | undefined) {
  const tables: Record<string, Record<string, unknown>> = {};
  for (const { table, fields } of remembered ?? [])
    for (const { answers } of fields)
      for (const [key, value] of Object.entries(answers.tables?.[String(table)] ?? {})) {
        const into = (tables[String(table)] ??= {});
        into[key] = key === "states" ? [...((into[key] as unknown[]) ?? []), ...(value as unknown[])] : value;
      }
  return { tables };
}

/** The first file answered and applied: the account now has a memory of it. */
/** ENG-07@engine AC 16: these files print no balance, so the look is given before «Застосувати». */
async function look(space: Space, b: Batch) {
  const res = await call(space, "POST", `/v1/import/batches/${b.batchId}/decisions`, {
    decisions: [{ fileId: b.fileId, kind: "rows-reviewed", parseId: (await shown(space, b))!.parseId }],
  });
  expect(res.statusCode, res.body).toBe(200);
}

async function taught(space: Space, bytes: Buffer, set: unknown) {
  const b = await parsed(space, bytes);
  await answer(space, b, set);
  await look(space, b);
  const res = await apply(space, b);
  expect(res.statusCode, res.body).toBe(200);
}

const ANSWER = {
  tables: {
    "1": {
      dateOrder: "dmy",
      roles: { amount: 2, balance: null },
      direction: [{ field: "table", value: "as-marked" }],
    },
  },
};

beforeAll(async () => {
  db = await setupRealModules(6);
  spaces = householdSpaces(db);
  audit = createAuditLog(db.databases.for("audit"));
  keys = createSpaceKeys(db.databases.for("household"), audit, localKeyManagement());
  memory = createImportRecipesAccountMemory({
    db: db.databases.for("import-recipes"),
    keys,
    audit,
    clock,
    newId: randomUUID,
  });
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
          apply: {
            transactions: createImportedTransactions(db.databases.for("transactions"), {
              accounts,
              ledger: createLedger(db.databases.for("ledger")),
              audit,
              newId: randomUUID,
              now: clock.now,
            }),
            newEngine: () => Promise.resolve(on),
            accountMemory: memory,
          },
        }),
        allowedOrigins: new Set([WEB]),
      }),
  });
  await app.ready();
}, 120_000);

afterAll(async () => {
  await app?.close();
  await db?.close();
});

describe("ENG-09 account memory after «Застосувати»", () => {
  let space: Space;
  let second: Batch;

  it("ENG-09 requirement FR-1: the applied answers are remembered for the account", async () => {
    space = await newSpace();
    expect(await formats(space)).toBe(0);
    await taught(space, FIRST, ANSWER);
    expect(await formats(space)).toBe(1);
  });

  it("ENG-09 requirement AC-1 and FR-3: the next file's fields stay open and block, and the hint passes as an ordinary answer", async () => {
    second = await parsed(space, SECOND);
    const open = (await shown(space, second)).open.map((o) => o.field);
    expect(open).toContain("date-order");
    const { remembered } = await sealed(space, second);
    expect(remembered).toMatchObject([{ table: 1, number: 1, similarity: 1, changedColumns: [] }]);
    expect(remembered![0]!.fields.map((f) => f.field)).toContain("date-order");
    const blocked = await apply(space, second);
    expect(blocked.statusCode, blocked.body).toBeGreaterThanOrEqual(400);
  });

  it("ENG-09 requirement FR-5: forgetting the format after the parse changes nothing of the batch's hints", async () => {
    const before = (await sealed(space, second)).remembered!;
    await memory.forget(space.householdId, space.eur, space.accountId);
    expect(await formats(space)).toBe(0);
    // One field answered; the others' hints are still the batch's.
    const hinted = offered(before).tables["1"]!;
    await answer(space, second, { tables: { "1": { dateOrder: hinted["dateOrder"] } } });
    const after = (await sealed(space, second)).remembered;
    expect(after).toMatchObject([{ format: before[0]!.format, number: 1 }]);
    expect(after![0]!.fields.map((f) => f.field)).not.toContain("date-order");
  });

  it("ENG-09 requirement FR-3: the offered answers, sent as they are, settle the file and it is applied", async () => {
    const other = await newSpace();
    await taught(other, FIRST, ANSWER);
    const b = await parsed(other, SECOND);
    await answer(other, b, offered((await sealed(other, b)).remembered));
    expect((await shown(other, b)).open.filter((o) => o.blocks)).toEqual([]);
    await look(other, b);
    const res = await apply(other, b);
    expect(res.statusCode, res.body).toBe(200);
  });
});

type Offer = RememberedTable["fields"][number] & { readonly afterHints?: true };

/** The offers as the card is given them. */
async function card(space: Space, b: Batch) {
  const res = await call(space, "GET", reading(b));
  const served = (res.json().reading.remembered ?? []) as (Omit<RememberedTable, "fields"> & {
    fields: Offer[];
  })[];
  return { served, fields: served.flatMap((t) => t.fields), reading: res.json().reading };
}

describe("ENG-09 account memory asks for one confirmation", () => {
  it("ENG-09 requirement AC-1: the offers of one reading, sent in one call, read as two calls do", async () => {
    const space = await newSpace();
    await taught(space, FIRST, ANSWER);
    const [one, two] = [await parsed(space, SECOND), await parsed(space, SECOND)];

    const first = await card(space, one);
    expect(first.fields.some((f) => f.afterHints)).toBe(true);
    await answer(space, one, offered(first.served));

    const before = await card(space, two);
    const open = before.served.map((t) => ({ ...t, fields: t.fields.filter((f) => !f.afterHints) }));
    await answer(space, two, offered(open));
    const rest = await card(space, two);
    if (rest.fields.length > 0) await answer(space, two, offered(rest.served));

    const [once, twice] = [await card(space, one), await card(space, two)];
    expect(once.reading.open.filter((o: { blocks: boolean }) => o.blocks)).toEqual([]);
    expect(once.fields).toEqual([]);
    expect({ ...once.reading, parseId: null }).toEqual({ ...twice.reading, parseId: null });
  });

  /** The open offers of SECOND, and the sign that is offered before its field opens. */
  const DATE_AND_SUM = { dateOrder: "dmy", roles: { amount: 2, balance: null } };
  const sign = (value: string) => ({ direction: [{ field: "table", value }] });

  /** Two files of one space: what the reading says of each, and of what it kept. */
  async function pair(): Promise<{ space: Space; one: Batch; control: Batch }> {
    const space = await newSpace();
    await taught(space, FIRST, ANSWER);
    return { space, one: await parsed(space, SECOND), control: await parsed(space, SECOND) };
  }
  const told = async (space: Space, b: Batch) => {
    const { reading: view } = await card(space, b);
    const { engine } = JSON.parse((await sealed(space, b)).plain) as {
      engine: { tables: { operations: { date: string; amount: string | null }[] }[] };
    };
    return {
      view: { ...view, parseId: null },
      operations: engine.tables.flatMap((t) => t.operations.map(({ date, amount }) => [date, amount])),
      open: (view.open as { field: string }[]).map((o) => o.field),
    };
  };

  it("ENG-09 requirement AC-1: a hinted answer the engine does not take is told and its field stays open", async () => {
    const { space, one, control } = await pair();
    expect((await card(space, one)).fields.find((f) => f.afterHints)?.field).toBe("direction");
    // «in» is a word of a type or a row: the sign of the table is never offered it.
    const { reopened } = await answer(space, one, { tables: { "1": { ...DATE_AND_SUM, ...sign("in") } } });
    expect(reopened).toEqual([{ table: 1, field: "direction" }]);
    await answer(space, control, { tables: { "1": DATE_AND_SUM } });

    const after = await told(space, one);
    expect(after.open).toEqual(["direction"]);
    expect(after.operations).toEqual([
      ["2026-05-02", null],
      ["2026-05-04", null],
      ["2026-05-06", null],
    ]);
    expect(after).toEqual(await told(space, control));
    expect((await apply(space, one)).statusCode).toBe(409);
  });

  it("ENG-09 requirement AC-1: a hinted answer of a field that does not open is not kept", async () => {
    const { space, one, control } = await pair();
    // The person takes another column for the sum, one that holds no amounts: the sign is never asked of it.
    const other = { dateOrder: "dmy", roles: { amount: 1, balance: null } };
    const { reopened } = await answer(space, one, { tables: { "1": { ...other, ...sign("reversed") } } });
    expect(reopened).toHaveLength(2);
    expect(reopened).toEqual(
      expect.arrayContaining([
        { table: 1, field: "roles" },
        { table: 1, field: "direction" },
      ]),
    );
    await answer(space, control, { tables: { "1": other } });
    const after = await told(space, one);
    expect(after.open).toEqual(["amount"]);
    expect(after).toEqual(await told(space, control));

    // The sum answered: the sign is asked, the «reversed» sent before has not stayed.
    await answer(space, one, { tables: { "1": { roles: DATE_AND_SUM.roles } } });
    await answer(space, control, { tables: { "1": { roles: DATE_AND_SUM.roles } } });
    const next = await told(space, one);
    expect(next.open).toEqual(["direction"]);
    expect(next).toEqual(await told(space, control));
  });

  it("ENG-09 requirement AC-1: another date order with the hinted sign reads as the two asked in turn", async () => {
    const { space, one, control } = await pair();
    const changed = { ...DATE_AND_SUM, dateOrder: "mdy" };
    const all = { tables: { "1": { ...changed, ...sign("as-marked") } } };
    expect((await answer(space, one, all)).reopened).toEqual([]);
    await answer(space, control, { tables: { "1": changed } });
    expect((await told(space, control)).open).toEqual(["direction"]);
    await answer(space, control, { tables: { "1": sign("as-marked") } });
    const after = await told(space, one);
    expect(after.operations).toEqual([
      ["2026-02-05", "-11"],
      ["2026-04-05", "-6"],
      ["2026-06-05", "90"],
    ]);
    expect(after).toEqual(await told(space, control));
  });

  it("ENG-09 requirement FR-4: only the date column renamed — the amount stays filled", async () => {
    const space = await newSpace();
    await taught(space, FIRST, ANSWER);
    const renamed = csv("Booked;Description;Amount", ["02.05.2026;D;-11.00", "04.05.2026;E;-6.00"]);
    const b = await parsed(space, renamed);
    const { fields, served } = await card(space, b);
    expect(fields.find((f) => f.field === "date-order")).toMatchObject({ mark: "format-changed" });
    expect(fields.find((f) => f.field === "amount")).toMatchObject({
      answers: { tables: { "1": { roles: { amount: 2, balance: null } } } },
      mark: "as-previous",
    });
    await answer(space, b, offered(served));
    const left = (await shown(space, b)).open.filter((o) => o.blocks).map((o) => o.field);
    expect(left).toEqual(["date-order"]);
  });
});

describe("ENG-09 account memory on a changed file and another account", () => {
  it("ENG-09 requirement FR-4: a new «Balance» column is not confirmed as «no balance» with the sum", async () => {
    const space = await newSpace();
    await taught(space, FIRST, ANSWER);
    // The printed balance does not add up, so the engine names it in no variant of the sum.
    const rows = ["02.05.2026;D;-11.00;989.00", "04.05.2026;E;-6.00;700.00", "06.05.2026;F;90.00;1073.00"];
    const b = await parsed(space, csv("Date;Description;Amount;Balance", rows));
    const { fields } = await card(space, b);
    expect(fields.find((f) => f.field === "balance")).toMatchObject({ answers: {}, mark: "format-changed" });
    expect(fields.filter((f) => f.answers.tables?.["1"]?.roles)).toEqual([]);
  });

  it("ENG-09 requirement FR-4: a renamed amount column has no answer and says the format changed", async () => {
    const space = await newSpace();
    await taught(space, FIRST, ANSWER);
    const renamed = csv("Date;Description;Sum", ["02.05.2026;D;-11.00", "04.05.2026;E;-6.00"]);
    const b = await parsed(space, renamed);
    const { remembered } = await sealed(space, b);
    expect(remembered![0]!.changedColumns).toEqual([2]);
    const fields = remembered![0]!.fields;
    expect(fields.find((f) => f.field === "date-order")?.mark).toBe("as-previous");
    expect(fields.filter((f) => f.field === "amount")).toEqual([
      { field: "amount", answers: {}, mark: "format-changed" },
    ]);
  });

  it("ENG-09 requirement EC-2 and EC-6: a second account is offered nothing of the first", async () => {
    const space = await newSpace();
    await taught(space, FIRST, ANSWER);
    const b = await parsed(space, SECOND, addAccount(space.householdId));
    expect((await sealed(space, b)).remembered).toBeUndefined();
  });

  it("ENG-09 requirement AC-13: a new state word «Reverted» stays open and empty", async () => {
    const space = await newSpace();
    const state = (date: string, word: string, at: number) => `${date};Shop ${at};-${at}.00;${word}`;
    const header = "Date;Description;Amount;State";
    const first = csv(header, [state("03.04.2026", "Zetta", 1), state("05.04.2026", "Zetta", 2)]);
    const b = await parsed(space, first);
    const open = (await shown(space, b)).open;
    expect(open.map((o) => o.field)).toContain("state");
    await answer(space, b, {
      tables: { "1": { ...ANSWER.tables["1"], states: [{ value: "Zetta", meaning: "passed" }] } },
    });
    await look(space, b);
    expect((await apply(space, b)).statusCode).toBe(200);
    const next = csv(header, [state("02.05.2026", "Zetta", 3), state("04.05.2026", "Reverted", 4)]);
    const later = await parsed(space, next);
    const { remembered } = await sealed(space, later);
    expect((await shown(space, later)).open.map((o) => o.field)).toContain("state");
    const words = remembered![0]!.fields.flatMap((f) => f.answers.tables?.["1"]?.states ?? []);
    expect(words).toEqual([{ value: "Zetta", meaning: "passed" }]);
    // Решту відкритих полів заповнено.
    const others = remembered![0]!.fields.filter((x) => x.field !== "state");
    expect(others.length).toBeGreaterThan(0);
    expect(others.every((x) => x.mark === "as-previous")).toBe(true);
  });
});

/** The versions of the account's formats, oldest first. */
const versions = async (space: Space) =>
  (
    await db.owner.query<{ version: number }>(
      `SELECT version FROM import_recipes.account_format_versions WHERE household_id = $1 ORDER BY version`,
      [space.householdId],
    )
  ).rows.map((r) => r.version);

describe("ENG-09 account memory and a file whose printed balances agree", () => {
  const AMOUNTS = ["-10.00", "-5.00", "100.00", "-20.00", "-7.50", "-3.00", "40.00", "-8.00"];
  /** An opening balance and eight operations, each with the balance after it; `date` names the day of each. */
  const statement = (header: string, date: (at: number) => string, more = "") => {
    let cents = 100_000;
    const operations = AMOUNTS.map((amount, i) => {
      cents += Number(amount.replace(".", ""));
      return `${date(i + 1)};Shop ${i};${amount};${Math.floor(cents / 100)}.${String(cents % 100).padStart(2, "0")}${more}`;
    });
    return csv(header, [`;Opening balance;;1000.00${more && ";"}`, ...operations]);
  };

  /** A space whose account remembers the order «day, month», told by the person. */
  async function ordered(): Promise<Space> {
    const space = await newSpace();
    const first = await parsed(
      space,
      statement("Date;Description;Amount EUR;Balance", (at) => `0${at}.04.2026`),
    );
    expect((await shown(space, first)).open.map((o) => o.field)).toEqual(["date-order"]);
    await answer(space, first, { tables: { "1": { dateOrder: "dmy" } } });
    const res = await apply(space, first);
    expect(res.statusCode, res.body).toBe(200);
    expect(await versions(space)).toEqual([1]);
    return space;
  }

  it("ENG-09 requirement AC-2: a new «Kategorie» with everything proven by the file asks nothing and makes version 2", async () => {
    const space = await ordered();
    const added = statement(
      "Date;Description;Amount EUR;Balance;Kategorie",
      (at) => `${17 + at}.05.2026`,
      ";Food",
    );
    const b = await parsed(space, added);
    expect((await shown(space, b)).open).toEqual([]);
    expect((await sealed(space, b)).remembered).toBeUndefined();
    expect((await call(space, "GET", reading(b))).json().reading.review).toBe(false);
    const res = await apply(space, b);
    expect(res.statusCode, res.body).toBe(200);
    expect(await formats(space)).toBe(1);
    expect(await versions(space)).toEqual([1, 2]);
  });

  it("ENG-09 requirement AC-4: renamed columns and dates that read two ways leave the order to the person", async () => {
    const space = await ordered();
    // The month comes first here, and no day is past the 12th.
    const b = await parsed(
      space,
      statement("Day;Description;Amount EUR;Balance", (at) => `05.0${at}.2026`),
    );
    expect((await shown(space, b)).open).toContainEqual(
      expect.objectContaining({ field: "date-order", blocks: true }),
    );
    const fields = (await sealed(space, b)).remembered?.flatMap((t) => t.fields) ?? [];
    expect(fields.filter((f) => f.field === "date-order")).toEqual([
      { field: "date-order", answers: {}, mark: "format-changed" },
    ]);
    expect((await apply(space, b)).statusCode).toBe(409);
  });
});

describe("ENG-09 account memory against what the account already has", () => {
  const header = "Date;Description;Amount";

  it("ENG-09 requirement AC-10: three shared operations with the opposite sign leave the direction empty", async () => {
    const space = await newSpace();
    await taught(space, FIRST, ANSWER);
    const flipped = csv(header, ["03.04.2026;Secretshop;10.00", "05.04.2026;B;5.00", "07.04.2026;C;-100.00"]);
    const b = await parsed(space, flipped);
    const { remembered } = await sealed(space, b);
    expect(remembered![0]!.fields.filter((f) => f.field === "direction")).toEqual([
      { field: "direction", answers: {}, mark: "differs-this-time", underHints: true },
    ]);
    expect(remembered![0]!.checked).toBe(true);
    const res = await call(space, "GET", reading(b));
    const card = res.json().reading.remembered[0] as RememberedTable;
    expect(card.checked).toBe(true);
    expect(card.fields).toContainEqual({ field: "direction", answers: {}, mark: "differs-this-time" });
    expect(card.fields.filter((f) => f.answers.tables?.["1"]?.direction)).toEqual([]);
  });

  it("ENG-09 requirement FR-9: hidden operations of the account are not compared", async () => {
    const space = await newSpace();
    await taught(space, FIRST, ANSWER);
    await db.owner.query(`UPDATE transactions.transactions SET hidden = true WHERE household_id = $1`, [
      space.householdId,
    ]);
    const flipped = csv(header, ["03.04.2026;Secretshop;10.00", "05.04.2026;B;5.00", "07.04.2026;C;-100.00"]);
    const { remembered } = await sealed(space, await parsed(space, flipped));
    expect(remembered![0]!.checked).toBe(false);
    expect(remembered![0]!.fields.every((f) => f.mark === "as-previous")).toBe(true);
  });

  it("ENG-09 requirement AC-14: a month with nothing shared is filled and marked not checked", async () => {
    const space = await newSpace();
    await taught(space, FIRST, ANSWER);
    const b = await parsed(space, SECOND);
    const { remembered } = await sealed(space, b);
    expect(remembered![0]!.checked).toBe(false);
    expect(remembered![0]!.fields.length).toBeGreaterThan(0);
    expect(remembered![0]!.fields.every((f) => f.mark === "as-previous")).toBe(true);
    const res = await call(space, "GET", reading(b));
    expect(res.json().reading.remembered[0]).toMatchObject({ checked: false });
  });

  it("ENG-09 requirement EC-5: a file that continues only as month/day leaves the date order open", async () => {
    const space = await newSpace();
    const january = csv(header, ["03.01.2026;A;-10.00", "05.01.2026;B;-5.00", "07.01.2026;C;100.00"]);
    await taught(space, january, ANSWER);
    const march = csv(header, ["25.03.2026;G;-12.00", "31.03.2026;H;-7.00"]);
    const { roles, direction } = ANSWER.tables["1"];
    await taught(space, march, { tables: { "1": { roles, direction } } });
    const april = csv(header, ["04/01/2026;J;-13.00", "04/05/2026;K;-8.00", "04/12/2026;L;60.00"]);
    const b = await parsed(space, april);
    const { remembered } = await sealed(space, b);
    expect(remembered![0]!.fields.filter((f) => f.field === "date-order")).toEqual([
      { field: "date-order", answers: {}, mark: "differs-this-time" },
    ]);
    expect((await shown(space, b)).open.map((o) => o.field)).toContain("date-order");
  });
});

describe("ENG-09 account memory with the engine off", () => {
  it("ENG-09 requirement FR-3: nothing is read or written, and the sealed parse is byte for byte the same", async () => {
    const space = await newSpace();
    await taught(space, FIRST, ANSWER);
    on = false;
    try {
      searches.length = 0;
      compared.length = 0;
      const b = await parsed(space, SECOND);
      const withMemory = (await sealed(space, b)).plain;
      expect((await apply(space, b)).statusCode).toBe(200);
      expect(searches).toEqual([]);
      expect(compared).toEqual([]);
      expect(await formats(space)).toBe(1);
      wired = false;
      const other = await newSpace();
      const c = await parsed(other, SECOND);
      expect((await sealed(other, c)).plain).toBe(withMemory);
    } finally {
      on = true;
      wired = true;
    }
  });
});

describe("ENG-09 account memory and a file that proves another thing", () => {
  const AMOUNTS = ["-10.00", "-5.00", "100.00", "-20.00", "-7.50", "-3.00", "40.00", "-8.00"];
  /** Eight operations with the balance after each. */
  const statement = (date: (at: number) => string) => {
    let cents = 100_000;
    const operations = AMOUNTS.map((amount, i) => {
      cents += Number(amount.replace(".", ""));
      return `${date(i + 1)};Shop ${i};${amount};${(cents / 100).toFixed(2)}`;
    });
    return csv("Date;Description;Amount EUR;Balance", [";Opening balance;;1000.00", ...operations]);
  };

  it("ENG-09 requirement EC-4 and FR-3: saved day/month, the file has 05/18: read as month/day, marked, applied only after a look", async () => {
    const space = await newSpace();
    const first = await parsed(
      space,
      statement((at) => `0${at}.04.2026`),
    );
    await answer(space, first, { tables: { "1": { dateOrder: "dmy" } } });
    expect((await apply(space, first)).statusCode).toBe(200);

    const b = await parsed(
      space,
      statement((at) => `05/${17 + at}/2026`),
    );
    const mark = { field: "date-order", answers: {}, mark: "format-changed" };
    const fields = (await sealed(space, b)).remembered!.flatMap((t) => t.fields);
    expect(fields).toContainEqual({ ...mark, contradicts: true });
    const card = (await call(space, "GET", reading(b))).json().reading;
    expect(card.open).toEqual([]);
    expect(card.review).toBe(true);
    expect(card.remembered[0].fields).toContainEqual(mark);

    const refused = await apply(space, b);
    expect(refused.statusCode, refused.body).toBe(409);
    expect(refused.body).toContain("review-rows");
    const looked = await call(space, "POST", `/v1/import/batches/${b.batchId}/decisions`, {
      decisions: [{ fileId: b.fileId, kind: "rows-reviewed", parseId: card.parseId }],
    });
    expect(looked.statusCode, looked.body).toBe(200);
    const res = await apply(space, b);
    expect(res.statusCode, res.body).toBe(200);
  });
});
