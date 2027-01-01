import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { buildServer } from "../src/platform/process/server.ts";
import { createWorker } from "../src/platform/queue/index.ts";
import { workerQueues } from "../src/wiring.ts";
import { principalHeader } from "./http.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";
import { createAuditLog, type AuditLog } from "../src/modules/audit/index.ts";
import type { HouseholdSpaces } from "../src/modules/household/index.ts";
import { createLedger, type Ledger } from "../src/modules/ledger/index.ts";
import { createFxRates } from "../src/modules/fx-rates/index.ts";
import { createAccountDirectory } from "../src/modules/accounts/index.ts";
import {
  createTransactionMergeTransactions,
  createTransactionPendingPostings,
} from "../src/modules/transactions/index.ts";
import { testParts, testServer } from "./test-server.ts";

/**
 * FIN-12@poc FR 12, AC8, AC20, EC2 («Об'єднати з іншим рахунком») on a real PostgreSQL through the real API, with the
 * real accounts, transactions and ledger modules as main.ts wires them: the merged account's transactions move to the
 * kept one with deduplication by date, amount and description; the opening balance by the user's choice (by source,
 * or by role for two of one source — owner decision 2026-11-28, 1 а); transfers move with the account, one between the
 * two stops being a transfer with a warning (2 а); the merged account leaves the list. Balances from the journal.
 * Synthetic data only; the API's clock is fixed.
 */
const WEB = "http://localhost:5173";
const NOW = Date.parse("2026-11-20T10:00:00Z");

let db: RealModulesDatabase;
let spaces: HouseholdSpaces;
let audit: AuditLog;
let ledger: Ledger;
let app: ReturnType<typeof buildServer>;

interface Space {
  readonly accountId: string;
  readonly householdId: string;
}

async function newSpace(): Promise<Space> {
  const accountId = randomUUID();
  const { householdId } = await spaces.ensureFirstSpace({ accountId, displayName: "Олена Синтетична" });
  return { accountId, householdId };
}

function call(
  space: Space,
  method: "POST" | "GET",
  url: string,
  body?: unknown,
  principal: { role?: string; scoped?: boolean } = {},
) {
  return app.inject({
    method,
    url,
    headers: {
      origin: WEB,
      ...principalHeader({ userId: space.accountId, householdId: space.householdId, ...principal }),
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
    },
    ...(body !== undefined ? { payload: JSON.stringify(body) } : {}),
  });
}

