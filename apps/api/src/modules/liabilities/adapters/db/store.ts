import { Decimal, Money } from "@willowsum/domain-kernel";
import type { ModuleQueryRunner } from "../../../../platform/db/module-db.ts";
import type { LiabilitiesTx, Liability } from "../../application/index.ts";
import {
  termsMissing,
  type CardStatement,
  type LiabilityKind,
  type TermsPeriod,
} from "../../domain/index.ts";
import { enqueueHandOff } from "../queue/job.ts";

/**
 * The liabilities schema through the module's own role (migrations/0001_liabilities.sql, 0002). `terms_pending` marks a
 * loan that may miss its rate or payment after «Кредитна картка» → «Кредит» (FIN-12@PoC AC12); only `update` sets it,
 * so a new loan stays under the stored rule «a loan has its rate and monthly payment». `enqueueHandOff` writes the audit
 * entry's job in the same transaction (migrations/0003_queue.sql; ARC-04 FR 2). `termsHistory` and `recordTerms` are the
 * dated history of the terms (migrations/0004_terms_history.sql; FIN-12@PoC AC10); `liabilities` keeps the terms now.
 */

interface Row {
  id: string;
  account_id: string;
  kind: LiabilityKind;
  currency: string;
  annual_rate: string | null;
  monthly_payment: string | null;
  credit_limit: string | null;
  grace_period_days: number | null;
  rate_variable: boolean;
}

const COLUMNS = `id, account_id, kind, currency, annual_rate::text AS annual_rate,
  monthly_payment::text AS monthly_payment, credit_limit::text AS credit_limit, grace_period_days, rate_variable`;

const money = (amount: string | null, currency: string) =>
  amount === null ? null : Money.of(amount, currency);
/** NUMERIC(38,18) comes back with 18 decimals; the canonical rate drops the trailing zeros. */
const rate = (text: string | null) => (text === null ? null : new Decimal(text).toFixed());

function liability(row: Row): Liability {
  return {
    id: row.id,
    accountId: row.account_id,
    kind: row.kind,
    currency: row.currency,
    annualRate: rate(row.annual_rate),
    monthlyPayment: money(row.monthly_payment, row.currency),
    creditLimit: money(row.credit_limit, row.currency),
    gracePeriodDays: row.grace_period_days,
    rateVariable: row.rate_variable,
  };
}

interface StatementRow {
  account_id: string;
  statement_date: string;
  due_date: string;
  currency: string;
  balance: string;
  minimum_payment: string;
}

const STATEMENT_COLUMNS = `account_id, to_char(statement_date, 'YYYY-MM-DD') AS statement_date,
  to_char(due_date, 'YYYY-MM-DD') AS due_date, currency, balance::text AS balance,
  minimum_payment::text AS minimum_payment`;

const statement = (r: StatementRow): CardStatement => ({
  statementDate: r.statement_date,
  dueDate: r.due_date,
  balance: Money.of(r.balance, r.currency),
  minimumPayment: Money.of(r.minimum_payment, r.currency),
});

const period = (row: Row & { valid_from: string | null }): TermsPeriod<Liability> => ({
  validFrom: row.valid_from,
  terms: liability(row),
});

/** The most ids one statement of a batch read takes: a longer list goes in several. */
const BATCH_MAX = 10_000;

/** The rows of `read` over the ids, `BATCH_MAX` of them per statement. */
async function inBatches<T>(ids: readonly string[], read: (batch: string[]) => Promise<T[]>): Promise<T[]> {
  const rows: T[] = [];
  for (let from = 0; from < ids.length; from += BATCH_MAX)
    rows.push(...(await read(ids.slice(from, from + BATCH_MAX))));
  return rows;
}

/** The recorded periods of the liabilities asked, each liability's in the order of its history. */
function termsRows(q: ModuleQueryRunner, householdId: string, liabilityIds: readonly string[]) {
  return inBatches(liabilityIds, async (batch) => {
    const { rows } = await q.query<Row & { valid_from: string | null }>(
      `SELECT t.liability_id AS id, l.account_id, t.kind, t.currency, t.annual_rate::text AS annual_rate,
         t.monthly_payment::text AS monthly_payment, t.credit_limit::text AS credit_limit, t.grace_period_days,
         t.rate_variable, to_char(t.valid_from, 'YYYY-MM-DD') AS valid_from
       FROM liability_terms t
       JOIN liabilities l ON l.household_id = t.household_id AND l.id = t.liability_id
       WHERE t.household_id = $1 AND t.liability_id = ANY($2::uuid[])
       ORDER BY t.liability_id, t.valid_from ASC NULLS FIRST, t.seq ASC`,
      [householdId, batch],
    );
    return rows;
  });
}

