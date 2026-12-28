import { randomUUID } from "node:crypto";
import { exchangeRate } from "@willowsum/domain-kernel";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createTransferCandidates } from "../src/modules/transactions/index.ts";
import {
  CARD_PAYMENT_WORDS,
  ONE_SIDED_MARKER_WORDS,
  oneSidedEvidence,
  OWN_ACCOUNT_WORDS,
  TRANSFER_WORDS,
} from "../src/modules/transfer-matching/domain/index.ts";
import { createCardPaymentTransfers } from "../src/modules/transfer-matching/index.ts";
import { createCardAccounts } from "../src/wiring.ts";
import { setupRealModules, type RealModulesDatabase } from "./real-modules.ts";

/**
 * NFR-04@accounts FR 1 and its business rule «an optimisation never changes a result», on a real PostgreSQL: what runs
 * after «Нова транзакція» (card payments, BUD-01@PoC FR 7; one-sided transfers, IMP-03@PoC FR 14, FR 15) reads only what
 * it needs. The reference is the same code over the whole space: its ports here drop the narrowing (`ids` of the pair
 * search, the marker words of the singles). Marks and flags are recorded, not written. All data is synthetic.
 */
let db: RealModulesDatabase;

beforeAll(async () => {
  db = await setupRealModules();
});
afterAll(async () => db?.close());

interface Line {
  readonly account: string;
  readonly amount: string;
  readonly currency?: string;
  readonly date: string;
  readonly counterparty?: string | null;
  readonly description?: string | null;
  readonly bankDescription?: string | null;
  readonly tableTransfer?: boolean;
}

async function account(household: string, kind: "current" | "credit-card" = "current"): Promise<string> {
  const id = randomUUID();
  await db.owner.query(
    `INSERT INTO accounts.accounts (household_id, id, kind, name, institution_key, opened_on)
     VALUES ($1, $2, $3, 'Синтетичний рахунок', '-', '2026-01-01')`,
    [household, id, kind],
  );
  return id;
}

