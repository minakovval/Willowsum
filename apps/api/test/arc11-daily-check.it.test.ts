import { randomUUID } from "node:crypto";
import { Money } from "@willowsum/domain-kernel";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createAccountsSourceEvents } from "../src/modules/accounts/index.ts";
import {
  createLedger,
  createLedgerIntegrityCheck,
  entryRecorded,
  type IntegrityCheck,
  type Ledger,
  type LedgerAccount,
  type SourceEvents,
} from "../src/modules/ledger/index.ts";
import { databaseSnapshotStore, reportsWorkerQueue } from "../src/modules/reports/adapters/index.ts";
import { runPass } from "../src/modules/reports/application/index.ts";
import { createSnapshotReader, reportsSubscriptions } from "../src/modules/reports/index.ts";
import { createTransactionsSourceEvents } from "../src/modules/transactions/index.ts";
import { setupRealModules, type RealModulesDatabase } from "./real-modules.ts";

/**
 * ARC-11@accounts FR 15 and FR 23 on a real PostgreSQL, each module through its own role. Spaces, ids and amounts are
 * synthetic. The check runs two hours «later» than the rows, so its hour of grace for a running hand-off has passed.
 */
let db: RealModulesDatabase;
let ledger: Ledger;

const HOUR = 3_600_000;
const later = () => Date.now() + 2 * HOUR;

beforeAll(async () => {
  db = await setupRealModules(4);
  ledger = createLedger(db.databases.for("ledger"));
});

afterAll(async () => {
  await db?.close();
});

const sources = (): SourceEvents[] => [
  createAccountsSourceEvents(db.databases.for("accounts")),
  createTransactionsSourceEvents(db.databases.for("transactions")),
];

interface Run {
  readonly spaces: readonly string[];
  readonly sources?: readonly SourceEvents[];
}

async function check({ spaces, sources: with_ = sources() }: Run) {
  const reported: [IntegrityCheck, number][] = [];
  const letters: { subject: string; text: string }[] = [];
  let failed = 0;
  const findings = await createLedgerIntegrityCheck(
    db.databases.for("ledger"),
    async () => spaces,
    (kind, n) => reported.push([kind, n]),
    (n) => {
      failed = n;
    },
    {
      clock: { now: later },
      alertMail: {
        to: "owner@example.com",
        mail: {
          send: async (m) => {
            letters.push({ subject: m.subject, text: m.text });
          },
        },
      },
      report: () => undefined,
    },
    with_,
  ).run();
  return { findings, reported, letters, failed };
}

interface Space {
  readonly id: string;
  readonly cash: LedgerAccount;
  readonly external: LedgerAccount;
}

async function space(): Promise<Space> {
  const id = randomUUID();
  const open = () =>
    ledger.openAccount(id, { module: "accounts", id: randomUUID() }, { type: "asset", currency: "EUR" });
  return { id, cash: await open(), external: await open() };
}

interface Row {
  readonly amount?: string;
  readonly status?: "posted" | "pending";
  readonly source?: "manual" | "imported";
  readonly hidden?: boolean;
  readonly mergedInto?: string;
  readonly rolledBack?: boolean;
  readonly updatedAt?: Date;
}

/** A transaction row as the module stores it (seeded by the owner: the hand-off is what the test leaves out). */
async function row(s: Space, r: Row = {}): Promise<string> {
  const id = randomUUID();
  await db.owner.query(
    `INSERT INTO transactions.transactions
       (household_id, id, account_id, subaccount_id, amount, currency, occurred_on, status, source, hidden,
        merged_into, rolled_back_at, updated_at, split_needs_review, version)
     VALUES ($1, $2, $3, $4, $11, 'EUR', '2026-10-05', $5, $6, $7, $8, $9, coalesce($10, now()), false, 1)`,
    [
      s.id,
      id,
      randomUUID(),
      randomUUID(),
      r.status ?? "posted",
      r.source ?? "manual",
      r.hidden ?? false,
      r.mergedInto ?? null,
      r.rolledBack ? new Date() : null,
      r.updatedAt ?? null,
      r.amount ?? "-12.34",
    ],
  );
  return id;
}

async function transfer(s: Space, outflow: string, inflow: string): Promise<string> {
  const id = randomUUID();
  await db.owner.query("BEGIN");
  await db.owner.query(
    "INSERT INTO transactions.transfers (household_id, id, outflow_id, inflow_id) VALUES ($1, $2, $3, $4)",
    [s.id, id, outflow, inflow],
  );
  await db.owner.query(
    "UPDATE transactions.transactions SET transfer_id = $2 WHERE household_id = $1 AND id IN ($3, $4)",
    [s.id, id, outflow, inflow],
  );
  await db.owner.query("COMMIT");
  return id;
}

