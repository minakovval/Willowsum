import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { mountApi } from "../src/api.ts";
import type { AccountDirectory, PostingAccount } from "../src/modules/accounts/index.ts";
import { createAuditLog, type AuditLog } from "../src/modules/audit/index.ts";
import { isolatedStatementParser } from "../src/modules/file-parsers/index.ts";
import { createFileStorage, linkKey, type FileStorage } from "../src/modules/file-storage/index.ts";
import { createSpaceKeys, type HouseholdSpaces, type SpaceKeys } from "../src/modules/household/index.ts";
import {
  createImportRecipesLibrary,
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
 * ENG-09, IMP-07, IMP-10 (release engine): with the new engine a saved template only orders the variants of the card's
 * open fields, on a real PostgreSQL through the real API, workers and key. The engine's flag and the space's accounts
 * are the test's ports. Every file, name and number here is invented.
 */
const WEB = "http://localhost:5173";
const now = Date.parse("2026-12-28T10:00:00Z");
const clock = { now: () => now };

let db: RealModulesDatabase;
let spaces: HouseholdSpaces;
let audit: AuditLog;
let files: FileStorage;
let keys: SpaceKeys;
let app: ReturnType<typeof buildServer>;
/** The port of the new engine's flag. */
let on = true;
const accountsOf = new Map<string, PostingAccount>();
const accounts: Pick<AccountDirectory, "postingAccount"> = {
  postingAccount: async (householdId, accountId) => accountsOf.get(`${householdId}/${accountId}`) ?? null,
};
const listed = new Map<string, { accountId: string; institution: null; last4: string | null }[]>();
const parser = isolatedStatementParser();

interface Space {
  readonly accountId: string;
  readonly householdId: string;
  /** The account whose card number ends in 5678, and another one. */
  readonly card: string;
  readonly other: string;
}

function addAccount(householdId: string, last4: string | null): string {
  const id = randomUUID();
  accountsOf.set(`${householdId}/${id}`, {
    accountId: id,
    kind: "current",
    status: "active",
    subaccounts: [{ subaccountId: randomUUID(), currency: "EUR", ledgerAccountId: randomUUID() }],
  });
  listed.set(householdId, [...(listed.get(householdId) ?? []), { accountId: id, institution: null, last4 }]);
  return id;
}

async function newSpace(): Promise<Space> {
  const accountId = randomUUID();
  const { householdId } = await spaces.ensureFirstSpace({ accountId, displayName: "Олена Синтетична" });
  return {
    accountId,
    householdId,
    card: addAccount(householdId, "5678"),
    other: addAccount(householdId, "1111"),
  };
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
  recipes: createImportRecipesReader(db.databases.for("import-recipes"), clock),
  accounts,
  parser,
  candidates: { candidates: async (householdId: string) => listed.get(householdId) ?? [] },
  newEngine: () => Promise.resolve(on),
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

const text = (lines: readonly string[]) => Buffer.from([...lines, ""].join("\r\n"), "utf8");
/** Dates that read two ways, so the order is asked. */
const ROWS = ["03.04.2026;Secretshop;-10.00", "05.04.2026;B;-5.00", "07.04.2026;C;100.00"];
const PLAIN = text(["Date;Description;Amount", ...ROWS]);
const CARD = text(["Card;**** 5678", "Date;Description;Amount", ...ROWS]);
const WIDER = text(["Date;Description;Amount;Note", ...ROWS.map((r) => `${r};x`)]);
/** A statement that proves every field: the figures agree and the days are over 12, or (`closing`) do not agree. */
const proven = (closing: string) =>
  text([
    "Вхідний залишок:;1000.00 EUR",
    "Дата;Сума;Опис",
    "15.03.2026;500.00;Зарплата ТОВ «Вигадка»",
    "20.03.2026;-60.00;Кава «Синтетична»",
    `Кінцевий залишок:;${closing} EUR`,
  ]);

/** The same statement of `proven`'s layout with a column added in the middle of its table. */
const widened = (bytes: Buffer) =>
  text(
    bytes
      .toString("utf8")
      .split("\r\n")
      .filter(Boolean)
      .map((line, at, all) => {
        if (at === 0 || at === all.length - 1) return line;
        const [date, sum, ...rest] = line.split(";");
        return [date, sum, at === 1 ? "Нотатка" : "x", ...rest].join(";");
      }),
  );

const dated = (order: "dmy" | "mdy", more: object = {}) => ({
  schemaVersion: 1,
  dates: { order },
  ...more,
});

/** Saves a template made from a file of this format. */
async function saveTemplate(
  space: Space,
  name: string,
  bytes: Buffer,
  recipe: unknown,
  accountId: string | null = null,
): Promise<string> {
  const { format } = (await parser.parse(new Uint8Array(bytes))).reading;
  const res = await call(space, "POST", "/v1/import/recipes", {
    name,
    recipe,
    accountId,
    fingerprint: format!.fingerprint,
    signature: format!.signature,
  });
  expect(res.statusCode, res.body).toBe(201);
  return res.json().id as string;
}

interface Batch {
  readonly batchId: string;
  readonly fileId: string;
}

async function parsed(space: Space, bytes: Buffer, choice: object = {}): Promise<Batch> {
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
    files: [{ fileId, ...choice }],
  });
  expect(parse.statusCode, parse.body).toBe(200);
  await work(space.householdId);
  return { batchId, fileId };
}

