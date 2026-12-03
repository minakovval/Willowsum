import { randomUUID } from "node:crypto";
import { Money } from "@willowsum/domain-kernel";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createLedger, type Ledger, type LedgerAccount } from "../src/modules/ledger/index.ts";
import { setupRealModules, type RealModulesDatabase } from "./real-modules.ts";

/**
 * NFR-05@PoC on a real PostgreSQL: the double-entry journal (FR 3, AC1), its append-only guarantee and the audit
 * log's (FR 4), a repeated event (FR 8), and server-side scope at the query level (FR 2). Spaces and ids are
 * random; amounts are synthetic; the event sequences come from a fixed seed, so a failure repeats.
 */

let db: RealModulesDatabase;
let ledger: Ledger;

beforeAll(async () => {
  db = await setupRealModules(7);
  ledger = createLedger(db.databases.for("ledger"));
});

afterAll(async () => {
  await db?.close();
});

const eur = (amount: string) => Money.of(amount, "EUR");
const code = (p: Promise<unknown>) =>
  p.then(
    () => "ok",
    (e: { code?: string }) => e.code ?? String(e),
  );

/** Small deterministic generator (mulberry32). */
function seeded(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface Space {
  householdId: string;
  cash: LedgerAccount;
  savings: LedgerAccount;
  asset: LedgerAccount;
  liability: LedgerAccount;
  expense: LedgerAccount;
}

async function space(): Promise<Space> {
  const householdId = randomUUID();
  const open = (type: "asset" | "liability" | "expense") =>
    ledger.openAccount(householdId, { module: "accounts", id: randomUUID() }, { type, currency: "EUR" });
  return {
    householdId,
    cash: await open("asset"),
    savings: await open("asset"),
    asset: await open("asset"),
    liability: await open("liability"),
    expense: await open("expense"),
  };
}

const post = (s: Space, event: Parameters<Ledger["post"]>[1]["event"], key: string = randomUUID()) =>
  ledger.post(s.householdId, {
    source: { module: "transactions", id: randomUUID() },
    idempotencyKey: key,
    operationDate: "2026-06-15",
    event,
  });

const asLedger = (householdId: string, statements: [string, unknown[]][]) =>
  code(
    db.databases.for("ledger").inHousehold(householdId, async (q) => {
      for (const [sql, values] of statements) await q.query(sql, values);
    }),
  );

describe("NFR-05@PoC FR 3: one double-entry journal; every operation's postings sum to zero", () => {
  it("NFR-05@PoC AC1: an arbitrary sequence of events leaves every entry and the whole journal at zero", async () => {
    const s = await space();
    const rnd = seeded(20260615);
    const amount = () => {
      const cents = Math.floor(rnd() * 99_999) + 1;
      return eur(`${Math.floor(cents / 100)}.${String(cents % 100).padStart(2, "0")}`);
    };
    const kinds = [
      () => ({ type: "transaction" as const, account: s.cash.id, amount: amount() }),
      () => ({ type: "transaction" as const, account: s.cash.id, amount: amount().negated() }),
      () => ({ type: "transfer" as const, from: s.cash.id, to: s.savings.id, amount: amount() }),
      () => ({ type: "asset-purchase" as const, asset: s.asset.id, account: s.cash.id, amount: amount() }),
      () => ({ type: "asset-revaluation" as const, asset: s.asset.id, change: amount() }),
      () => ({ type: "asset-revaluation" as const, asset: s.asset.id, change: amount().negated() }),
      () => ({ type: "balance-adjustment" as const, account: s.savings.id, amount: amount() }),
    ];
    const made = [];
    for (let i = 0; i < 40; i += 1) made.push(await post(s, kinds[Math.floor(rnd() * kinds.length)]!()));
    // A change and a deletion go through reversals, which are entries too.
    await ledger.reverse(s.householdId, made[3]!.id, randomUUID());
    await ledger.correct(s.householdId, made[5]!.id, {
      source: { module: "transactions", id: randomUUID() },
      idempotencyKey: randomUUID(),
      operationDate: "2026-06-15",
      event: { type: "transaction", account: s.cash.id, amount: eur("12.34") },
    });

    // Every posting is a debit leg (+amount) and a credit leg (-amount); the legs of each entry sum to zero.
    const legs = `SELECT entry_id, amount AS signed FROM ledger.postings WHERE household_id = $1
                  UNION ALL SELECT entry_id, -amount FROM ledger.postings WHERE household_id = $1`;
    const perEntry = await db.owner.query(
      `SELECT entry_id, sum(signed)::text AS net FROM (${legs}) l GROUP BY entry_id`,
      [s.householdId],
    );
    expect(perEntry.rows.length).toBeGreaterThanOrEqual(42);
    for (const row of perEntry.rows) expect(eur(row.net).isZero(), row.entry_id).toBe(true);
    const total = await db.owner.query(`SELECT coalesce(sum(signed), 0)::text AS net FROM (${legs}) l`, [
      s.householdId,
    ]);
    expect(eur(total.rows[0].net).isZero()).toBe(true);
  });

  it("NFR-05@PoC FR 3: an unbalanced set is refused by the database and nothing is stored", async () => {
    const s = await space();
    const id = randomUUID();
    const result = await asLedger(s.householdId, [
      [
        `INSERT INTO entries (household_id, id, source_module, source_id, event_type, operation_date,
           rules_version, idempotency_key) VALUES ($1, $2::uuid, 'transactions', $2::uuid, 'transfer', '2026-06-15', 1, $2::uuid::text)`,
        [s.householdId, id],
      ],
    ]);
    expect(result).not.toBe("ok");
    const n = await db.owner.query(`SELECT count(*)::int AS n FROM ledger.entries WHERE household_id = $1`, [
      s.householdId,
    ]);
    expect(n.rows[0].n).toBe(0);
  });
});

describe("NFR-05@PoC FR 4: the posting journal and the audit log only grow", () => {
  it("NFR-05@PoC FR 4: UPDATE and DELETE of an entry or a posting are refused, even for the owner", async () => {
    const s = await space();
    const entry = await post(s, { type: "transfer", from: s.cash.id, to: s.savings.id, amount: eur("10") });
    const statements = [
      `UPDATE ledger.postings SET amount = amount + 1 WHERE household_id = $1`,
      `DELETE FROM ledger.postings WHERE household_id = $1`,
      `UPDATE ledger.entries SET operation_date = '2020-01-01' WHERE household_id = $1`,
      `DELETE FROM ledger.entries WHERE household_id = $1`,
    ];
    for (const sql of statements) {
      expect(await code(db.owner.query(sql, [s.householdId])), sql).not.toBe("ok");
      expect(
        await asLedger(s.householdId, [[sql.replace("ledger.", ""), [s.householdId]]]),
        `ledger role: ${sql}`,
      ).not.toBe("ok");
    }
    const kept = await db.owner.query(`SELECT amount::text FROM ledger.postings WHERE entry_id = $1`, [
      entry.id,
    ]);
    expect(kept.rows).toEqual([{ amount: "10.000000000000000000" }]);
  });

  it("NFR-05@PoC FR 4: a correction is a reversing entry; the original stays", async () => {
    const s = await space();
    const first = await post(s, { type: "transaction", account: s.cash.id, amount: eur("-50") });
    const { reversal } = await ledger.correct(s.householdId, first.id, {
      source: { module: "transactions", id: randomUUID() },
      idempotencyKey: randomUUID(),
      operationDate: "2026-06-15",
      event: { type: "transaction", account: s.cash.id, amount: eur("-70") },
    });
    expect(reversal.reversesEntryId).toBe(first.id);
    const n = await db.owner.query(`SELECT count(*)::int AS n FROM ledger.entries WHERE id = $1`, [first.id]);
    expect(n.rows[0].n).toBe(1);
  });

  it("NFR-05@PoC FR 4: an audit row cannot be changed or deleted by the module role or the owner", async () => {
    const householdId = randomUUID();
    const entityId = randomUUID();
    await db.databases.for("audit").inHousehold(householdId, async (q) => {
      await q.query(
        `INSERT INTO entries (household_id, actor_kind, actor_id, channel, entity_type, entity_id, action, changes)
         VALUES ($1, 'system', NULL, 'system', 'probe', $2, 'create', '[]'::jsonb)`,
        [householdId, entityId],
      );
    });
    const asAudit = (sql: string) =>
      code(
        db.databases
          .for("audit")
          .inHousehold(householdId, async (q) => void (await q.query(sql, [householdId]))),
      );
    expect(await asAudit(`UPDATE entries SET action = 'delete' WHERE household_id = $1`)).not.toBe("ok");
    expect(await asAudit(`DELETE FROM entries WHERE household_id = $1`)).not.toBe("ok");
    expect(
      await code(
        db.owner.query(`UPDATE audit.entries SET action = 'delete' WHERE household_id = $1`, [householdId]),
      ),
    ).toBe("42501");
    expect(
      await code(db.owner.query(`DELETE FROM audit.entries WHERE household_id = $1`, [householdId])),
    ).toBe("42501");
    const n = await db.owner.query(`SELECT count(*)::int AS n FROM audit.entries WHERE household_id = $1`, [
      householdId,
    ]);
    expect(n.rows[0].n).toBe(1);
  });
});

describe("NFR-05@PoC FR 8: the same financial event sent again creates no new postings", () => {
  it("NFR-05@PoC FR 8: a repeat, sequential and simultaneous, returns the first entry and adds no postings", async () => {
    const s = await space();
    const key = randomUUID();
    const event = { type: "transfer" as const, from: s.cash.id, to: s.savings.id, amount: eur("100") };
    const source = { module: "transactions", id: randomUUID() };
    const send = () =>
      ledger.post(s.householdId, { source, idempotencyKey: key, operationDate: "2026-06-15", event });
    const first = await send();
    const batch = await Promise.all(Array.from({ length: 8 }, send));
    for (const again of batch) expect(again.id).toBe(first.id);
    const rows = await db.owner.query(
      `SELECT (SELECT count(*)::int FROM ledger.entries WHERE household_id = $1) AS entries,
              (SELECT count(*)::int FROM ledger.postings WHERE household_id = $1) AS postings`,
      [s.householdId],
    );
    expect(rows.rows[0]).toEqual({ entries: 1, postings: 1 });
    expect((await ledger.balanceAt(s.householdId, s.savings.id, "2026-12-31")).toDecimalString()).toBe("100");
  });
});

describe("NFR-05@PoC FR 2: access is decided on the server, at the level of the database query", () => {
  it("NFR-05@PoC FR 2: a query bound to one space sees nothing of another space, whatever the SQL asks", async () => {
    const a = await space();
    const b = await space();
    await post(a, { type: "transfer", from: a.cash.id, to: a.savings.id, amount: eur("5") });
    await post(b, { type: "transfer", from: b.cash.id, to: b.savings.id, amount: eur("7") });
    const seen = await db.databases.for("ledger").inHousehold(a.householdId, async (q) => {
      const all = await q.query(`SELECT DISTINCT household_id FROM entries`);
      const other = await q.query(`SELECT count(*)::int AS n FROM entries WHERE household_id = $1`, [
        b.householdId,
      ]);
      return {
        spaces: all.rows.map((r) => String(r["household_id"])),
        other: other.rows[0]?.["n"],
      };
    });
    expect(seen).toEqual({ spaces: [a.householdId], other: 0 });
    expect(
      await asLedger(a.householdId, [
        [
          `INSERT INTO entries (household_id, id, source_module, source_id, event_type, operation_date, rules_version, idempotency_key)
           VALUES ($1, $2::uuid, 'transactions', $2::uuid, 'transfer', '2026-06-15', 1, 'x')`,
          [b.householdId, randomUUID()],
        ],
      ]),
    ).not.toBe("ok");
  });
});
