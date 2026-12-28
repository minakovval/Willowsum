import { randomUUID } from "node:crypto";
import { exchangeRate } from "@willowsum/domain-kernel";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { holdCandidates } from "../src/modules/transactions/adapters/db/hold-reads.ts";
import { refundCandidates } from "../src/modules/transactions/adapters/db/refund-reads.ts";
import { createTransferCandidates } from "../src/modules/transactions/index.ts";
import {
  CARD_PAYMENT_WORDS,
  daysBefore,
  ONE_SIDED_MARKERS,
  oneSidedEvidence,
  OWN_ACCOUNT_WORDS,
  TRANSFER_WORDS,
  type OwnAccountNumber,
} from "../src/modules/transfer-matching/domain/index.ts";
import { createCardPaymentTransfers } from "../src/modules/transfer-matching/index.ts";
import { createCardAccounts } from "../src/wiring.ts";
import { setupRealModules, type RealModulesDatabase } from "./real-modules.ts";

/**
 * NFR-04@accounts FR 1 and its business rule «an optimisation never changes a result», on a real PostgreSQL: what runs
 * after «Нова транзакція» (card payments, BUD-01@PoC FR 7; one-sided transfers, IMP-03@PoC FR 14, FR 15) reads only what
 * it needs. The reference is the same code over the whole space: its ports here drop the narrowing (`ids` of the pair
 * search, the marker fragments of the singles). Marks and flags are recorded, not written. All data is synthetic.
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
  options: {
    whole?: boolean;
    today?: string;
    paired?: ReadonlySet<string>;
    numbers?: readonly OwnAccountNumber[];
  } = {},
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
      singles: (h, limit, after, markers) =>
        candidates.singles(h, limit, after, options.whole ? undefined : markers),
      oneSided: (h, limit) => candidates.oneSided(h, limit),
      confirmed: (h, limit) => candidates.confirmed(h, limit),
      cards,
      flag: async (_h, _actor, items) => {
        flags.push(...items.map((i) => `${i.transactionId}:${i.evidence.join("+")}`));
        return items.length;
      },
      today: async () => options.today ?? "2026-10-20",
      ownNumbers: async () => options.numbers ?? [],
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
const IBAN = "UA213223130000026007233566001";
const OWN = "Переказ на власний рахунок";
const day = (n: number) => `2026-10-${String(n).padStart(2, "0")}`;

/** `count` debits and as many equal credits of one day, all candidates of each other's amount once. */
async function manyPairs(
  household: string,
  from: string,
  to: string,
  count: number,
  debitText = "Синтетичний рядок",
): Promise<void> {
  await db.owner.query(
    `INSERT INTO transactions.transactions
       (household_id, id, account_id, subaccount_id, amount, currency, occurred_on, counterparty)
     SELECT $1, gen_random_uuid(), side.account, gen_random_uuid(), side.sign * (1000 + n), 'EUR',
            date '2025-01-01' + (n % 300), CASE WHEN side.sign < 0 THEN $5 ELSE 'Синтетичний рядок' END
       FROM generate_series(1, $4::int) AS n,
            (VALUES ($2::uuid, -1), ($3::uuid, 1)) AS side(account, sign)`,
    [household, from, to, count, debitText],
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
    // One list per branch of the rule: a positive card line, or a transfer word with an own-account word.
    const texts = [
      ...TRANSFER_WORDS.flatMap((t) => variants(t).map((v) => `${v} ${OWN_ACCOUNT_WORDS[0]!.toUpperCase()}`)),
      ...OWN_ACCOUNT_WORDS.flatMap((o) => variants(o).map((v) => `ПЕРЕКАЗ: ${v}`)),
      ...CARD_PAYMENT_WORDS.flatMap(variants),
    ];
    const columns = ["counterparty", "description", "bankDescription"] as const;
    const put = (amount: string, text: string, column: (typeof columns)[number]) =>
      add(household, { account: acc, amount, date: day(1), [column]: text });
    const kept: string[] = [];
    for (const [i, text] of texts.entries())
      for (const column of i < 3 ? columns : [columns[i % 3]!]) kept.push(await put("5.00", text, column));
    // A transfer to an own account is flagged whichever its direction, its words in two different texts too.
    kept.push(await put("-5.00", `Transfer ${OWN_ACCOUNT_WORDS[0]!}`, "description"));
    kept.push(
      await add(household, {
        account: acc,
        amount: "-5.00",
        date: day(1),
        counterparty: "Überweisung",
        bankDescription: "EIGENES KONTO",
      }),
    );
    const table = await add(household, {
      account: acc,
      amount: "-5.00",
      date: day(1),
      tableTransfer: true,
    });
    // Not read: a card purchase (its bank text says «payment»), a card payment's words on a debit, one half of a pair.
    const dropped = [
      await put("-5.00", "CARD_PAYMENT Silpo 1234", "bankDescription"),
      await put("-5.00", "Payment received - thank you", "description"),
      await put("-5.00", "Transfer to Olena", "counterparty"),
      await put("5.00", "Transfer to Olena", "counterparty"),
      await put("-5.00", "Мій власний рахунок", "description"),
      await put("5.00", "Кава 100% _\\", "counterparty"),
    ];
    const candidates = createTransferCandidates(db.databases.for("transactions"));
    const ids = async (markers?: typeof ONE_SIDED_MARKERS) =>
      new Set((await candidates.singles(household, 5000, undefined, markers)).map((s) => s.transactionId));
    const whole = await candidates.singles(household, 5000);
    const found = await ids(ONE_SIDED_MARKERS);
    const flaggable = whole.filter((s) =>
      oneSidedEvidence(s, { today: "2027-01-01", cards: new Set([acc]), proposed: new Set() }),
    );
    expect(flaggable.length).toBeGreaterThan(texts.length / 2);
    expect(flaggable.filter((s) => !found.has(s.transactionId))).toEqual([]);
    expect(kept.filter((id) => !found.has(id))).toEqual([]);
    expect(found).toContain(table);
    expect(dropped.filter((id) => found.has(id))).toEqual([]);
    // The words are data, never a pattern.
    const literal = { transfer: ["%"], ownAccount: ["_"], cardPayment: ["\\"] };
    expect(await ids(literal)).toEqual(new Set([table, dropped[5]!]));
  });

  it("NFR-04@accounts IMP-03@PoC FR 26: pairs of ids years apart equal those of the whole read, to both edges of the window", async () => {
    const household = randomUUID();
    const [a, b] = [await account(household), await account(household)];
    const windowDays = 3;
    const near: string[] = [];
    // Around each of two days: a debit of the day and credits before, at and past the window's edges, and the reverse.
    for (const [n, date] of ["2022-03-10", "2026-10-10"].entries()) {
      const at = (shift: number) => daysBefore(date, -shift);
      const put = (acc: string, amount: string, shift: number) =>
        add(household, { account: acc, amount, date: at(shift), counterparty: "Кава" });
      const debit = await put(a, `-${n + 1}00.00`, 0);
      const credit = await put(b, `${n + 1}50.00`, 0);
      for (const shift of [-4, -3, 3, 4]) {
        await put(b, `${n + 1}00.00`, shift);
        await put(a, `-${n + 1}50.00`, shift);
      }
      near.push(debit, credit);
    }
    // Pairs between the two days: inside the span of the ids, away from every id.
    for (const date of ["2023-06-01", "2024-06-01", "2025-06-01"]) {
      await add(household, { account: a, amount: "-100.00", date });
      await add(household, { account: b, amount: "100.00", date });
    }
    const candidates = createTransferCandidates(db.databases.for("transactions"));
    const query = { windowDays, sameCurrencyMinShare: "0.98", limit: 501 };
    const whole = await candidates.candidatePairs(household, query);
    for (const ids of [near, ...near.map((id) => [id])]) {
      const expected = whole.filter(
        (p) => ids.includes(p.outflow.transactionId) || ids.includes(p.inflow.transactionId),
      );
      expect(await candidates.candidatePairs(household, { ...query, ids })).toEqual(expected);
    }
    // Each of the four ids: its credits (or debits) 3 days before and after, none 4 days.
    const found = await candidates.candidatePairs(household, { ...query, ids: near });
    expect(found).toHaveLength(8);
    expect(await candidates.candidatePairs(household, { ...query, ids: [randomUUID()] })).toEqual([]);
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

  it("NFR-04@accounts IMP-03@PoC FR 14: no side of a pair is flagged when the pairs of the flaggable rows pass 500", async () => {
    const household = randomUUID();
    const current = await account(household);
    const card = await account(household, "credit-card");
    await add(household, { account: current, amount: "-8.00", date: "2024-03-01", counterparty: OWN });
    await add(household, { account: card, amount: "8.00", date: "2024-03-01", counterparty: "Кава" });
    await manyPairs(household, current, card, 600, OWN);
    const fresh = await add(household, { account: current, amount: "-3.00", date: day(19) });
    expect((await run(household, [fresh])).flags).toEqual([]);
  });

  it("NFR-04@accounts IMP-03@PoC FR 15: a card credit naming an own IBAN is not marked while its pair is past the cap", async () => {
    const household = randomUUID();
    const current = await account(household);
    const card = await account(household, "credit-card");
    const numbers = [{ accountId: current, last4: null, full: IBAN }];
    const credit = await add(household, {
      account: card,
      amount: "8.00",
      date: "2024-03-01",
      counterparty: `${REPAID} ${IBAN}`,
    });
    const fresh = await add(household, { account: current, amount: "-3.00", date: day(19) });
    // Without a debit of its own it is marked at once.
    expect((await run(household, [fresh], { numbers })).flags).toEqual([
      `${credit}:card-payment+own-account-number`,
    ]);
    await add(household, { account: current, amount: "-8.00", date: "2024-03-01", counterparty: "Кава" });
    await manyPairs(household, current, card, 600, OWN);
    expect((await run(household, [fresh], { numbers })).flags).toEqual([]);
  });

  it("NFR-04@accounts: refunds and holds of given ids reach the edge of their window", async () => {
    const household = randomUUID();
    const a = await account(household);
    const put = (amount: string, date: string) =>
      add(household, { account: a, amount, date, counterparty: "Кава" });
    const debit = await put("-20.00", day(1));
    const refund = await put("20.00", day(4));
    const hold = await put("-500.00", day(10));
    await db.owner.query("UPDATE transactions.transactions SET status = 'pending' WHERE id = $1", [hold]);
    const charge = await put("-500.00", day(13));
    await db.owner.query("SET search_path = transactions");
    try {
      const q = db.owner as never;
      for (const id of [debit, refund])
        expect(await refundCandidates(q, household, { windowDays: 3, limit: 9, ids: [id] })).toHaveLength(1);
      for (const id of [hold, charge])
        expect(
          await holdCandidates(q, household, { windowDays: 3, maxShare: "0.4", limit: 9, ids: [id] }),
        ).toHaveLength(1);
    } finally {
      await db.owner.query("RESET search_path");
    }
  });

  it("NFR-04@accounts IMP-03@PoC FR 14: over 500 operations of another currency near a row that fit it by no rate do not hide its flag", async () => {
    const household = randomUUID();
    const current = await account(household);
    const other = await account(household);
    const lone = await add(household, { account: current, amount: "-8.00", date: day(4), counterparty: OWN });
    await db.owner.query(
      `INSERT INTO transactions.transactions
         (household_id, id, account_id, subaccount_id, amount, currency, occurred_on, counterparty)
       SELECT $1, gen_random_uuid(), $2, gen_random_uuid(), 900000 + n, 'UAH', $3::date, 'Кава'
         FROM generate_series(1, 501) AS n`,
      [household, other, day(4)],
    );
    const fresh = await add(household, { account: current, amount: "-3.00", date: day(19) });
    expect((await run(household, [fresh])).flags).toEqual([`${lone}:transfer-words+own-account-words`]);
  });

  it("NFR-04@accounts IMP-03@PoC FR 14: past 20 000 candidate pairs a side of a pair not read yet gets no flag, a row without pairs does", async () => {
    const household = randomUUID();
    const current = await account(household);
    const other = await account(household);
    const old = { account: current, amount: "-8.00", counterparty: OWN };
    // Older than every pair of the first read: one waits for «Підтвердити», one has no pair at all.
    await add(household, { ...old, date: "2024-03-01" });
    await add(household, { account: other, amount: "8.00", date: "2024-03-01", counterparty: "Кава" });
    const lone = await add(household, { ...old, date: "2023-03-01" });
    // One row whose candidates alone pass the cap: its pairs are not all read, so it stays without a flag.
    await add(household, { ...old, date: day(4) });
    await db.owner.query(
      `INSERT INTO transactions.transactions
         (household_id, id, account_id, subaccount_id, amount, currency, occurred_on, counterparty)
       SELECT $1, gen_random_uuid(), $2, gen_random_uuid(), 900000 + n, 'UAH', $3::date, 'Кава'
         FROM generate_series(1, 20001) AS n`,
      [household, other, day(4)],
    );
    const fresh = await add(household, { account: current, amount: "-3.00", date: day(19) });
    expect((await run(household, [fresh])).flags).toEqual([`${lone}:transfer-words+own-account-words`]);
  });
});