interface Shown {
  readonly status: { readonly status: string };
  readonly review: boolean;
  readonly open: {
    readonly field: string;
    readonly variants: {
      readonly answers: { tables?: Record<string, Record<string, unknown>> };
      readonly from?: { kind: string; name?: string };
    }[];
  }[];
}

async function card(space: Space, b: Batch) {
  const res = await call(space, "GET", `/v1/import/batches/${b.batchId}/files/${b.fileId}/reading`);
  expect(res.statusCode, res.body).toBe(200);
  return { body: res.body, reading: res.json().reading as Shown | null };
}

/** The date orders in the sequence of the card's variants (each comes with several signs), with their templates. */
function orders(reading: Shown | null) {
  const { variants } = reading!.open.find((o) => o.field === "date-order")!;
  const pairs = variants.map((v) =>
    JSON.stringify([Object.values(v.answers.tables!)[0]!["dateOrder"], v.from?.name ?? v.from?.kind ?? null]),
  );
  return [...new Set(pairs)].map((pair) => JSON.parse(pair) as [string, string | null]);
}

const fileOf = async (space: Space, b: Batch) =>
  (await call(space, "GET", `/v1/import/batches/${b.batchId}/parse`)).json().files[0] as {
    recipe: { id: string; format: string } | null;
    changedFormat: { recipeId: string; similarity: number } | null;
  };

const uses = async (space: Space) =>
  (
    await db.owner.query<{ n: number }>(
      `SELECT coalesce(sum(use_count), 0)::int AS n FROM import_recipes.recipes WHERE household_id = $1`,
      [space.householdId],
    )
  ).rows[0]!.n;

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
            recipes: createImportRecipesReader(db.databases.for("import-recipes"), clock),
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
}, 120_000);

afterAll(async () => {
  await app?.close();
  await db?.close();
});

beforeEach(() => {
  on = true;
});