/** The worker as main.ts wires it, until nothing is due. */
async function runWorker(householdId: string): Promise<void> {
  const worker = createWorker({
    ...workerQueues(db.databases),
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

/** A current account in EUR with the opening balance `opening` on `date`; `import` — as one an import created. */
async function account(
  space: Space,
  opening: string,
  source: "manual" | "import" = "manual",
  date = "2026-01-01",
): Promise<string> {
  const res = await call(space, "POST", "/v1/accounts", {
    kind: "current",
    name: source === "import" ? "monobank Чорна (імпорт)" : "monobank Чорна",
    balance: { amount: opening, currency: "EUR" },
    balanceDate: date,
  });
  expect(res.statusCode, res.body).toBe(201);
  const id = res.json().id as string;
  if (source === "import")
    await db.owner.query(
      `UPDATE accounts.accounts SET source = 'import' WHERE household_id = $1 AND id = $2`,
      [space.householdId, id],
    );
  await runWorker(space.householdId);
  return id;
}

async function transaction(
  space: Space,
  accountId: string,
  amount: string,
  description: string,
  date = "2026-10-03",
): Promise<string> {
  const res = await call(space, "POST", "/v1/transactions", {
    accountId,
    amount: { amount, currency: "EUR" },
    date,
    counterparty: "Синтетичний магазин",
    description,
  });
  expect(res.statusCode, res.body).toBe(201);
  return res.json().id as string;
}

async function transfer(space: Space, fromAccountId: string, toAccountId: string, amount: string) {
  const res = await call(space, "POST", "/v1/transactions/transfers", {
    fromAccountId,
    toAccountId,
    amount: { amount, currency: "EUR" },
    date: "2026-10-05",
    description: "Синтетичний переказ",
  });
  expect(res.statusCode, res.body).toBe(201);
  return res.json() as { outflow: { id: string }; inflow: { id: string } };
}

/** The account's EUR balance today and its opening balance, as the journal has them. */
async function balances(space: Space, accountId: string) {
  const { rows } = await db.owner.query<{ id: string; sub: string }>(
    `SELECT ledger_account_id AS id, id AS sub FROM accounts.subaccounts WHERE household_id = $1 AND account_id = $2`,
    [space.householdId, accountId],
  );
  const balance = await ledger.balanceAt(space.householdId, rows[0]!.id, "2026-11-20");
  const openings = await ledger.liveEntries(
    space.householdId,
    { module: "accounts", id: rows[0]!.sub },
    "opening-balance",
  );
  const opening = openings
    .flatMap((e) => e.postings)
    .find((p) => p.debitAccountId === rows[0]!.id || p.creditAccountId === rows[0]!.id);
  const signed = opening
    ? opening.debitAccountId === rows[0]!.id
      ? opening.amount
      : opening.amount.negated()
    : null;
  return { balance: balance.toDecimalString(), opening: signed?.toDecimalString() ?? "0" };
}

const listed = async (space: Space) =>
  ((await call(space, "GET", "/v1/accounts?includeClosed=true")).json().items as { id: string }[]).map(
    (a) => a.id,
  );

const merge = (space: Space, keptId: string, body: Record<string, unknown>) =>
  call(space, "POST", `/v1/accounts/${keptId}/merge`, body);

const eventCount = async (householdId: string) =>
  (
    await db.owner.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM ledger.entries WHERE household_id = $1`,
      [householdId],
    )
  ).rows[0]!.n;

beforeAll(async () => {
  db = await setupRealModules(6);
  spaces = householdSpaces(db);
  audit = createAuditLog(db.databases.for("audit"));
  ledger = createLedger(db.databases.for("ledger"));
  const accounts = createAccountDirectory(db.databases.for("accounts"));
  const fx = createFxRates({ db: db.databases.for("fx-rates"), now: () => NOW });
  const parts = testParts(db, { now: () => NOW, ledger, audit, accountDirectory: accounts, fxRates: fx });
  app = testServer(db, {
    accounts: parts.accounts({
      pendingPostings: [
        createTransactionPendingPostings(db.databases.for("transactions"), { accounts, ledger, audit }),
      ],
      mergeTransactions: [
        createTransactionMergeTransactions(db.databases.for("transactions"), { accounts, ledger, audit }),
      ],
    }),
    transactions: parts.transactions({
      rates: (requests) => fx.rates(requests),
    }),
  });
  await app.ready();
});

afterAll(async () => {
  await app?.close();
  await db?.close();
});

describe("FIN-12@poc FR 12: «Об'єднати з іншим рахунком»", () => {
  it("FIN-12@poc AC8, EC2: the transactions are brought together with deduplication by date, amount and description; the second account leaves the list", async () => {
    const space = await newSpace();
    const kept = await account(space, "1000.00");
    const dup = await account(space, "1000.00", "import");
    const keptSilpo = await transaction(space, kept, "-12.50", "Silpo");
    const dupSilpo = await transaction(space, dup, "-12.50", "Silpo");
    const dupAtb = await transaction(space, dup, "-30.00", "ATB");
    // Same date and amount, another description: not a duplicate.
    const dupOther = await transaction(space, dup, "-12.50", "Сільпо доставка");

    const res = await merge(space, kept, { mergeAccountId: dup });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ account: { id: kept, status: "active" }, warnings: [] });
    await runWorker(space.householdId);

    const get = async (id: string) => (await call(space, "GET", `/v1/transactions/${id}`)).json();
    expect(await get(dupSilpo)).toMatchObject({ accountId: kept, hidden: true, mergedInto: keptSilpo });
    expect(await get(dupAtb)).toMatchObject({ accountId: kept, hidden: false, mergedInto: null });
    expect(await get(dupOther)).toMatchObject({ accountId: kept, hidden: false, mergedInto: null });
    // 1 000 − 12,50 − 30 − 12,50: «Silpo» counts once.
    expect(await balances(space, kept)).toEqual({ balance: "945", opening: "1000" });
    expect(await balances(space, dup)).toEqual({ balance: "0", opening: "0" });
    expect(await listed(space)).toEqual([kept]);
    expect((await call(space, "GET", `/v1/accounts/${dup}`)).json()).toMatchObject({ status: "closed" });
  });

  it("FIN-12@poc AC20: 1 000,00 € by hand and 1 200,00 € imported — no choice refuses; 1 000, 1 200 or 2 200 by the choice", async () => {
    const results: Record<string, string> = {};
    for (const choice of ["manual", "import", "sum"] as const) {
      const space = await newSpace();
      const kept = await account(space, "1000.00");
      const dup = await account(space, "1200.00", "import", "2025-12-01");
      const before = await eventCount(space.householdId);
      const refused = await merge(space, kept, { mergeAccountId: dup });
      expect(refused.statusCode, refused.body).toBe(409);
      expect(refused.json().code).toBe("ACCOUNT_MERGE_OPENING_CHOICE_REQUIRED");
      expect(await eventCount(space.householdId)).toBe(before);
      expect(await listed(space)).toEqual(expect.arrayContaining([kept, dup]));

      const res = await merge(space, kept, { mergeAccountId: dup, openingBalance: choice });
      expect(res.statusCode, res.body).toBe(200);
      await runWorker(space.householdId);
      results[choice] = (await balances(space, kept)).opening;
      expect(await balances(space, kept)).toEqual({ balance: results[choice], opening: results[choice] });
      expect(await balances(space, dup)).toEqual({ balance: "0", opening: "0" });
    }
    expect(results).toEqual({ manual: "1000", import: "1200", sum: "2200" });
  });

  it("FIN-12@poc FR 12: two accounts of one source with different openings — the kept one's, the merged one's or the sum; «manual» names neither", async () => {
    const results: Record<string, string> = {};
    for (const choice of ["kept", "merged", "sum"] as const) {
      const space = await newSpace();
      const kept = await account(space, "1000.00");
      const dup = await account(space, "5.00");
      const notOffered = await merge(space, kept, { mergeAccountId: dup, openingBalance: "manual" });
      expect(notOffered.statusCode, notOffered.body).toBe(400);
      expect(notOffered.json().errors).toEqual([
        expect.objectContaining({ path: "openingBalance", issue: "not_offered" }),
      ]);
      const res = await merge(space, kept, { mergeAccountId: dup, openingBalance: choice });
      expect(res.statusCode, res.body).toBe(200);
      await runWorker(space.householdId);
      results[choice] = (await balances(space, kept)).opening;
    }
    expect(results).toEqual({ kept: "1000", merged: "5", sum: "1005" });
  });

  it("FIN-12@poc FR 12: a transfer to a third account moves with the merged account and stays a transfer", async () => {
    const space = await newSpace();
    const kept = await account(space, "1000.00");
    const dup = await account(space, "1000.00", "import");
    const third = await account(space, "0.00");
    const pair = await transfer(space, dup, third, "100.00");

    const res = await merge(space, kept, { mergeAccountId: dup });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().warnings).toEqual([]);
    await runWorker(space.householdId);

    const out = (await call(space, "GET", `/v1/transactions/${pair.outflow.id}`)).json();
    expect(out).toMatchObject({ accountId: kept });
    expect(out.transfer).not.toBeNull();
    expect((await balances(space, kept)).balance).toBe("900");
    expect((await balances(space, third)).balance).toBe("100");
    expect((await balances(space, dup)).balance).toBe("0");
  });

  it("FIN-12@poc FR 12: a transfer between the two accounts stops being a transfer, with a warning; the money totals stay the same", async () => {
    const space = await newSpace();
    const kept = await account(space, "1000.00");
    const dup = await account(space, "1000.00", "import");
    const pair = await transfer(space, dup, kept, "50.00");
    const total = async () => {
      const a = Number((await balances(space, kept)).balance);
      const b = Number((await balances(space, dup)).balance);
      return a + b;
    };
    expect(await total()).toBe(2000);

    const res = await merge(space, kept, { mergeAccountId: dup, openingBalance: "sum" });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().warnings).toEqual([{ code: "internal_transfers_dissolved", count: 1 }]);
    await runWorker(space.householdId);

    for (const id of [pair.outflow.id, pair.inflow.id])
      expect((await call(space, "GET", `/v1/transactions/${id}`)).json()).toMatchObject({
        accountId: kept,
        transfer: null,
      });
    expect(await total()).toBe(2000);
    expect(await balances(space, kept)).toEqual({ balance: "2000", opening: "2000" });
  });

  it("FIN-12@poc FR 12: a closing's transfer into the merged account moves to the kept one", async () => {
    const space = await newSpace();
    const kept = await account(space, "1000.00");
    const dup = await account(space, "1000.00", "import");
    const old = await account(space, "40.00");
    const closed = await call(space, "POST", `/v1/accounts/${old}/close`, {
      closedOn: "2026-11-20",
      settlement: { kind: "transfer", toAccountId: dup },
    });
    expect(closed.statusCode, closed.body).toBe(200);
    await runWorker(space.householdId);
    expect((await balances(space, dup)).balance).toBe("1040");

    const res = await merge(space, kept, { mergeAccountId: dup });
    expect(res.statusCode, res.body).toBe(200);
    await runWorker(space.householdId);
    expect((await balances(space, kept)).balance).toBe("1040");
    expect((await balances(space, dup)).balance).toBe("0");
    expect((await balances(space, old)).balance).toBe("0");
  });

  it("FIN-12@poc FR 12: a closing of the kept account waits while the merge's hand-off is pending, then reads the merged balance", async () => {
    const space = await newSpace();
    const kept = await account(space, "1000.00");
    const dup = await account(space, "1000.00", "import");
    const res = await merge(space, kept, { mergeAccountId: dup, openingBalance: "sum" });
    expect(res.statusCode, res.body).toBe(200);
    // The hand-off as the worker has not run it yet: the job queued again.
    await db.owner.query(
      `UPDATE accounts.jobs SET state = 'queued' WHERE household_id = $1 AND payload->>'kind' = 'merged'`,
      [space.householdId],
    );
    const close = () =>
      call(space, "POST", `/v1/accounts/${kept}/close`, {
        closedOn: "2026-11-20",
        settlement: { kind: "adjustment" },
      });
    const early = await close();
    expect(early.statusCode, early.body).toBe(409);
    expect((await call(space, "GET", `/v1/accounts/${kept}`)).json().status).not.toBe("closed");

    await runWorker(space.householdId);
    expect((await balances(space, kept)).balance).toBe("2000");
    const late = await close();
    expect(late.statusCode, late.body).not.toBe(409);
  });

  it("FIN-12@poc FR 12: two merges of one pair at once — one merge, the transactions and the journal once", async () => {
    const space = await newSpace();
    const kept = await account(space, "1000.00");
    const dup = await account(space, "1200.00", "import");
    await transaction(space, dup, "-30.00", "ATB");
    const body = { mergeAccountId: dup, openingBalance: "sum" };
    const [a, b] = await Promise.all([merge(space, kept, body), merge(space, kept, body)]);
    expect([a.statusCode, b.statusCode]).toEqual([200, 200]);
    await runWorker(space.householdId);
    expect(await balances(space, kept)).toEqual({ balance: "2170", opening: "2200" });
    expect(await balances(space, dup)).toEqual({ balance: "0", opening: "0" });
    const { rows } = await db.owner.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM audit.entries WHERE household_id = $1 AND entity_id = $2 AND changes::text LIKE '%mergedAccountId%'`,
      [space.householdId, kept],
    );
    expect(rows[0]!.n).toBe(1);
  });

  it("FIN-12@poc FR 12: another space's account — not found either way; a scoped member refused; nothing is written", async () => {
    const space = await newSpace();
    const stranger = await newSpace();
    const kept = await account(space, "1000.00");
    const theirs = await account(stranger, "777.00");
    const before = [await eventCount(space.householdId), await eventCount(stranger.householdId)];

    const intoTheirs = await merge(space, theirs, { mergeAccountId: kept });
    expect(intoTheirs.statusCode).toBe(404);
    expect(intoTheirs.body).not.toMatch(/777/);
    const fromTheirs = await merge(space, kept, { mergeAccountId: theirs });
    expect(fromTheirs.statusCode).toBe(400);
    expect(fromTheirs.json().errors).toEqual([
      expect.objectContaining({ path: "mergeAccountId", issue: "not_found" }),
    ]);
    expect(fromTheirs.body).not.toMatch(/777/);
    const dup = await account(space, "1000.00", "import");
    const scoped = await call(
      space,
      "POST",
      `/v1/accounts/${kept}/merge`,
      { mergeAccountId: dup },
      {
        role: "owner",
        scoped: true,
      },
    );
    expect(scoped.statusCode).toBe(403);
    expect(await eventCount(stranger.householdId)).toBe(before[1]);
    expect(await listed(space)).toEqual(expect.arrayContaining([kept, dup]));
    expect((await call(stranger, "GET", `/v1/accounts/${theirs}`)).json()).toMatchObject({
      status: "active",
    });
  });
});