export function liabilitiesTx(q: ModuleQueryRunner): LiabilitiesTx {
  return {
    async insert(householdId, l) {
      const { rowCount } = await q.query(
        `INSERT INTO liabilities (household_id, id, account_id, kind, currency, annual_rate, monthly_payment,
           credit_limit, grace_period_days, rate_variable)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
         ON CONFLICT (household_id, account_id) DO NOTHING`,
        [
          householdId,
          l.id,
          l.accountId,
          l.kind,
          l.currency,
          l.annualRate,
          l.monthlyPayment?.toDecimalString() ?? null,
          l.creditLimit?.toDecimalString() ?? null,
          l.gracePeriodDays,
          l.rateVariable,
        ],
      );
      return rowCount === 1;
    },
    async byAccounts(householdId, accountIds) {
      const rows = await inBatches(accountIds, async (batch) => {
        const found = await q.query<Row>(
          `SELECT ${COLUMNS} FROM liabilities WHERE household_id = $1 AND account_id = ANY($2::uuid[])`,
          [householdId, batch],
        );
        return found.rows;
      });
      return rows.map(liability);
    },
    async lockByAccount(householdId, accountId) {
      const { rows } = await q.query<Row>(
        `SELECT ${COLUMNS} FROM liabilities WHERE household_id = $1 AND account_id = $2 FOR UPDATE`,
        [householdId, accountId],
      );
      return rows[0] ? liability(rows[0]) : null;
    },
    async update(householdId, l) {
      await q.query(
        `UPDATE liabilities SET kind = $3, annual_rate = $4, monthly_payment = $5, credit_limit = $6,
           grace_period_days = $7, terms_pending = $8, rate_variable = $9
         WHERE household_id = $1 AND id = $2`,
        [
          householdId,
          l.id,
          l.kind,
          l.annualRate,
          l.monthlyPayment?.toDecimalString() ?? null,
          l.creditLimit?.toDecimalString() ?? null,
          l.gracePeriodDays,
          termsMissing(l),
          l.rateVariable,
        ],
      );
    },
    async termsHistory(householdId, liabilityId) {
      return (await termsRows(q, householdId, [liabilityId])).map(period);
    },
    async termsHistories(householdId, liabilityIds) {
      const histories = new Map<string, TermsPeriod<Liability>[]>();
      for (const row of await termsRows(q, householdId, liabilityIds))
        histories.set(row.id, [...(histories.get(row.id) ?? []), period(row)]);
      return histories;
    },
    // `seq` (migrations/0004_terms_history.sql) is never set by the application: the database numbers the rows, so the
    // order of changes on one day is the order of the inserts (the last one wins); a restore may load copied values.
    async recordTerms(householdId, { validFrom, terms: l }) {
      await q.query(
        `INSERT INTO liability_terms (household_id, id, liability_id, valid_from, kind, currency, annual_rate,
           monthly_payment, credit_limit, grace_period_days, rate_variable)
         VALUES ($1, gen_random_uuid(), $2, $3, $4, $5, $6, $7, $8, $9, $10)
         ON CONFLICT (household_id, liability_id) WHERE valid_from IS NULL DO NOTHING`,
        [
          householdId,
          l.id,
          validFrom,
          l.kind,
          l.currency,
          l.annualRate,
          l.monthlyPayment?.toDecimalString() ?? null,
          l.creditLimit?.toDecimalString() ?? null,
          l.gracePeriodDays,
          l.rateVariable,
        ],
      );
    },
    enqueueHandOff: (householdId, handOff) => enqueueHandOff({ ...q, householdId }, handOff),
    async statementOn(householdId, accountId, statementDate) {
      const { rows } = await q.query<StatementRow>(
        `SELECT ${STATEMENT_COLUMNS} FROM card_statements
         WHERE household_id = $1 AND account_id = $2 AND statement_date = $3`,
        [householdId, accountId, statementDate],
      );
      return rows[0] ? statement(rows[0]) : null;
    },
    async saveStatement(householdId, accountId, s) {
      await q.query(
        `INSERT INTO card_statements (household_id, account_id, statement_date, due_date, currency, balance,
           minimum_payment)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         ON CONFLICT (household_id, account_id, statement_date) DO UPDATE SET due_date = EXCLUDED.due_date,
           currency = EXCLUDED.currency, balance = EXCLUDED.balance, minimum_payment = EXCLUDED.minimum_payment,
           updated_at = now()`,
        [
          householdId,
          accountId,
          s.statementDate,
          s.dueDate,
          s.balance.currency,
          s.balance.toDecimalString(),
          s.minimumPayment.toDecimalString(),
        ],
      );
    },
    async latestStatements(householdId, accountIds) {
      const { rows } = await q.query<StatementRow>(
        `SELECT DISTINCT ON (account_id) ${STATEMENT_COLUMNS} FROM card_statements
         WHERE household_id = $1 AND account_id = ANY($2::uuid[])
         ORDER BY account_id, statement_date DESC`,
        [householdId, [...accountIds]],
      );
      return new Map(rows.map((r) => [r.account_id, statement(r)]));
    },
    async byAccount(householdId, accountId) {
      const { rows } = await q.query<Row>(
        `SELECT ${COLUMNS} FROM liabilities WHERE household_id = $1 AND account_id = $2`,
        [householdId, accountId],
      );
      return rows[0] ? liability(rows[0]) : null;
    },
  };
}
