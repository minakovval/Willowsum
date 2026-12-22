import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Money } from "@willowsum/domain-kernel";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";
import { createAuditLog } from "../src/modules/audit/index.ts";
import type { HouseholdSpaces } from "../src/modules/household/index.ts";
import { createLedger, type Ledger } from "../src/modules/ledger/index.ts";
import {
  createLiabilities,
  createLiabilitiesErasure,
  type CardStatement,
  type Liabilities,
} from "../src/modules/liabilities/index.ts";

/**
 * FIN-14@accounts FR 3, the two halves the card's statement is read from: what was put on a card in a window of dates
 * (`ledger.debitedBetween`) and the statements typed from the bank (`liabilities`). Real PostgreSQL, synthetic data.
 */
let db: RealModulesDatabase;
let spaces: HouseholdSpaces;
let ledger: Ledger;
let liabilities: Liabilities;

const eur = (amount: string) => Money.of(amount, "EUR");

async function newSpace() {
  const accountId = randomUUID();
  const { householdId } = await spaces.ensureFirstSpace({ accountId, displayName: "Олена Синтетична" });
  return { accountId, householdId };
}

beforeAll(async () => {
  db = await setupRealModules(4);
  spaces = householdSpaces(db);
  ledger = createLedger(db.databases.for("ledger"));
  liabilities = createLiabilities(db.databases.for("liabilities"), createAuditLog(db.databases.for("audit")));
});

afterAll(async () => {
  await db?.close();
});

describe("FIN-14@accounts: what was put on a card in a window", () => {
  it("FIN-14@accounts FR 3: after the first date up to the last one; no opening balance, correction or reversed entry; nothing from another space", async () => {
    const { householdId } = await newSpace();
    const open = (type: "asset" | "liability") =>
      ledger.openAccount(householdId, { module: "accounts", id: randomUUID() }, { type, currency: "EUR" });
    const current = await open("asset");
    const card = await open("liability");
    const post = (operationDate: string, event: Parameters<Ledger["post"]>[1]["event"]) =>
      ledger.post(householdId, {
        source: { module: "transactions", id: randomUUID() },
        idempotencyKey: randomUUID(),
        operationDate,
        event,
      });
    const pay = (operationDate: string, amount: string) =>
      post(operationDate, { type: "transfer", from: current.id, to: card.id, amount: eur(amount) });

    await pay("2026-09-15", "1");
    await pay("2026-09-16", "20");
    await pay("2026-10-10", "300");
    await pay("2026-10-11", "4000");
    const undone = await pay("2026-09-20", "50000");
    await ledger.reverse(householdId, undone.id, randomUUID());
    // Both debit the card, like a payment.
    await post("2026-09-18", { type: "opening-balance", account: card.id, amount: eur("600000") });
    await post("2026-09-19", { type: "balance-adjustment", account: card.id, amount: eur("7000000") });

    const window = { after: "2026-09-15", through: "2026-10-10" };
    const except = ["opening-balance", "balance-adjustment"] as const;
    const paid = await ledger.debitedBetween(householdId, card.id, window, except);
    expect([paid.toDecimalString(), paid.currency]).toEqual(["320", "EUR"]);
    // The two left out are debits of the card: without the exception they are in the sum.
    expect((await ledger.debitedBetween(householdId, card.id, window, [])).toDecimalString()).toBe("7600320");

    const other = await newSpace();
    await expect(ledger.debitedBetween(other.householdId, card.id, window, except)).rejects.toMatchObject({
      code: "UNKNOWN_ACCOUNT",
    });
  });
});

describe("FIN-14@accounts: the statements of the cards", () => {
  const statement = (statementDate: string, balance: string): CardStatement => ({
    statementDate,
    dueDate: "2026-10-10",
    balance: eur(balance),
    minimumPayment: eur("40"),
  });
  const shown = async (householdId: string, accountIds: string[]) =>
    [...(await liabilities.latestStatements(householdId, accountIds))].map(([id, s]) => [
      id,
      s.statementDate,
      s.balance.toDecimalString(),
    ]);
  const stored = async (householdId: string) =>
    (
      await db.owner.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM liabilities.card_statements WHERE household_id = $1`,
        [householdId],
      )
    ).rows[0]!.n;

  async function spaceWithCard() {
    const space = await newSpace();
    const cardAccountId = randomUUID();
    await liabilities.register(space.householdId, {
      actorAccountId: space.accountId,
      accountId: cardAccountId,
      terms: { kind: "credit-card", currency: "EUR", creditLimit: "5000" },
    });
    const record = (value: CardStatement, householdId = space.householdId) =>
      liabilities.recordStatement(householdId, {
        actorAccountId: space.accountId,
        accountId: cardAccountId,
        statement: value,
      });
    return { ...space, cardAccountId, record };
  }

  it("FIN-14@accounts FR 3: the same date replaces, the latest date is shown; another space reads and writes nothing; erasing the space removes them", async () => {
    const mine = await spaceWithCard();
    const theirs = await spaceWithCard();
    await mine.record(statement("2026-09-15", "100"));
    await mine.record(statement("2026-09-15", "200"));
    expect(await stored(mine.householdId)).toBe(1);
    await mine.record(statement("2026-08-15", "900"));
    expect(await stored(mine.householdId)).toBe(2);
    expect(await shown(mine.householdId, [mine.cardAccountId])).toEqual([
      [mine.cardAccountId, "2026-09-15", "200"],
    ]);

    expect(await shown(theirs.householdId, [mine.cardAccountId])).toEqual([]);
    expect(await mine.record(statement("2026-09-20", "1"), theirs.householdId)).toEqual({
      kind: "not-found",
    });
    await theirs.record(statement("2026-09-15", "300"));

    await createLiabilitiesErasure(db.databases.for("liabilities")).eraseHousehold(mine.householdId);
    expect(await stored(mine.householdId)).toBe(0);
    expect(await stored(theirs.householdId)).toBe(1);
  });
});
