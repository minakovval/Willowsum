import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { mountApi } from "../src/api.ts";
import type { HouseholdQueryRunner } from "../src/platform/db/module-db.ts";
import { buildServer } from "../src/platform/process/server.ts";
import { categorizationTx } from "../src/modules/categorization/adapters/db/store.ts";
import { reviewRulesTx } from "../src/modules/categorization/adapters/db/review-rules.ts";
import {
  CATEGORIES_CHANGED_JOB,
  PAIRING_CHANGED_JOB,
  PAIRS_CHANGED_JOB,
} from "../src/modules/reports/adapters/queue/job.ts";
import { databaseSnapshotStore, markSnapshotsStale } from "../src/modules/reports/adapters/index.ts";
import { runPass } from "../src/modules/reports/application/index.ts";
import { createReportsRecovery } from "../src/modules/reports/index.ts";
import { transactionsTx } from "../src/modules/transactions/adapters/db/store.ts";
import { holdTx } from "../src/modules/transfer-matching/adapters/db/hold-store.ts";
import { refundTx } from "../src/modules/transfer-matching/adapters/db/refund-store.ts";
import { createTransferMatchingErasure } from "../src/modules/transfer-matching/index.ts";
import { fakeFlags, principalHeader, testAuthenticate } from "./http.ts";
import { leakNumber, leakText } from "./leak-text.ts";
import { setupRealModules, type RealModulesDatabase } from "./real-modules.ts";

/**
 * Security review of #2272 (ARC-10@accounts FR 2, #2212), the reviewer's tests: a scoped member leaves no trace and
 * learns nothing, the first read cannot flood the queue, every writer publishes in its own transaction and only the
 * space, and the new queue tables are erased. Every id and amount is synthetic.
 */
const TODAY = "2026-11-19";
const URLS = ["/v1/net-worth", "/v1/net-worth/history"] as const;

let db: RealModulesDatabase;
let app: ReturnType<typeof buildServer>;
let todayCalls = 0;

const get = (householdId: string, url: string, principal: { role?: string; scoped?: boolean } = {}) =>
  app.inject({
    method: "GET",
    url,
    headers: principalHeader({ userId: randomUUID(), householdId, ...principal }),
  });

const count = async (table: string, householdId: string): Promise<number> =>
  (await db.owner.query(`SELECT count(*)::int AS n FROM ${table} WHERE household_id = $1`, [householdId]))
    .rows[0].n as number;

const events = async (schema: string, householdId: string) =>
  (
    await db.owner.query(
      `SELECT event_name, payload FROM ${schema}.outbox_events WHERE household_id = $1 ORDER BY created_at`,
      [householdId],
    )
  ).rows as { event_name: string; payload: unknown }[];

const point = (date: string) => ({
  date,
  currency: "EUR",
  total: "4417.00",
  approximate: false,
  unavailableCount: 0,
  usesRates: false,
  assets: { currency: "EUR", total: "4417.00", approximate: false, unavailableCount: 0 },
  liabilities: { currency: "EUR", total: "0.00", approximate: false, unavailableCount: 0 },
});

async function computed(householdId: string, date = TODAY): Promise<void> {
  await db.databases.for("reports").inHousehold(householdId, async (q) => {
    await markSnapshotsStale(q, ["net-worth", "history"], () => new Date(Date.now() - 60_000));
    await runPass(
      databaseSnapshotStore(q),
      householdId,
      async (key) => (key.kind === "history" ? { points: [point(date)] } : point(date)),
      () => new Date(),
    );
  });
}

beforeAll(async () => {
  db = await setupRealModules(10);
  app = buildServer({
    readiness: async () => ({ ready: true }),
    api: (a) =>
      mountApi(a, {
        databases: db.databases,
        entitlements: "all-enabled",
        flags: fakeFlags(),
        authenticate: testAuthenticate,
        allowedOrigins: new Set(["http://localhost:5173"]),
        reports: {
          today: async () => {
            todayCalls += 1;
            return TODAY;
          },
        },
      }),
  });
  await app.ready();
});

beforeEach(() => {
  todayCalls = 0;
});

afterAll(async () => {
  await app?.close();
  await db?.close();
});