describe("templates order the card of the new engine", () => {
  it("IMP-07 requirement AC-2: the printed card's account template goes first, not applied, the field stays open", async () => {
    const space = await newSpace();
    const stranger = await newSpace();
    await saveTemplate(stranger, "Чужий простір", CARD, dated("dmy"));
    await saveTemplate(space, "Інший рахунок", CARD, dated("mdy"), space.other);
    await saveTemplate(space, "Картка", CARD, dated("dmy"), space.card);
    await saveTemplate(space, "Простір", CARD, dated("mdy"));

    const batch = await parsed(space, CARD, { accountId: space.card });
    const { body, reading } = await card(space, batch);
    expect(orders(reading)).toEqual([
      ["dmy", "Картка"],
      ["mdy", "Простір"],
    ]);
    expect(body).not.toContain("Чужий простір");
    expect(body).not.toContain("Інший рахунок");
    expect((await fileOf(space, batch)).recipe).toBeNull();
    expect(await uses(space)).toBe(0);
    const applied = await call(space, "POST", `/v1/import/batches/${batch.batchId}/apply`);
    expect(applied.statusCode, applied.body).toBeGreaterThanOrEqual(400);
  });

  it("IMP-07 requirement AC-1: a file that names no account gets the space's template, not the chosen account's", async () => {
    const space = await newSpace();
    await saveTemplate(space, "Картка", PLAIN, dated("mdy"), space.card);
    await saveTemplate(space, "Простір", PLAIN, dated("dmy"));
    const { reading } = await card(space, await parsed(space, PLAIN, { accountId: space.card }));
    expect(orders(reading)).toEqual([
      ["dmy", "Простір"],
      ["mdy", null],
    ]);
  });

  it("IMP-07 requirement AC-3 and AC-6: a similar format is told, not applied, and its variant goes first", async () => {
    const space = await newSpace();
    const id = await saveTemplate(space, "Банк", PLAIN, dated("dmy"));
    const batch = await parsed(space, WIDER, { accountId: space.card });
    const file = await fileOf(space, batch);
    expect(file.changedFormat).toEqual({ recipeId: id, similarity: 0.8 });
    expect(file.recipe).toBeNull();
    expect(orders((await card(space, batch)).reading)).toEqual([
      ["dmy", "Банк"],
      ["mdy", null],
    ]);
  });

  it("ENG-09 requirement AC-6 and FR-10: a file that proves everything has no card, and the template is not outdated", async () => {
    const space = await newSpace();
    const bytes = proven("1440.00");
    const id = await saveTemplate(space, "Давній", bytes, dated("dmy"));
    const batch = await parsed(space, bytes, { accountId: space.card });
    const { reading } = await card(space, batch);
    expect(reading!.status.status).toMatch(/^verified/);
    expect(reading!.open).toEqual([]);
    expect((await fileOf(space, batch)).recipe).toBeNull();
    const template = await call(space, "GET", `/v1/import/recipes/${id}`);
    expect(template.json()).toMatchObject({ stale: false, version: 1 });
  });

  it("IMP-07 requirement AC-4: a column added in the middle of a file that proves everything asks nothing and is told", async () => {
    const space = await newSpace();
    const id = await saveTemplate(space, "Давній", proven("1440.00"), dated("dmy"));
    const batch = await parsed(space, widened(proven("1440.00")), { accountId: space.card });
    const { reading } = await card(space, batch);
    expect(reading!.status.status).toMatch(/^verified/);
    expect(reading!.open).toEqual([]);
    const file = await fileOf(space, batch);
    expect(file.changedFormat).toMatchObject({ recipeId: id });
    expect(file.changedFormat!.similarity).toBeGreaterThanOrEqual(0.5);
    expect(file.recipe).toBeNull();
  });

  it("IMP-07 requirement AC-5: figures that do not agree are told, the template is not applied and the rows must be looked at", async () => {
    const space = await newSpace();
    await saveTemplate(space, "Давній", proven("1440.00"), dated("dmy"));
    const batch = await parsed(space, widened(proven("1500.00")), { accountId: space.card });
    const { reading } = await card(space, batch);
    expect(reading!.status.status).toBe("mismatch");
    expect(reading!.review).toBe(true);
    expect((await fileOf(space, batch)).recipe).toBeNull();
    expect(await uses(space)).toBe(0);
  });

  it("IMP-07 requirement AC-6: days that read two ways in a file whose figures agree stay a question, the template's first", async () => {
    const space = await newSpace();
    const bytes = text([
      "Вхідний залишок:;1000.00 EUR",
      "Дата;Сума;Опис",
      "03.04.2026;500.00;Зарплата ТОВ «Вигадка»",
      "05.04.2026;-60.00;Кава «Синтетична»",
      "Кінцевий залишок:;1440.00 EUR",
    ]);
    await saveTemplate(space, "Давній", bytes, dated("dmy"));
    const batch = await parsed(space, widened(bytes), { accountId: space.card });
    const { reading } = await card(space, batch);
    expect(reading!.status.status).not.toBe("mismatch");
    expect(orders(reading)).toEqual([
      ["dmy", "Давній"],
      ["mdy", null],
    ]);
    const file = await fileOf(space, batch);
    expect(file.changedFormat).not.toBeNull();
    expect(file.recipe).toBeNull();
  });

  it("IMP-07 requirement FR-1: where the file has a column of accounts the template only puts its variant first", async () => {
    const space = await newSpace();
    // The old reading names two accounts and used to replace the new one; ENG-08@engine FR 16: the new one stands.
    const bytes = text([
      "Date;Account;Description;Amount",
      "03.04.2026;Main;A;-10.00",
      "05.04.2026;Savings;B;-5.00",
      "07.04.2026;Main;C;100.00",
      "08.04.2026;Savings;D;100.00",
    ]);
    await saveTemplate(space, "Банк", bytes, dated("dmy"));
    const batch = await parsed(space, bytes, { accountId: space.card });
    expect(orders((await card(space, batch)).reading)).toEqual([
      ["dmy", "Банк"],
      ["mdy", null],
    ]);
    expect((await fileOf(space, batch)).recipe).toBeNull();
    expect(await uses(space)).toBe(0);
  });

  it("IMP-10 requirement AC-1: the library's template only puts its variant first", async () => {
    const space = await newSpace();
    const bytes = text(["Datum;Text;Betrag", ...ROWS]);
    const { format } = (await parser.parse(new Uint8Array(bytes))).reading;
    await createImportRecipesLibrary(db.databases.for("import-recipes"), audit).load([
      {
        file: "templates/synthetic-order.json",
        text: JSON.stringify({
          key: "synthetic-order",
          version: 1,
          status: "published",
          name: "Synthetic bank",
          institution: "Synthetic Bank",
          country: "UA",
          fingerprint: format!.fingerprint,
          validFrom: "2026-01-01",
          validTo: null,
          autoApply: true,
          note: "",
          recipe: dated("dmy"),
        }),
      },
    ]);
    const batch = await parsed(space, bytes, { accountId: space.card });
    expect(orders((await card(space, batch)).reading)).toEqual([
      ["dmy", "library"],
      ["mdy", null],
    ]);
    expect((await fileOf(space, batch)).recipe).toBeNull();
  });

  it("IMP-07 requirement FR-1: with the engine off the template is applied as before and there is no card", async () => {
    on = false;
    const space = await newSpace();
    const id = await saveTemplate(space, "Банк", PLAIN, dated("dmy"));
    const batch = await parsed(space, PLAIN, { accountId: space.card });
    expect((await fileOf(space, batch)).recipe).toMatchObject({ id, format: "match" });
    expect(await uses(space)).toBe(1);
    expect((await card(space, batch)).reading).toBeNull();
  });

  it("IMP-07 requirement FR-1: a template the person chooses for the parse is still used with the engine on", async () => {
    const space = await newSpace();
    const id = await saveTemplate(space, "Банк", PLAIN, dated("dmy"));
    const batch = await parsed(space, PLAIN, { accountId: space.card, recipeId: id });
    expect((await fileOf(space, batch)).recipe).toMatchObject({ id });
    expect(orders((await card(space, batch)).reading).map(([, from]) => from)).toEqual(["Банк", null]);
  });

  it("ENG-08 requirement FR-6: a file of an old year still shows its card where the space has a template", async () => {
    const space = await newSpace();
    await saveTemplate(space, "Банк", PLAIN, dated("dmy"));
    const bytes = text(["Date;Description;Amount", "15.03.2009;A;-10.00", "20.03.2009;B;5.00"]);
    const { reading } = await card(space, await parsed(space, bytes, { accountId: space.card }));
    expect(reading!.open.map((o) => o.field)).toContain("old-year");
  });

  it("IMP-07 requirement FR-1: the bank's name alone does not name the account of a template", async () => {
    const space = await newSpace();
    const only = { accountId: space.card, institution: "Приклад Банк", last4: null };
    listed.set(space.householdId, [only as never]);
    const bytes = text([
      "Банк;Приклад Банк",
      "Card;**** 5678",
      "Дата;Сума;Валюта;Опис",
      "01.03.2026;-12.50;EUR;Кава",
      "02.03.2026;-40.00;EUR;Хліб",
    ]);
    await saveTemplate(space, "Картка", bytes, dated("dmy"), space.card);
    const batch = await parsed(space, bytes, { accountId: space.card });
    const parse = await call(space, "GET", `/v1/import/batches/${batch.batchId}/parse`);
    expect(parse.body).toContain('"accountMatch":"picked"');
    expect(orders((await card(space, batch)).reading).map(([, from]) => from)).toEqual([null, null]);
  });

  it("IMP-07 requirement FR-1: an account or card number in a template's name is masked", async () => {
    const space = await newSpace();
    const digits = ["4000", "0012", "3456", "7899"].join(" ");
    await saveTemplate(space, `Картка ${digits}`, PLAIN, dated("dmy"));
    const { body, reading } = await card(space, await parsed(space, PLAIN, { accountId: space.card }));
    expect(orders(reading)[0]).toEqual(["dmy", "Картка …7899"]);
    expect(body).not.toContain(digits);
  });
});
