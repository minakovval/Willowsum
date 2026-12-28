import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { transferCandidates } from "../src/modules/transactions/adapters/db/store.ts";
import { daysAround, refundCandidates } from "../src/modules/transactions/adapters/db/refund-reads.ts";
import { holdCandidates } from "../src/modules/transactions/adapters/db/hold-reads.ts";
import { pairingSingles } from "../src/modules/transactions/adapters/db/pair-reads.ts";
import { ONE_SIDED_MARKERS } from "../src/modules/transfer-matching/domain/index.ts";
import { createAccountDirectory } from "../src/modules/accounts/index.ts";
import { createCardAccounts } from "../src/wiring.ts";
import { setupRealModules, type RealModulesDatabase } from "./real-modules.ts";

/** Security review of #2652: isolation of the pair reads and of the card reader. Synthetic data only. */
let db: RealModulesDatabase;
beforeAll(async () => {
  db = await setupRealModules();
});
afterAll(async () => db?.close());

const account = async (h: string, kind = "current") => {
  const id = randomUUID();
  await db.owner.query(
    `INSERT INTO accounts.accounts (household_id, id, kind, name, institution_key, opened_on)
     VALUES ($1,$2,$3,'Синтетичний рахунок','-','2026-01-01')`,
    [h, id, kind],
  );
  return id;
};
const add = async (
  h: string,
  a: string,
  amount: string,
  date: string,
  text: string,
  more: { currency?: string; status?: string } = {},
) => {
  const id = randomUUID();
  await db.owner.query(
    `INSERT INTO transactions.transactions (household_id,id,account_id,subaccount_id,amount,currency,occurred_on,counterparty,status)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
    [h, id, a, randomUUID(), amount, more.currency ?? "EUR", date, text, more.status ?? "posted"],
  );
  return id;
};
const REPAID = "Payment received - thank you";
const OWN = "Переказ на власний рахунок";

describe("#2652 security", () => {
  it("NFR-04@accounts: the code filter alone (no row policy) keeps every changed read in the space", async () => {
    const [mine, other] = [randomUUID(), randomUUID()];
    const sides = async (h: string, date: string) => {
      const [a, b] = [await account(h), await account(h, "credit-card")];
      return [
        await add(h, a, "-10.00", date, OWN),
        await add(h, b, "10.00", date, REPAID),
        await add(h, a, "10.00", date, OWN),
        await add(h, a, "-10.00", date, OWN, { status: "pending" }),
      ];
    };
    const my = await sides(mine, "2026-05-10");
    const foreign = await sides(other, "2026-05-11");
    await db.owner.query("SET search_path = transactions");
    try {
      const pair = { windowDays: 3, sameCurrencyMinShare: "0.98", limit: 501 };
      const q = db.owner as never;
      const all = async (ids: string[]) =>
        JSON.stringify([
          await transferCandidates(q, mine, { ...pair, ids }),
          await refundCandidates(q, mine, { windowDays: 3, limit: 501, ids }),
          await holdCandidates(q, mine, { windowDays: 3, maxShare: "0.4", limit: 501, ids }),
        ]);
      expect(await all(foreign)).toBe("[[],[],[]]");
      const both = await all([...my, ...foreign]);
      expect(both).toBe(await all(my));
      for (const kind of JSON.parse(both) as unknown[][]) expect(kind.length).toBeGreaterThan(0);
      for (const id of foreign) expect(both).not.toContain(id);
      const singles = await pairingSingles(q, mine, 100, undefined, ONE_SIDED_MARKERS);
      expect(singles.map((s) => s.transactionId).sort()).toEqual(my.slice(0, 3).sort());
      // A foreign id does not widen the days read: the only filter that sees it is the one of the ids' days.
      expect(await daysRead(mine, foreign)).toBe(0);
    } finally {
      await db.owner.query("RESET search_path");
    }
  });
  const daysRead = async (mine: string, ids: string[]) => {
    const { rows } = await db.owner.query(
      `SELECT count(*)::int AS n FROM transactions WHERE household_id = $1 ${daysAround("$2", "3")}`,
      [mine, ids],
    );
    return rows[0].n as number;
  };

  it("NFR-04@accounts: the card reader: another space's card is no card, a merged card still is", async () => {
    const [mine, other] = [randomUUID(), randomUUID()];
    const [cur, card, merged, removed] = [
      await account(mine),
      await account(mine, "credit-card"),
      await account(mine, "credit-card"),
      await account(mine, "credit-card"),
    ];
    const foreign = await account(other, "credit-card");
    await db.owner.query("UPDATE accounts.accounts SET merged_into=$1 WHERE id=$2", [card, merged]);
    await db.owner.query("UPDATE accounts.accounts SET import_removed_at=now() WHERE id=$1", [removed]);
    const read = createCardAccounts(db.databases.for("accounts"));
    const ids = [cur, card, merged, removed, foreign, randomUUID()];
    const before = new Set<string>();
    for (const id of ids)
      if (
        (await createAccountDirectory(db.databases.for("accounts")).postingAccount(mine, id))?.kind ===
        "credit-card"
      )
        before.add(id);
    const now = await read(mine, ids);
    expect(new Set(now)).toEqual(before);
    expect(now.has(foreign)).toBe(false);
    expect(await read(mine, [foreign])).toEqual(new Set());
  });
});
