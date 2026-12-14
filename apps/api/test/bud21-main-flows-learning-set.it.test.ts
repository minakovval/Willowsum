import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createSpaceLearningRows } from "../src/modules/categorization/index.ts";
import { createTransactionRuleInputs } from "../src/modules/transactions/index.ts";
import { householdSpaces, setupRealModules, type RealModulesDatabase } from "./real-modules.ts";

/**
 * BUD-21@main-flows G7 part 5 on a real PostgreSQL: the learning set holds the rows the user's table marked as
 * transfers and the tags of the rows (FR 5), of one space only. Every id, name and amount is synthetic.
 */
let db: RealModulesDatabase;
const spaceOf = async () =>
  (await householdSpaces(db).ensureFirstSpace({ accountId: randomUUID(), displayName: "Олена Синтетична" }))
    .householdId;

beforeAll(async () => {
  db = await setupRealModules(2);
});
afterAll(async () => {
  await db?.close();
});

async function tag(householdId: string, name: string): Promise<string> {
  const id = randomUUID();
  await db.owner.query(
    `INSERT INTO transactions.tags (household_id, id, name, name_key) VALUES ($1, $2, $3, lower($3))`,
    [householdId, id, name],
  );
  return id;
}

interface Tx {
  readonly date: string;
  readonly amount?: string;
  readonly currency?: string;
  readonly tableTransfer?: boolean;
  readonly hidden?: boolean;
  readonly split?: boolean;
  readonly tagIds?: readonly string[];
  readonly category?: string | null;
}

async function insert(householdId: string, t: Tx): Promise<string> {
  const id = randomUUID();
  await db.owner.query(
    `INSERT INTO transactions.transactions (household_id, id, account_id, subaccount_id, amount, currency, occurred_on,
                                            counterparty, description, status, source, table_transfer, hidden,
                                            split_mode, tag_ids)
     VALUES ($1, $2, $3, $4, $5, $6, $7, 'SYNTH SHOP', 'SYNTH SHOP', 'posted', 'imported', $8, $9, $10::text, $11)`,
    [
      householdId,
      id,
      randomUUID(),
      randomUUID(),
      t.amount ?? "-100.00",
      t.currency ?? "UAH",
      t.date,
      t.tableTransfer ?? false,
      t.hidden ?? false,
      t.split ? "categories" : null,
      t.tagIds ?? [],
    ],
  );
  if (t.category !== undefined)
    await db.databases
      .for("categorization")
      .inHousehold(householdId, (q) =>
        q.query(
          `INSERT INTO transaction_categories (household_id, transaction_id, category_id, source) VALUES ($1, $2, $3, 'file')`,
          [householdId, id, t.category],
        ),
      );
  return id;
}

const rowsOf = (householdId: string) =>
  createSpaceLearningRows({
    db: db.databases.for("categorization"),
    inputs: createTransactionRuleInputs(db.databases.for("transactions")),
  })(householdId);

describe("BUD-21@main-flows FR 5: перекази з таблиці й теги в навчальному наборі", () => {
  it("BUD-21@main-flows FR 5: table transfer rows (paired or not) join the set as transfers, in their own currency", async () => {
    const hh = await spaceOf();
    const cat = randomUUID();
    await insert(hh, { date: "2024-01-01", category: cat });
    await insert(hh, { date: "2024-01-02", tableTransfer: true, amount: "-50.00", currency: "USD" });
    await insert(hh, { date: "2024-01-03", tableTransfer: true, amount: "50.00", currency: "UAH" });
    await insert(hh, { date: "2024-01-04" }); // neither a category nor a table transfer
    const rows = await rowsOf(hh);
    expect(rows.map((r) => [r.date, r.transfer, r.categoryId, r.currency])).toEqual([
      ["2024-01-01", false, cat, "UAH"],
      ["2024-01-02", true, null, "USD"],
      ["2024-01-03", true, null, "UAH"],
    ]);
  });

  it("BUD-21@main-flows FR 5: a hidden, split or merged-away table transfer row is left out", async () => {
    const hh = await spaceOf();
    await insert(hh, { date: "2024-02-01", tableTransfer: true, hidden: true });
    await insert(hh, { date: "2024-02-02", tableTransfer: true, split: true });
    const merged = await insert(hh, { date: "2024-02-03", tableTransfer: true });
    const keep = await insert(hh, { date: "2024-02-04", tableTransfer: true });
    await db.owner.query(
      `UPDATE transactions.transactions SET merged_into = $3 WHERE household_id = $1 AND id = $2`,
      [hh, merged, keep],
    );
    expect((await rowsOf(hh)).map((r) => r.date)).toEqual(["2024-02-04"]);
  });

  it("BUD-21@main-flows FR 5: a row both categorised and marked as a transfer is one transfer row, not two", async () => {
    const hh = await spaceOf();
    await insert(hh, { date: "2024-03-01", tableTransfer: true, category: randomUUID() });
    const rows = await rowsOf(hh);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ transfer: true, categoryId: null });
  });

  it("BUD-21@main-flows FR 5: more table transfers than a page are read to the end", async () => {
    const hh = await spaceOf();
    const n = 1003;
    await db.owner.query(
      `INSERT INTO transactions.transactions (household_id, id, account_id, subaccount_id, amount, currency, occurred_on,
                                              counterparty, description, status, source, table_transfer)
       SELECT $1, gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), '-1.00', 'UAH', DATE '2024-04-01' + (g % 20),
              'SYNTH', 'SYNTH', 'posted', 'imported', true FROM generate_series(1, $2::int) g`,
      [hh, n],
    );
    expect(await rowsOf(hh)).toHaveLength(n);
  });

  it("BUD-21@main-flows FR 5: the tags of a row are its tag names in order; a row without tags has none", async () => {
    const hh = await spaceOf();
    const cat = randomUUID();
    const b = await tag(hh, "Відпустка");
    const a = await tag(hh, "Подорож");
    await insert(hh, { date: "2024-05-01", category: cat, tagIds: [b, a] });
    await insert(hh, { date: "2024-05-02", category: cat });
    await insert(hh, { date: "2024-05-03", tableTransfer: true, tagIds: [a] });
    expect((await rowsOf(hh)).map((r) => r.tags)).toEqual([["Відпустка", "Подорож"], [], ["Подорож"]]);
  });

  it("BUD-21@main-flows FR 5: a transfer, a tag or a row of another space never enters the set", async () => {
    const mine = await spaceOf();
    const other = await spaceOf();
    const cat = randomUUID();
    const foreignTag = await tag(other, "Чужий");
    await insert(other, { date: "2024-06-01", tableTransfer: true, tagIds: [foreignTag] });
    await insert(other, { date: "2024-06-02", category: cat, tagIds: [foreignTag] });
    // A row of this space that points at a tag id of the other space gets no name from it.
    await insert(mine, { date: "2024-06-03", category: cat, tagIds: [foreignTag] });
    const rows = await rowsOf(mine);
    expect(rows.map((r) => [r.date, r.tags])).toEqual([["2024-06-03", []]]);
  });
});
