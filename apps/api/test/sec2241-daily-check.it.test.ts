import { randomUUID } from "node:crypto";
import { Money } from "@willowsum/domain-kernel";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readOnlyModuleDatabase } from "../scripts/lib/ledger-integrity.ts";
import { createAccountsSourceEvents } from "../src/modules/accounts/index.ts";
import { createAuditLog } from "../src/modules/audit/index.ts";
import {
  createLedger,
  createLedgerIntegrityCheck,
  type Ledger,
  type SourceEvents,
} from "../src/modules/ledger/index.ts";
import { createTransactionsSourceEvents } from "../src/modules/transactions/index.ts";
import type { ModuleDatabase } from "../src/platform/db/module-db.ts";
import { exportedText, testTelemetryForFile } from "../src/platform/telemetry/testing.ts";
import { schedulerDailyTasks } from "../src/wiring.ts";
import { setupRealModules, type RealModulesDatabase } from "./real-modules.ts";

/**
 * Security review of #2241 (ARC-11@accounts FR 23, ARC-03 FR 2): the daily check of the journal's sources only reads,
 * each of its queries filters by the space itself (not only through the row policy), and it is part of the scheduled
 * task. Synthetic data only; the check runs two hours «later» than the rows.
 */
const telemetry = testTelemetryForFile();
let db: RealModulesDatabase;
let ledger: Ledger;
const HOUR = 3_600_000;
const later = () => Date.now() + 2 * HOUR;

beforeAll(async () => {
  db = await setupRealModules(2);
  ledger = createLedger(db.databases.for("ledger"));
});
afterAll(async () => {
  await db?.close();
});

type Databases = (module: string) => ModuleDatabase;
const moduleRoles: Databases = (module) => db.databases.for(module);
/** A superuser's READ ONLY transactions: no row policy applies, and PostgreSQL refuses any write (25006). */
const readOnlyNoPolicies: Databases = (module) =>
  readOnlyModuleDatabase(db.owner as never, module) as unknown as ModuleDatabase;

async function check(spaces: readonly string[], databases: Databases = moduleRoles) {
  const sources: SourceEvents[] = [
    createAccountsSourceEvents(databases("accounts")),
    createTransactionsSourceEvents(databases("transactions")),
  ];
  let failed = 0;
  const findings = await createLedgerIntegrityCheck(
    databases("ledger"),
    async () => spaces,
    () => undefined,
    (n) => {
      failed = n;
    },
    undefined,
    sources.map((s) => ({
      ...s,
      // No clock without `alerts` (whose claim is a write): the hour of grace is moved here.
      ...(s.expected && {
        expected: (h: string, _before: Date, after: string | null, limit: number) =>
          s.expected!(h, new Date(later()), after, limit),
      }),
      stuckHandOffs: (h: string) => s.stuckHandOffs(h, new Date(later())),
    })),
  ).run();
  return { missing: findings["missing-entry"], stuck: findings["stuck-hand-off"], failed };
}

async function row(
  space: string,
  r: { amount?: string; currency?: string; source?: string; hidden?: boolean; updatedAt?: Date } = {},
): Promise<string> {
  const id = randomUUID();
  await db.owner.query(
    `INSERT INTO transactions.transactions
       (household_id, id, account_id, subaccount_id, amount, currency, occurred_on, status, source, hidden,
        updated_at, split_needs_review, version)
     VALUES ($1, $2, $3, $4, $5, $6, '2026-10-05', 'posted', $7, $8, coalesce($9, now()), false, 1)`,
    [
      space,
      id,
      randomUUID(),
      randomUUID(),
      r.amount ?? "-12.34",
      r.currency ?? "EUR",
      r.source ?? "manual",
      r.hidden ?? false,
      r.updatedAt ?? null,
    ],
  );
  return id;
}

async function post(space: string, sourceId: string, module = "transactions") {
  const open = () =>
    ledger.openAccount(space, { module: "accounts", id: randomUUID() }, { type: "asset", currency: "EUR" });
  const [from, to] = [await open(), await open()];
  return ledger.post(space, {
    source: { module, id: sourceId },
    idempotencyKey: randomUUID(),
    operationDate: "2026-10-05",
    event: { type: "transfer", from: from.id, to: to.id, amount: Money.of("12.34", "EUR") },
  });
}