const post = (s: Space, sourceId: string, date = "2026-10-05", amount = "12.34") =>
  ledger.post(s.id, {
    source: { module: "transactions", id: sourceId },
    idempotencyKey: randomUUID(),
    operationDate: date,
    event: {
      type: "transfer",
      from: s.cash.id,
      to: s.external.id,
      amount: Money.of(amount, "EUR"),
    },
  });

/** Every journal and transaction row of the space with its row version: what the check must leave as it was. */
const contents = async (s: Space) =>
  (
    await db.owner.query(
      `SELECT 'e' AS t, id::text, xmin::text FROM ledger.entries WHERE household_id = $1
       UNION ALL SELECT 'b', account_id::text || day::text, xmin::text FROM ledger.daily_balances WHERE household_id = $1
       UNION ALL SELECT 't', id::text, xmin::text FROM transactions.transactions WHERE household_id = $1
       ORDER BY 1, 2`,
      [s.id],
    )
  ).rows;

const job = (schema: "accounts" | "transactions", s: Space, state: string, createdAt: Date) =>
  db.owner.query(
    `INSERT INTO ${schema}.jobs (household_id, name, dedupe_key, payload, heavy, state, attempts, created_at,
       finished_at)
     VALUES ($1, $2, $3, '{}', false, $4, 8, $5, CASE WHEN $4 IN ('done', 'dead') THEN now() END)`,
    [s.id, `${schema}.hand-off`, randomUUID(), state, createdAt],
  );