/** The amounts the 409 offers, by choice. */
type Offered = { choice: string; amounts: { amount: string; currency: string }[] }[];

describe("FIN-12@PoC AC20: the question shows the amount of each choice", () => {
  /** A pair of credit cards: the balance typed is the debt, so the opening is negative. */
  async function card(space: Space, debt: string): Promise<string> {
    const res = await call(space, "POST", "/v1/accounts", {
      kind: "credit-card",
      name: "monobank Кредитка",
      balance: { amount: debt, currency: "EUR" },
      balanceDate: "2026-01-01",
      creditLimit: "5000.00",
    });
    expect(res.statusCode, res.body).toBe(201);
    await runWorker(space.householdId);
    return res.json().id as string;
  }

  it.each([
    {
      name: "a manual and an imported account with other dates",
      make: async (s: Space) => [
        await account(s, "1000.00"),
        await account(s, "1200.00", "import", "2025-12-01"),
      ],
      offered: { manual: "1000", import: "1200", sum: "2200" },
    },
    {
      name: "an account without an opening balance",
      make: async (s: Space) => [await account(s, "0.00"), await account(s, "350.10")],
      offered: { kept: "0", merged: "350.1", sum: "350.1" },
    },
    {
      name: "two credit cards with debts",
      make: async (s: Space) => [await card(s, "200.00"), await card(s, "49.90")],
      offered: { kept: "-200", merged: "-49.9", sum: "-249.9" },
    },
  ])(
    "FIN-12@PoC AC20: $name — the amount shown for a choice is the opening balance recorded after it",
    async ({ make, offered }) => {
      for (const [choice, amount] of Object.entries(offered)) {
        const space = await newSpace();
        const [kept, dup] = (await make(space)) as [string, string];
        const question = await merge(space, kept, { mergeAccountId: dup });
        expect(question.statusCode, question.body).toBe(409);
        const choices = question.json().openingChoices as Offered;
        expect(choices).toEqual(
          Object.entries(offered).map(([c, a]) => ({
            choice: c,
            amounts: [{ amount: a, currency: "EUR" }],
          })),
        );

        const res = await merge(space, kept, { mergeAccountId: dup, openingBalance: choice });
        expect(res.statusCode, res.body).toBe(200);
        await runWorker(space.householdId);
        const shown = choices.find((c) => c.choice === choice)!.amounts[0]!.amount;
        expect((await balances(space, kept)).opening).toBe(shown);
        expect(shown).toBe(amount);
      }
    },
  );

  it("FIN-12@PoC AC20: nobody outside the two accounts learns an amount — another space, a scoped member, a viewer", async () => {
    const space = await newSpace();
    const stranger = await newSpace();
    const kept = await account(space, "1000.00");
    const dup = await account(space, "1234.00", "import");
    const theirs = await account(stranger, "777.00");
    const answers = [
      { status: 404, res: await merge(stranger, kept, { mergeAccountId: dup }) },
      { status: 404, res: await merge(stranger, kept, { mergeAccountId: theirs }) },
      { status: 400, res: await merge(stranger, theirs, { mergeAccountId: dup }) },
      ...(await Promise.all(
        [
          { role: "owner", scoped: true },
          { role: "editor", scoped: true },
          { role: "viewer", scoped: false },
        ].map(async (principal) => ({
          status: 403,
          res: await call(space, "POST", `/v1/accounts/${kept}/merge`, { mergeAccountId: dup }, principal),
        })),
      )),
    ];
    for (const { status, res } of answers) {
      expect(res.statusCode, res.body).toBe(status);
      expect(res.json()).not.toHaveProperty("openingChoices");
      expect(res.body).not.toMatch(/1000|1234|777/);
    }
  });
});