describe("Security review #2272: who reads the snapshots", () => {
  it("ARC-10@accounts FR 2 (П-5): a scoped editor, viewer or advisor gets the same 404 with and without a snapshot, nothing is read or queued", async () => {
    const empty = randomUUID();
    const full = randomUUID();
    await computed(full);
    const jobs = await count("reports.jobs", full);
    for (const url of URLS)
      for (const role of ["editor", "viewer", "advisor"]) {
        const shapes = [];
        for (const householdId of [empty, full]) {
          const res = await get(householdId, url, { role, scoped: true });
          expect(res.statusCode, `${role} ${url}`).toBe(404);
          // All but the ids of the request itself.
          const body = Object.entries(res.json() as Record<string, unknown>);
          shapes.push(body.filter(([key]) => key !== "supportId" && key !== "instance"));
        }
        expect(shapes[0]).toEqual(shapes[1]);
      }
    expect(todayCalls).toBe(0);
    expect(await count("reports.snapshot_states", empty)).toBe(0);
    expect(await count("reports.jobs", empty)).toBe(0);
    expect(await count("reports.jobs", full)).toBe(jobs);
  });

  it("ARC-10@accounts FR 2 (П-5): the scope is checked on every request — a member scoped after a read gets 404 at once", async () => {
    const h = randomUUID();
    await computed(h);
    for (const url of URLS) {
      const before = await get(h, url, { role: "advisor" });
      expect(before.statusCode).toBe(200);
      expect(before.body).toContain("4417");
      const after = await get(h, url, { role: "advisor", scoped: true });
      expect(after.statusCode).toBe(404);
      expect(leakText(after.body)).not.toMatch(leakNumber("4417"));
    }
  });

  it("ARC-10@accounts FR 2: a value computed for another day is not served as today's and queues nothing", async () => {
    const h = randomUUID();
    await computed(h, "2026-11-18");
    const jobs = await count("reports.jobs", h);
    const res = await get(h, "/v1/net-worth");
    expect(res.json()).toMatchObject({ available: false, stale: true, value: null });
    expect(leakText(res.body)).not.toMatch(leakNumber("4417"));
    expect(await count("reports.jobs", h)).toBe(jobs);
  });
});

describe("Security review #2272: the first read cannot flood the queue", () => {
  it("ARC-10@accounts FR 2: a viewer's loop leaves the mark and its one job as the first read made them", async () => {
    const h = randomUUID();
    const mark = async () =>
      (
        await db.owner.query(
          "SELECT kind, stale_since, changed_at FROM reports.snapshot_states WHERE household_id = $1",
          [h],
        )
      ).rows;
    await get(h, "/v1/net-worth", { role: "viewer" });
    const first = await mark();
    expect(first).toHaveLength(1);
    for (let i = 0; i < 15; i += 1)
      expect((await get(h, "/v1/net-worth", { role: "viewer" })).statusCode).toBe(200);
    expect(await mark()).toEqual(first);
    expect(await count("reports.jobs", h)).toBe(1);
  });

  it("ARC-10@accounts FR 2: 40 simultaneous first reads all answer and leave one mark and no more than a few jobs", async () => {
    const h = randomUUID();
    const all = await Promise.all(Array.from({ length: 40 }, () => get(h, "/v1/net-worth")));
    expect(all.map((r) => r.statusCode)).toEqual(Array(40).fill(200));
    expect(await count("reports.snapshot_states", h)).toBe(1);
    // A job per distinct earliest moment among the transactions open at once (the pool's size bounds them).
    expect(await count("reports.jobs", h)).toBeLessThanOrEqual(10);
  });
});