const job = (schema: string, space: string, name: string, state: string, createdAt = new Date()) =>
  db.owner.query(
    `INSERT INTO ${schema}.jobs (household_id, name, dedupe_key, payload, state, created_at, lease_owner,
       lease_until, finished_at)
     VALUES ($1, $2, $3, '{}', $4, $5, CASE WHEN $4 = 'running' THEN gen_random_uuid() END,
       CASE WHEN $4 = 'running' THEN now() END, CASE WHEN $4 IN ('done', 'dead') THEN now() END)`,
    [space, name, randomUUID(), state, createdAt],
  );

describe("ARC-11@accounts FR 23, ARC-03 FR 2: the check reads one space at a time and never writes", () => {
  it("every query runs in a READ ONLY transaction and filters by the space without the row policy", async () => {
    const [a, b] = [randomUUID(), randomUUID()];
    const unposted = await row(a);
    await post(a, await row(a));
    await row(b);
    await row(b);
    await post(b, unposted); // another space's entry never covers this space's row
    await job("transactions", a, "transactions.hand-off", "dead");
    await job("transactions", b, "transactions.hand-off", "dead");
    await job("accounts", b, "accounts.hand-off", "queued");
    expect(await check([a], readOnlyNoPolicies)).toEqual({ missing: 1, stuck: 1, failed: 0 });
    expect(await check([b], readOnlyNoPolicies)).toEqual({ missing: 2, stuck: 2, failed: 0 });
  });
});

describe("ARC-11@accounts FR 23: what the check must not miss or invent", () => {
  it("an entry of another source module with the same id does not cover the row", async () => {
    const a = randomUUID();
    await post(a, await row(a), "accounts");
    expect((await check([a])).missing).toBe(1);
  });

  it("a hidden imported row keeps its entry (FIN-03 FR 17), so without one it is counted", async () => {
    const a = randomUUID();
    await row(a, { source: "imported", hidden: true });
    expect((await check([a])).missing).toBe(1);
  });

  it("a transfer in two currencies has no fee entry, so only its own entry is expected", async () => {
    const a = randomUUID();
    const [out, into] = [await row(a), await row(a, { amount: "500", currency: "UAH" })];
    const id = randomUUID();
    await db.owner.query("BEGIN");
    await db.owner.query(
      `INSERT INTO transactions.transfers (household_id, id, outflow_id, inflow_id) VALUES ($1, $2, $3, $4)`,
      [a, id, out, into],
    );
    await db.owner.query(
      "UPDATE transactions.transactions SET transfer_id = $2 WHERE household_id = $1 AND id IN ($3, $4)",
      [a, id, out, into],
    );
    await db.owner.query("COMMIT");
    expect((await check([a])).missing).toBe(1);
    await post(a, id);
    expect((await check([a])).missing).toBe(0);
  });

  it("a hand-off left running is stuck; another job of the queue is not a hand-off", async () => {
    const a = randomUUID();
    await job("transactions", a, "transactions.hand-off", "running");
    await job("transactions", a, "transactions.other", "dead");
    expect((await check([a])).stuck).toBe(1);
  });

  it("the scheduled task runs the source checks: its log event names the kind and the number only", async () => {
    const a = randomUUID();
    const old = new Date(Date.now() - 2 * HOUR);
    const id = await row(a, { updatedAt: old });
    await job("accounts", a, "accounts.hand-off", "dead", old);
    const letters: string[] = [];
    const task = schedulerDailyTasks({
      databases: db.databases,
      audit: createAuditLog(db.databases.for("audit")),
      spaces: { spaceIds: async () => [a], membershipOf: async () => null },
      alertMail: {
        to: "owner@example.com",
        mail: {
          send: async (m: { subject: string; text: string }) => {
            letters.push(`${m.subject}\n${m.text}`);
          },
        },
      },
    } as unknown as Parameters<typeof schedulerDailyTasks>[0]).find(
      (t) => t.name === "ledger.integrity-check",
    )!;
    await task.run();
    const log = await exportedText(telemetry);
    expect(letters).toHaveLength(1);
    expect(letters[0]).toContain("Записи-джерела без запису журналу: 1.");
    expect(letters[0]).toContain("Задачі передачі в журнал, не виконані понад годину: 1.");
    expect(log).toContain("missing-entry");
    expect(log).toContain("stuck-hand-off");
    expect(log).not.toContain("ws.telemetry.redacted");
    for (const secret of [a, id, "12.34", "EUR"]) expect(log + letters[0]).not.toContain(secret);
  });
});
