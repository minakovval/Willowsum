import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Money } from "@willowsum/domain-kernel";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";
import { createAuditLog, type AuditLog } from "../src/modules/audit/index.ts";
import type { HouseholdSpaces } from "../src/modules/household/index.ts";
import { createLedger } from "../src/modules/ledger/index.ts";
import { createLiabilities, type CardStatement, type Liabilities } from "../src/modules/liabilities/index.ts";

/** Security review of #2211: audit, serialised writes, kind, row policy and the cascade of `card_statements`. */
let db: RealModulesDatabase;
let spaces: HouseholdSpaces;
let audit: AuditLog;
let liabilities: Liabilities;

const eur = (amount: string) => Money.of(amount, "EUR");
const statement = (balance: string, statementDate = "2026-09-15"): CardStatement => ({
  statementDate,
  dueDate: "2026-10-10",
  balance: eur(balance),
  minimumPayment: eur("40"),
});

async function spaceWithCard() {
  const actorAccountId = randomUUID();
  const { householdId } = await spaces.ensureFirstSpace({
    accountId: actorAccountId,
    displayName: "Олена Синтетична",
  });
  const accountId = randomUUID();
  await liabilities.register(householdId, {
    actorAccountId,
    accountId,
    terms: { kind: "credit-card", currency: "EUR", creditLimit: "5000" },
  });
  const record = (value: CardStatement) =>
    liabilities.recordStatement(householdId, { actorAccountId, accountId, statement: value });
  const updates = async () => {
    const liability = await liabilities.forAccount(householdId, accountId);
    const entries = await audit.entriesFor(householdId, { type: "liabilities.liability", id: liability!.id });
    return entries.filter((e) => e.action === "update");
  };
  return { householdId, actorAccountId, accountId, record, updates };
}

const count = async (householdId: string) =>
  (
    await db.owner.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM liabilities.card_statements WHERE household_id = $1`,
      [householdId],
    )
  ).rows[0]!.n;

beforeAll(async () => {
  db = await setupRealModules(6);
  spaces = householdSpaces(db);
  audit = createAuditLog(db.databases.for("audit"));
  liabilities = createLiabilities(db.databases.for("liabilities"), audit);
});

afterAll(async () => {
  await db?.close();
});

describe("SEC #2211: card statements", () => {
  it("FIN-14@accounts FR 3: every change of a statement is audited with its actor, before and after; the same figures write nothing", async () => {
    const card = await spaceWithCard();
    expect((await card.record(statement("100"))).kind).toBe("recorded");
    expect((await card.record(statement("100.00"))).kind).toBe("unchanged");
    expect((await card.record(statement("250"))).kind).toBe("recorded");
    const entries = await card.updates();
    expect(entries).toHaveLength(2);
    const balances = entries.map((e) => e.changes.find((c) => c.field === "statement.balance"));
    expect(balances).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ before: null, after: "100" }),
        expect.objectContaining({ before: "100", after: "250" }),
      ]),
    );
    expect(JSON.stringify(entries)).toContain(card.actorAccountId);
  });

  it("FIN-14@accounts FR 3: writes at once are one after the other: the audit entries are one chain ending in the stored figure", async () => {
    const card = await spaceWithCard();
    const amounts = ["101", "102", "103", "104", "105", "106"];
    await Promise.all(amounts.map((a) => card.record(statement(a))));
    const steps = (await card.updates()).map((e) => e.changes.find((c) => c.field === "statement.balance")!);
    expect(steps).toHaveLength(amounts.length);
    const next = new Map(steps.map((s) => [s.before, s.after]));
    expect(next.size).toBe(amounts.length);
    let last: string | null = null;
    for (let i = 0; i < amounts.length; i++) last = next.get(last) ?? null;
    const shown = await liabilities.latestStatements(card.householdId, [card.accountId]);
    expect(shown.get(card.accountId)!.balance.toDecimalString()).toBe(last);
  });

  it("FIN-14@accounts FR 3, FR 4: a loan has no statement", async () => {
    const card = await spaceWithCard();
    await liabilities.changeKind(card.householdId, {
      actorAccountId: card.actorAccountId,
      accountId: card.accountId,
      kind: "loan",
      today: "2026-09-20",
    });
    expect(await card.record(statement("100"))).toEqual({ kind: "not-found" });
    expect(await count(card.householdId)).toBe(0);
  });

  it("the database refuses another space's statements to the module role: read, insert, update, delete", async () => {
    const [mine, theirs] = [await spaceWithCard(), await spaceWithCard()];
    await theirs.record(statement("300"));
    const module = db.databases.for("liabilities");
    const read = await module.inHousehold(mine.householdId, (q) => q.query(`SELECT 1 FROM card_statements`));
    expect(read.rows).toEqual([]);
    for (const sql of [`UPDATE card_statements SET balance = 9999`, `DELETE FROM card_statements`])
      expect((await module.inHousehold(mine.householdId, (q) => q.query(sql))).rowCount).toBe(0);
    await expect(
      module.inHousehold(mine.householdId, (q) =>
        q.query(
          `INSERT INTO card_statements (household_id, account_id, statement_date, due_date, currency, balance, minimum_payment)
           VALUES ($1, $2, '2026-08-15', '2026-08-28', 'EUR', 1, 0)`,
          [theirs.householdId, theirs.accountId],
        ),
      ),
    ).rejects.toMatchObject({ code: "42501" });
    expect(await count(theirs.householdId)).toBe(1);
  });

  it("NFR-12: the previous code's erasure (it deletes only `liabilities`) removes the statements too", async () => {
    const card = await spaceWithCard();
    await card.record(statement("100"));
    await db.databases
      .for("liabilities")
      .inHousehold(card.householdId, (q) =>
        q.query(`DELETE FROM liabilities WHERE household_id = $1`, [card.householdId]),
      );
    expect(await count(card.householdId)).toBe(0);
  });

  it("FIN-14@accounts FR 3: a reversed purchase on the card is not a payment", async () => {
    const { householdId } = await spaceWithCard();
    const ledger = createLedger(db.databases.for("ledger"));
    const card = await ledger.openAccount(
      householdId,
      { module: "accounts", id: randomUUID() },
      { type: "liability", currency: "EUR" },
    );
    const purchase = await ledger.post(householdId, {
      source: { module: "transactions", id: randomUUID() },
      idempotencyKey: randomUUID(),
      operationDate: "2026-09-20",
      event: { type: "transaction", account: card.id, amount: eur("-70") },
    });
    // The reversal debits the card on the same date.
    await ledger.reverse(householdId, purchase.id, randomUUID());
    const paid = await ledger.debitedBetween(
      householdId,
      card.id,
      { after: "2026-09-15", through: "2026-10-10" },
      ["opening-balance", "balance-adjustment"],
    );
    expect(paid.toDecimalString()).toBe("0");
  });

  it("FIN-14@accounts FR 3: the audit entry of a replaced statement names its date", async () => {
    const card = await spaceWithCard();
    await card.record(statement("100"));
    await card.record(statement("250"));
    for (const entry of await card.updates())
      expect(entry.changes.find((c) => c.field === "statement.statementDate")?.after).toBe("2026-09-15");
  });
});