describe("Security review #2272: every writer publishes in its own transaction, and only the space", () => {
  /** Runs `change` rolled back (no event), then committed (exactly one, with an empty body). */
  async function publishesOnce(
    module: string,
    schema: string,
    name: string,
    h: string,
    change: (q: HouseholdQueryRunner) => Promise<unknown>,
  ): Promise<void> {
    const before = await events(schema, h);
    const run = db.databases.for(module);
    await expect(
      run.inHousehold(h, async (q) => {
        await change(q);
        throw new Error("synthetic");
      }),
    ).rejects.toThrow("synthetic");
    expect(await events(schema, h)).toEqual(before);
    await run.inHousehold(h, change);
    expect((await events(schema, h)).slice(before.length)).toEqual([{ event_name: name, payload: {} }]);
  }

  it("ARC-10@accounts FR 2 (#2212): each write of a transaction's category", async () => {
    const h = randomUUID();
    const [t, t2, a, b, rule] = [randomUUID(), randomUUID(), randomUUID(), randomUUID(), randomUUID()];
    const once = (change: (q: HouseholdQueryRunner) => Promise<unknown>) =>
      publishesOnce("categorization", "categorization", "categorization.categories-changed", h, change);
    await once((q) => categorizationTx(q).insert(h, t, { categoryId: a, source: "bank" }));
    await once((q) => categorizationTx(q).update(h, t, { categoryId: b, source: "bank" }, 2));
    await once((q) => categorizationTx(q).move(h, b, a));
    let applied: Awaited<ReturnType<ReturnType<typeof reviewRulesTx>["applyRuleCategory"]>> = [];
    await once(async (q) => {
      applied = await reviewRulesTx(q).applyRuleCategory(h, [t, t2], b, rule);
    });
    expect(applied).toHaveLength(2);
    await once((q) =>
      reviewRulesTx(q).restoreCategories(
        h,
        applied.map((i) => ({ ...i, afterVersion: 1, categoryChanged: true })),
      ),
    );
  });

  it("ARC-10@accounts FR 2 (#2212): each confirmed and undone pair", async () => {
    const h = randomUUID();
    const [a, b, c, d] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
    const once = (change: (q: HouseholdQueryRunner) => Promise<unknown>) =>
      publishesOnce("transfer-matching", "transfer_matching", "transfer-matching.pairs-changed", h, change);
    await once((q) => holdTx(q).insert(h, a, b));
    await once((q) => holdTx(q).take(h, a));
    await once((q) => refundTx(q).insert(h, c, d));
    await once((q) => refundTx(q).take(h, c));
  });

  it.each(["not-transfer", "one-sided", "split", "hide", "show"] as const)(
    "ARC-10@accounts FR 2 (#2212): a transaction's «%s» with its hand-off; the masked audit values stay out of the event",
    async (action) => {
      const h = randomUUID();
      await publishesOnce("transactions", "transactions", "transactions.pairing-changed", h, (q) =>
        transactionsTx(q).enqueueHandOff(h, {
          transactionId: randomUUID(),
          actorAccountId: null,
          action,
          version: 2,
          audit: [{ field: "hidden", before: "false", after: "true", sensitive: false }],
        }),
      );
    },
  );
});

describe("Security review #2272: the queue of transfer-matching and the recovery", () => {
  it("NFR-16: the erasure of a space deletes its events and jobs of transfer-matching, and only its own", async () => {
    const [h, other] = [randomUUID(), randomUUID()];
    for (const space of [h, other]) {
      await db.databases
        .for("transfer-matching")
        .inHousehold(space, (q) => holdTx(q).insert(space, randomUUID(), randomUUID()));
      await db.owner.query(
        `INSERT INTO transfer_matching.jobs (household_id, name, dedupe_key, payload) VALUES ($1, 'x.synthetic', 'k', '{}')`,
        [space],
      );
    }
    await createTransferMatchingErasure(db.databases.for("transfer-matching")).eraseHousehold(h);
    for (const table of ["outbox_events", "jobs", "hold_pairs"]) {
      expect(await count(`transfer_matching.${table}`, h), table).toBe(0);
      expect(await count(`transfer_matching.${table}`, other), table).toBe(1);
    }
  });

  it("ARC-10@accounts FR 2: the daily recovery brings back the dead marks of the three new events", async () => {
    const h = randomUUID();
    for (const job of [CATEGORIES_CHANGED_JOB, PAIRS_CHANGED_JOB, PAIRING_CHANGED_JOB])
      await db.owner.query(
        `INSERT INTO reports.jobs (household_id, name, dedupe_key, payload, state, attempts, finished_at)
         VALUES ($1, $2, 'k', '{}', 'dead', 8, now())`,
        [h, job.name],
      );
    expect(await createReportsRecovery(db.databases.for("reports"), async () => [h]).run()).toBe(3);
  });
});