async function add(household: string, line: Line): Promise<string> {
  const id = randomUUID();
  await db.owner.query(
    `INSERT INTO transactions.transactions
       (household_id, id, account_id, subaccount_id, amount, currency, occurred_on, counterparty, description,
        bank_description, table_transfer)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
    [
      household,
      id,
      line.account,
      randomUUID(),
      line.amount,
      line.currency ?? "EUR",
      line.date,
      line.counterparty ?? null,
      line.description ?? null,
      line.bankDescription ?? null,
      line.tableTransfer ?? false,
    ],
  );
  return id;
}

interface Run {
  readonly marks: string[];
  readonly flags: string[];
}

/** markFor over the real reads; `whole` — the same without any narrowing. */
async function run(
  household: string,
  ids: readonly string[],
  options: { whole?: boolean; today?: string; paired?: ReadonlySet<string> } = {},
): Promise<Run> {
  const candidates = createTransferCandidates(db.databases.for("transactions"));
  const cards = createCardAccounts(db.databases.for("accounts"));
  const marks: string[] = [];
  const flags: string[] = [];
  await createCardPaymentTransfers({
    candidates: {
      candidatePairs: (h, query) => {
        const { ids: narrowed, ...rest } = query;
        return candidates.candidatePairs(h, options.whole || !narrowed ? rest : query);
      },
    },
    paired: async () => options.paired ?? new Set<string>(),
    texts: (h, of) => candidates.pairingTexts(h, of),
    rates: async (requests) =>
      requests.map((r) =>
        exchangeRate({
          base: r.from,
          quote: r.to,
          rate: r.from === "EUR" ? "40" : "0.025",
          date: r.date,
          source: "synthetic",
        }),
      ),
    cards,
    enabled: async () => true,
    mark: async (_h, _actor, outflowId, inflowId) => {
      marks.push(`${outflowId}>${inflowId}`);
      return true;
    },
    oneSided: {
      singles: (h, limit, after, words) =>
        candidates.singles(h, limit, after, options.whole ? undefined : words),
      oneSided: (h, limit) => candidates.oneSided(h, limit),
      confirmed: (h, limit) => candidates.confirmed(h, limit),
      cards,
      flag: async (_h, _actor, items) => {
        flags.push(...items.map((i) => `${i.transactionId}:${i.evidence.join("+")}`));
        return items.length;
      },
      today: async () => options.today ?? "2026-10-20",
    },
  }).markFor(household, randomUUID(), { transactionIds: ids });
  return { marks: marks.sort(), flags: flags.sort() };
}

/** A fixed pseudo-random sequence (mulberry32). */
function random(seed: number) {
  let a = seed;
  return (n: number) => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) % n;
  };
}

const REPAID = "Payment received - thank you";
const OWN = "Переказ на власний рахунок";
const day = (n: number) => `2026-10-${String(n).padStart(2, "0")}`;

/** `count` debits and as many equal credits of one day, all candidates of each other's amount once. */
async function manyPairs(household: string, from: string, to: string, count: number): Promise<void> {
  await db.owner.query(
    `INSERT INTO transactions.transactions
       (household_id, id, account_id, subaccount_id, amount, currency, occurred_on, counterparty)
     SELECT $1, gen_random_uuid(), side.account, gen_random_uuid(), side.sign * (1000 + n), 'EUR',
            date '2025-01-01' + (n % 300), 'Синтетичний рядок'
       FROM generate_series(1, $4::int) AS n,
            (VALUES ($2::uuid, -1), ($3::uuid, 1)) AS side(account, sign)`,
    [household, from, to, count],
  );
}

describe("after a new transaction only what is needed is read", () => {
  it("NFR-04@accounts BUD-01@PoC FR 7: marks and flags equal those of the whole read — rivals, refusals, refunds, two currencies", async () => {
    const household = randomUUID();
    const [a, b] = [await account(household), await account(household)];
    const card = await account(household, "credit-card");
    const put = (acc: string, amount: string, on: number, text = "Кава", currency = "EUR") =>
      add(household, { account: acc, amount, date: day(on), counterparty: text, currency });
    const clean = [await put(a, "-11.00", 2), await put(card, "11.00", 2, REPAID)];
    // A debit that fits two credits; a credit that fits two debits (for either debit a rival of the partner only).
    const twoCredits = [
      await put(a, "-22.00", 4),
      await put(card, "22.00", 4, REPAID),
      await put(card, "22.00", 5, REPAID),
    ];
    const twoDebits = [
      await put(a, "-33.00", 6),
      await put(b, "-33.00", 8),
      await put(card, "33.00", 7, REPAID),
    ];
    const refused = [await put(a, "-44.00", 9), await put(card, "44.00", 9, REPAID)];
    await db.owner.query(
      `INSERT INTO transactions.transfer_dismissals (household_id, outflow_id, inflow_id) VALUES ($1, $2, $3)`,
      [household, refused[0], refused[1]],
    );
    const refund = [await put(a, "-55.00", 11), await put(card, "55.00", 11, REPAID)];
    const exchanged = [await put(a, "-66.00", 13), await put(card, "2640.00", 13, REPAID, "UAH")];
    const lonely = await put(a, "-77.00", 14, OWN);
    const all = [...clean, ...twoCredits, ...twoDebits, ...refused, ...refund, ...exchanged, lonely];
    const paired = new Set([refund[1]!]);
    for (const ids of [...all.map((id) => [id]), [clean[0]!, twoDebits[0]!, exchanged[0]!], all]) {
      expect(await run(household, ids, { paired })).toEqual(
        await run(household, ids, { paired, whole: true }),
      );
    }
    const every = await run(household, all, { paired });
    expect(every.marks).toEqual([`${clean[0]}>${clean[1]}`, `${exchanged[0]}>${exchanged[1]}`].sort());
    expect(every.flags).toContain(`${lonely}:transfer-words+own-account-words`);
    expect((await run(household, [twoDebits[0]!], { paired })).marks).toEqual([]);
  });

  it("NFR-04@accounts IMP-03@PoC FR 14, FR 15: the same on varied data from fixed seeds", async () => {
    let marks = 0;
    let flags = 0;
    for (const seed of [1, 2, 3, 4, 5, 6]) {
      const household = randomUUID();
      const next = random(seed);
      const accounts = [
        await account(household),
        await account(household),
        await account(household, "credit-card"),
        await account(household, "credit-card"),
      ];
      const ids: string[] = [];
      for (let k = 0; k < 60; k++) {
        const uah = next(8) === 0;
        const amount = ["100.00", "98.00", "97.99", "250.00", "40.00", "12.00", "13.00"][next(7)]!;
        const sign = next(2) === 0 ? "-" : "";
        ids.push(
          await add(household, {
            account: accounts[next(accounts.length)]!,
            amount: `${sign}${uah ? Number(amount.slice(0, -3)) * 40 : amount}`,
            currency: uah ? "UAH" : "EUR",
            date: day(1 + next(28)),
            counterparty: [REPAID, OWN, "Transfer to own account", "Кава", "Автоплатіж", "Refund"][next(6)]!,
            tableTransfer: next(15) === 0,
          }),
        );
      }
      const paired = new Set(ids.filter(() => next(12) === 0));
      for (let k = 0; k < 15; k++) {
        const fresh = [ids[next(ids.length)]!, ...(k % 3 === 0 ? [ids[next(ids.length)]!] : [])];
        const narrow = await run(household, fresh, { paired });
        expect(narrow, `seed ${seed}, ${fresh.join()}`).toEqual(
          await run(household, fresh, { paired, whole: true }),
        );
        marks += narrow.marks.length;
        flags += narrow.flags.length;
      }
    }
    expect(marks).toBeGreaterThan(0);
    expect(flags).toBeGreaterThan(0);
  });

  it("NFR-04@accounts IMP-03@PoC FR 14: an old transaction turned 4 days old is flagged by creating another one", async () => {
    const household = randomUUID();
    const a = await account(household);
    const old = await add(household, { account: a, amount: "-5.00", date: day(10), counterparty: OWN });
    const other = await add(household, { account: a, amount: "-6.00", date: day(13), counterparty: "Кава" });
    expect((await run(household, [other], { today: day(13) })).flags).toEqual([]);
    expect((await run(household, [other], { today: day(14) })).flags).toEqual([
      `${old}:transfer-words+own-account-words`,
    ]);
  });

  it("NFR-04@accounts IMP-03@PoC FR 14, FR 15: the SQL filter of the singles keeps every line the rule can flag", async () => {
    const household = randomUUID();
    const acc = await account(household);
    const titled = (w: string) => w.replace(/(^|\s|-)(\p{L})/gu, (_, gap, c) => gap + c.toUpperCase());
    const variants = (w: string) => [
      w,
      w.toUpperCase(),
      titled(w),
      w.replaceAll(" ", "\u00a0"),
      w.replaceAll(" ", " \t\n "),
      w.replaceAll("-", "\u2014"),
      w.replaceAll("-", "\u2212").toUpperCase(),
    ];
    const texts = [
      ...TRANSFER_WORDS.flatMap((t) => variants(t).map((v) => `${v} ${OWN_ACCOUNT_WORDS[0]!.toUpperCase()}`)),
      ...OWN_ACCOUNT_WORDS.flatMap((o) => variants(o).map((v) => `ПЕРЕКАЗ: ${v}`)),
      ...CARD_PAYMENT_WORDS.flatMap(variants),
    ];
    const columns = ["counterparty", "description", "bankDescription"] as const;
    for (const [i, text] of texts.entries())
      await add(household, { account: acc, amount: "5.00", date: day(1), [columns[i % 3]!]: text });
    const table = await add(household, { account: acc, amount: "5.00", date: day(1), tableTransfer: true });
    const plain = await add(household, {
      account: acc,
      amount: "5.00",
      date: day(1),
      counterparty: "Кава 100% _\\",
    });
    const candidates = createTransferCandidates(db.databases.for("transactions"));
    const whole = await candidates.singles(household, 5000);
    const found = new Set(
      (await candidates.singles(household, 5000, undefined, ONE_SIDED_MARKER_WORDS)).map(
        (s) => s.transactionId,
      ),
    );
    const flaggable = whole.filter((s) =>
      oneSidedEvidence(s, { today: "2027-01-01", cards: new Set([acc]), proposed: new Set() }),
    );
    expect(flaggable.length).toBeGreaterThan(texts.length / 2);
    expect(flaggable.filter((s) => !found.has(s.transactionId))).toEqual([]);
    expect(found).toContain(table);
    expect(found).not.toContain(plain);
    // The words are data, never a pattern.
    expect(await candidates.singles(household, 5000, undefined, ["%", "_"])).toHaveLength(2);
  });

  it("NFR-04@accounts FR 1: the statements of one create do not grow with the transactions or the accounts", async () => {
    const statements = async (accounts: number, lines: number) => {
      const household = randomUUID();
      const current = await account(household);
      const card = await account(household, "credit-card");
      for (let k = 0; k < accounts; k++)
        await add(household, {
          account: await account(household),
          amount: "7.00",
          date: day(1),
          counterparty: REPAID,
        });
      await manyPairs(household, current, card, lines);
      await add(household, { account: current, amount: "-9.00", date: day(18) });
      await add(household, { account: card, amount: "9.00", date: day(18), counterparty: REPAID });
      const fresh = await add(household, { account: current, amount: "-3.00", date: day(19) });
      const spy = vi.spyOn(pg.Client.prototype, "query");
      try {
        await run(household, [fresh]);
        return spy.mock.calls.length;
      } finally {
        spy.mockRestore();
      }
    };
    const small = await statements(1, 5);
    expect(await statements(40, 3000)).toBe(small);
  });

  it("NFR-04@accounts BUD-01@PoC FR 7, IMP-03@PoC FR 14: over 500 candidate pairs elsewhere neither block a mark nor hide a pair", async () => {
    const household = randomUUID();
    const current = await account(household);
    const card = await account(household, "credit-card");
    // The proposal that waits for «Підтвердити» is older than the 500 newest pairs of the space.
    const waiting = await add(household, {
      account: current,
      amount: "-8.00",
      date: "2024-03-01",
      counterparty: OWN,
    });
    await add(household, { account: card, amount: "8.00", date: "2024-03-01", counterparty: "Кава" });
    await manyPairs(household, current, card, 600);
    const out = await add(household, { account: current, amount: "-9.00", date: day(18) });
    const inn = await add(household, { account: card, amount: "9.00", date: day(18), counterparty: REPAID });
    const found = await run(household, [out]);
    expect(found.marks).toEqual([`${out}>${inn}`]);
    expect(found.flags.filter((f) => f.startsWith(waiting))).toEqual([]);
  });
});