/**
 * FIN-12@accounts FR 13 (wave 5 row 13; the merge itself is #781): «Об'єднати з іншим рахунком» for the duplicates an
 * import or a connection leaves — only accounts of one group and one kind, transactions brought together with
 * deduplication, the opening balance by the user's choice (none — no merge), and only the space's Owner.
 */
describe("FIN-12@accounts FR 13: merging duplicate accounts from the settings", () => {
  /** An account of any kind with its hand-off finished; a credit account's balance is its debt. */
  async function ofKind(
    space: Space,
    kind: string,
    name: string,
    amount: string,
    source: "manual" | "import",
  ) {
    const res = await call(space, "POST", "/v1/accounts", {
      kind,
      name,
      balance: { amount, currency: "EUR" },
      balanceDate: "2026-01-01",
      ...(kind === "credit-card" ? { creditLimit: "5000.00" } : {}),
      ...(kind === "loan" ? { annualRate: "9.9", monthlyPayment: "310.00" } : {}),
    });
    expect(res.statusCode, res.body).toBe(201);
    const id = res.json().id as string;
    if (source === "import")
      await db.owner.query(
        `UPDATE accounts.accounts SET source = 'import' WHERE household_id = $1 AND id = $2`,
        [space.householdId, id],
      );
    await runWorker(space.householdId);
    return id;
  }

  it("FIN-12@accounts FR 13: a loan is never merged with a credit card, nor a card with a current account (another group); nothing is written", async () => {
    const space = await newSpace();
    const card = await ofKind(space, "credit-card", "monobank Кредитка", "200.00", "manual");
    const loan = await ofKind(space, "loan", "Кредит monobank (імпорт)", "200.00", "import");
    const current = await ofKind(space, "current", "monobank Чорна (імпорт)", "200.00", "import");
    const before = await eventCount(space.householdId);
    for (const other of [loan, current]) {
      const res = await merge(space, card, { mergeAccountId: other, openingBalance: "manual" });
      expect(res.statusCode, res.body).toBe(400);
      expect(res.json().errors).toEqual([
        expect.objectContaining({ path: "mergeAccountId", issue: "kind_mismatch" }),
      ]);
    }
    expect(await eventCount(space.householdId)).toBe(before);
    expect(await listed(space)).toEqual(expect.arrayContaining([card, loan, current]));
  });

  it("FIN-12@accounts FR 13: an imported duplicate with another opening — refused without the choice; with «Залишок рахунку, створеного вручну» the transactions come together once and the duplicate leaves the list", async () => {
    const space = await newSpace();
    const kept = await account(space, "1000.00");
    const dup = await account(space, "1200.00", "import");
    await transaction(space, kept, "-40.00", "Rozetka");
    const dupRozetka = await transaction(space, dup, "-40.00", "Rozetka");
    const dupNova = await transaction(space, dup, "-15.00", "Нова пошта");
    const before = await eventCount(space.householdId);

    const refused = await merge(space, kept, { mergeAccountId: dup });
    expect(refused.statusCode, refused.body).toBe(409);
    expect(refused.json().code).toBe("ACCOUNT_MERGE_OPENING_CHOICE_REQUIRED");
    expect(await eventCount(space.householdId)).toBe(before);

    const res = await merge(space, kept, { mergeAccountId: dup, openingBalance: "manual" });
    expect(res.statusCode, res.body).toBe(200);
    await runWorker(space.householdId);
    const get = async (id: string) => (await call(space, "GET", `/v1/transactions/${id}`)).json();
    expect(await get(dupRozetka)).toMatchObject({ accountId: kept, hidden: true });
    expect(await get(dupNova)).toMatchObject({ accountId: kept, hidden: false });
    // 1 000 − 40 − 15: «Rozetka» counts once; the opening is the manual account's.
    expect(await balances(space, kept)).toEqual({ balance: "945", opening: "1000" });
    expect(await balances(space, dup)).toEqual({ balance: "0", opening: "0" });
    expect(await listed(space)).toEqual([kept]);
  });

  it.each([
    ["viewer", false],
    ["advisor", false],
  ])(
    "FIN-12@accounts FR 13: a %s (scoped: %s) of the space may not merge (403); nothing is written",
    async (role, scoped) => {
      const space = await newSpace();
      const kept = await account(space, "1000.00");
      const dup = await account(space, "1000.00", "import");
      const before = await eventCount(space.householdId);
      const res = await call(
        space,
        "POST",
        `/v1/accounts/${kept}/merge`,
        { mergeAccountId: dup },
        { role, scoped },
      );
      expect(res.statusCode).toBe(403);
      expect(await eventCount(space.householdId)).toBe(before);
      expect(await listed(space)).toEqual(expect.arrayContaining([kept, dup]));
    },
  );
});