describe("ARC-11@accounts FR 23: every source event has a journal entry", () => {
  it("ARC-11@accounts FR 23: counts the posted rows without an entry in effect, and no row that needs none", async () => {
    const s = await space();
    await row(s); // never handed off
    await post(s, await row(s)); // handed off
    const reversed = await row(s);
    const entry = await post(s, reversed);
    await ledger.reverse(s.id, entry.id, randomUUID());
    const reposted = await row(s);
    const first = await post(s, reposted);
    await ledger.reverse(s.id, first.id, randomUUID());
    await post(s, reposted);
    // No entry of their own: «Очікує», merged, hidden manual, rolled back with its import, and a row just changed.
    await row(s, { status: "pending" });
    await row(s, { mergedInto: reposted });
    await row(s, { hidden: true });
    await row(s, { source: "imported", rolledBack: true });
    await row(s, { updatedAt: new Date(later()) });
    // A transfer has one entry, under its own id, for both rows.
    const [out, into] = [await row(s), await row(s, { amount: "12.34" })];
    await post(s, await transfer(s, out, into));
    const before = await contents(s);

    const run = await check({ spaces: [s.id] });

    expect(run.findings["missing-entry"]).toBe(2);
    expect(run.reported).toEqual([["missing-entry", 2]]);
    expect(run.failed).toBe(0);
    expect(await contents(s)).toEqual(before); // report only: nothing written
  });

  it("ARC-11@accounts FR 23: a transfer without its entry counts once", async () => {
    const s = await space();
    await transfer(s, await row(s), await row(s, { amount: "12.34" }));
    expect((await check({ spaces: [s.id] })).findings["missing-entry"]).toBe(1);
  });

  it("ARC-11@accounts FR 23: a transfer's fee is an event of its own: without its entry it counts", async () => {
    const s = await space();
    const out = await row(s);
    await post(s, await transfer(s, out, await row(s, { amount: "10" })), "2026-10-05", "10");
    expect((await check({ spaces: [s.id] })).findings["missing-entry"]).toBe(1);
    await post(s, out, "2026-10-05", "2.34"); // the fee, under the outflow's own id
    expect((await check({ spaces: [s.id] })).findings["missing-entry"]).toBe(0);
  });

  it("ARC-11@accounts FR 23: a row rolled back between the reads of its module and of the journal is no finding", async () => {
    const s = await space();
    const id = await row(s, { source: "imported" });
    const entry = await post(s, id);
    const real = sources()[1]!;
    let rolledBack = false;
    const racing: SourceEvents = {
      ...real,
      expected: async (...args) => {
        const page = await real.expected!(...args);
        if (!rolledBack) {
          rolledBack = true;
          await db.owner.query(
            "UPDATE transactions.transactions SET rolled_back_at = now() WHERE household_id = $1 AND id = $2",
            [s.id, id],
          );
          await ledger.reverse(s.id, entry.id, randomUUID());
        }
        return page;
      },
    };
    const run = await check({ spaces: [s.id], sources: [racing] });
    expect(run.reported).toEqual([]);
    expect(run.letters).toEqual([]);
  });

  it("ARC-11@accounts FR 23: a hand-off not done an hour after its write is counted, per module", async () => {
    const s = await space();
    const old = new Date();
    for (const schema of ["accounts", "transactions"] as const) {
      await job(schema, s, "dead", old);
      await job(schema, s, "queued", old);
      await job(schema, s, "done", old);
      await job(schema, s, "queued", new Date(later()));
    }
    const run = await check({ spaces: [s.id] });
    expect(run.findings["stuck-hand-off"]).toBe(4);
    expect(run.findings["missing-entry"]).toBe(0);
  });

  it("ARC-11@accounts FR 23: each space is read under its own isolation, and another's rows never count", async () => {
    const [a, b] = [await space(), await space()];
    await row(a);
    await row(b);
    await row(b);
    await job("accounts", b, "dead", new Date());
    const onlyA = await check({ spaces: [a.id] });
    expect(onlyA.findings["missing-entry"]).toBe(1);
    expect(onlyA.findings["stuck-hand-off"]).toBe(0);
    const [first] = sources().slice(1);
    const page = await first!.expected!(a.id, new Date(later()), null, 10);
    expect(page.sourceIds).toHaveLength(1);
    // The journal's own role answers for the bound space only: b's entry does not cover a's row.
    await post(b, page.sourceIds[0]!);
    expect((await check({ spaces: [a.id] })).findings["missing-entry"]).toBe(1);
    expect((await check({ spaces: [a.id, b.id] })).findings["missing-entry"]).toBe(3);
  });

  it("ARC-11@accounts FR 23: the letter gives kinds and counts only", async () => {
    const s = await space();
    const id = await row(s);
    const { letters } = await check({ spaces: [s.id] });
    expect(letters).toHaveLength(1);
    const letter = `${letters[0]!.subject}\n${letters[0]!.text}`;
    expect(letter).toContain("Записи-джерела без запису журналу: 1");
    for (const secret of [s.id, id, "12.34", "12,34", "EUR"]) expect(letter).not.toContain(secret);
  });

  it("ARC-11@accounts FR 23: a source that cannot be read fails that space's check, the other checks still report", async () => {
    const s = await space();
    await job("accounts", s, "dead", new Date());
    const broken: SourceEvents = {
      module: "transactions",
      expected: async () => Promise.reject(new Error("synthetic failure")),
      stuckHandOffs: async () => 0,
    };
    const run = await check({ spaces: [s.id], sources: [sources()[0]!, broken] });
    expect(run.failed).toBe(1);
    expect(run.findings["stuck-hand-off"]).toBe(1);
  });
});

describe("ARC-11@accounts FR 15: a back-dated operation", () => {
  it("ARC-11@accounts FR 15: changes the cached balances from its date on and marks the net worth snapshots stale", async () => {
    const s = await space();
    const reports = db.databases.for("reports");
    await post(s, randomUUID(), "2026-03-20", "100");
    await ledger.rebuildBalances(s.id);
    const reader = createSnapshotReader(reports, async () => "2026-03-31");
    const handler = reportsWorkerQueue(reports, async () => ({})).handlers.find(
      (x) => x.job.name === "reports.entry-recorded",
    )!;
    expect(reportsSubscriptions.some((x) => x.event === entryRecorded && x.job === handler.job)).toBe(true);
    await reports.inHousehold(s.id, (q) =>
      runPass(
        databaseSnapshotStore(q),
        s.id,
        async () => ({}),
        () => new Date(),
      ),
    );

    await post(s, randomUUID(), "2026-03-05", "7");

    const at = async (date: string) => (await ledger.balanceAt(s.id, s.external.id, date)).amount.toString();
    expect(await at("2026-03-04")).toBe("0");
    expect(await at("2026-03-05")).toBe("7");
    expect(await at("2026-03-19")).toBe("7");
    expect(await at("2026-03-20")).toBe("107");
    expect((await check({ spaces: [s.id], sources: [] })).reported).toEqual([]); // the cache agrees
    await reports.inHousehold(s.id, (q) => handler.run({ householdId: s.id } as never, q));
    for (const kind of ["net-worth", "history"] as const)
      expect(await reader.read(s.id, kind)).toMatchObject({ stale: true });
  });
});
