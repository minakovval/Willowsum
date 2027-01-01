import { Decimal } from "@willowsum/domain-kernel";
import type { ModuleQueryRunner } from "../../../../platform/db/module-db.ts";
import {
  openedSubaccounts,
  type AccountsListTx,
  type AccountsTx,
  type DuplicateCandidate,
  type StoredAccount,
  type StoredOwner,
  type StoredSubaccount,
} from "../../application/index.ts";
import { publishEvent } from "../../../../platform/queue/index.ts";
import { netWorthAccountsChanged } from "../../events.ts";
import { enqueueHandOff, HAND_OFF_JOB, handOffOf } from "../queue/job.ts";
import { lockAccounts } from "./account-lock.ts";

/** The accounts schema through the module's own role (migrations/0001_accounts.sql). The row policy binds the space; SQL filters it too. */

/** NUMERIC(38,18) comes back with 18 decimals; rates and shares are kept as canonical decimal strings. */
const decimal = (text: string | null) => (text === null ? null : new Decimal(text).toFixed());

interface AccountRow {
  id: string;
  kind: StoredAccount["kind"];
  name: string;
  institution_name: string | null;
  institution_country: string | null;
  institution_key: string;
  number_last4: string | null;
  number_sealed: string | null;
  note: string | null;
  annual_rate: string | null;
  deposit_opened_on: string | null;
  deposit_matures_on: string | null;
  card_expires: string | null;
  opened_on: string;
  status: StoredAccount["status"];
  closed_on: string | null;
  source: StoredAccount["source"];
  favourite: boolean;
  hidden: boolean;
  in_net_worth: boolean;
  merged_into: string | null;
}

// Dates as text, so no time zone of the driver touches them.
const ACCOUNT_COLUMNS = `id, kind, name, institution_name, institution_country, institution_key, number_last4,
  number_sealed, note, annual_rate::text AS annual_rate, deposit_opened_on::text AS deposit_opened_on,
  deposit_matures_on::text AS deposit_matures_on, card_expires, opened_on::text AS opened_on, status,
  closed_on::text AS closed_on, source, favourite, hidden, in_net_worth, merged_into`;

function account(row: AccountRow): StoredAccount {
  return {
    id: row.id,
    kind: row.kind,
    name: row.name,
    institutionName: row.institution_name,
    institutionCountry: row.institution_country,
    institutionKey: row.institution_key,
    numberLast4: row.number_last4,
    numberSealed: row.number_sealed,
    note: row.note,
    annualRate: decimal(row.annual_rate),
    depositOpenedOn: row.deposit_opened_on,
    depositMaturesOn: row.deposit_matures_on,
    cardExpiry: row.card_expires,
    openedOn: row.opened_on,
    status: row.status,
    closedOn: row.closed_on,
    source: row.source,
    favourite: row.favourite,
    hidden: row.hidden,
    inNetWorth: row.in_net_worth,
    mergedInto: row.merged_into,
  };
}

interface SubaccountRow {
  id: string;
  account_id: string;
  currency: string;
  position: number;
  ledger_account_id: string;
  balance_date: string;
  statement_balance: string | null;
  statement_balance_on: string | null;
  balance_from_operations: boolean;
}

const SUBACCOUNT_COLUMNS = `id, account_id, currency, position, ledger_account_id, balance_date::text AS balance_date,
  statement_balance, statement_balance_on::text AS statement_balance_on,
  balance_from_operations`;

function subaccount(r: SubaccountRow): StoredSubaccount {
  return {
    id: r.id,
    accountId: r.account_id,
    currency: r.currency,
    position: r.position,
    ledgerAccountId: r.ledger_account_id,
    balanceDate: r.balance_date,
    statementBalance: r.statement_balance,
    statementBalanceOn: r.statement_balance_on,
    balanceFromOperations: r.balance_from_operations,
  };
}

/**
 * The list's order (FIN-12@accounts FR 3): «Власний порядок» — the positions the user set — then the accounts never
 * ordered (an account added since, or every account of a space that never reordered) in the order of adding. The key
 * is one row value, so the page cursor compares it whole.
 */
const LIST_KEY = (alias: string) => {
  const t = alias ? `${alias}.` : "";
  return `${t}sort_position IS NULL, coalesce(${t}sort_position, 0), ${t}created_at, ${t}id`;
};
const LIST_ORDER = "sort_position IS NULL, sort_position, created_at, id";

export function accountsTx(q: ModuleQueryRunner): AccountsTx {
  /**
   * ARC-10@accounts FR 2: the change and its event commit or roll back together. A write that matched no row of the
   * space changed nothing and publishes nothing.
   */
  const netWorthChanged = async (
    written: { readonly rowCount: number | null },
    householdId: string,
    accountId: string,
  ): Promise<void> => {
    if (!written.rowCount) return;
    await publishEvent(
      { query: (text, values) => q.query(text, values), householdId },
      netWorthAccountsChanged,
      { accountId },
    );
  };
  return {
    async lockCreations(householdId) {
      await q.query(`SELECT pg_advisory_xact_lock(hashtext('accounts:create'), hashtext($1))`, [householdId]);
    },
    async duplicateCandidates(householdId, institutionKey, last4) {
      const { rows } = await q.query<{
        id: string;
        name: string;
        institution_name: string | null;
        number_last4: string;
        number_sealed: string | null;
        currencies: string[];
      }>(
        `SELECT a.id, a.name, a.institution_name, a.number_last4, a.number_sealed,
                array(SELECT s.currency FROM subaccounts s
                       WHERE s.household_id = a.household_id AND s.account_id = a.id ORDER BY s.position) AS currencies
           FROM accounts a
          WHERE a.household_id = $1 AND a.institution_key = $2 AND a.number_last4 = $3
            AND a.import_removed_at IS NULL
          ORDER BY a.created_at, a.id`,
        [householdId, institutionKey, last4],
      );
      return rows.map((r): DuplicateCandidate => ({
        id: r.id,
        name: r.name,
        institutionName: r.institution_name,
        numberLast4: r.number_last4,
        numberSealed: r.number_sealed,
        currencies: r.currencies,
      }));
    },
    async insertAccount(householdId, a) {
      await q.query(
        `INSERT INTO accounts (household_id, id, kind, name, institution_name, institution_country, institution_key,
           number_last4, number_sealed, note, annual_rate, deposit_opened_on, deposit_matures_on, opened_on, status,
           source, card_expires)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17)`,
        [
          householdId,
          a.id,
          a.kind,
          a.name,
          a.institutionName,
          a.institutionCountry,
          a.institutionKey,
          a.numberLast4,
          a.numberSealed,
          a.note,
          a.annualRate,
          a.depositOpenedOn,
          a.depositMaturesOn,
          a.openedOn,
          a.status,
          a.source,
          a.cardExpiry,
        ],
      );
    },
    async insertSubaccount(householdId, s) {
      const written = await q.query(
        `INSERT INTO subaccounts (household_id, id, account_id, currency, position, ledger_account_id, balance_date,
           balance_from_operations)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [
          householdId,
          s.id,
          s.accountId,
          s.currency,
          s.position,
          s.ledgerAccountId,
          s.balanceDate,
          s.balanceFromOperations ?? false,
        ],
      );
      await netWorthChanged(written, householdId, s.accountId);
    },
    async deleteSubaccount(householdId, subaccountId) {
      const written = await q.query<{ account_id: string }>(
        `DELETE FROM subaccounts WHERE household_id = $1 AND id = $2 RETURNING account_id`,
        [householdId, subaccountId],
      );
      if (written.rows[0]) await netWorthChanged(written, householdId, written.rows[0].account_id);
    },
    async insertOwner(householdId, accountId, o) {
      await q.query(
        `INSERT INTO account_owners (household_id, account_id, owner_account_id, share, valid_from, valid_to)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [householdId, accountId, o.ownerAccountId, o.share, o.validFrom, o.validTo],
      );
    },
    async moveSubaccount(householdId, subaccountId, accountId, position) {
      const written = await q.query(
        `UPDATE subaccounts SET account_id = $3, position = $4 WHERE household_id = $1 AND id = $2`,
        [householdId, subaccountId, accountId, position],
      );
      await netWorthChanged(written, householdId, accountId);
    },
    async insertWalletMove(householdId, m) {
      await q.query(
        `INSERT INTO wallet_moves (household_id, id, kind, subaccount_id, from_account_id, from_position,
           to_account_id, actor_account_id, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [
          householdId,
          m.id,
          m.kind,
          m.subaccountId,
          m.fromAccountId,
          m.fromPosition,
          m.toAccountId,
          m.actorAccountId,
          new Date(m.createdAtMs),
        ],
      );
    },
    async lockWalletMove(householdId, moveId) {
      const { rows } = await q.query<{
        id: string;
        kind: "split" | "join";
        subaccount_id: string;
        from_account_id: string;
        from_position: number;
        to_account_id: string;
        actor_account_id: string;
        created_at: Date;
        undone_at: Date | null;
      }>(
        `SELECT id, kind, subaccount_id, from_account_id, from_position, to_account_id, actor_account_id, created_at,
                undone_at
           FROM wallet_moves WHERE household_id = $1 AND id = $2 FOR UPDATE`,
        [householdId, moveId],
      );
      const r = rows[0];
      return r
        ? {
            id: r.id,
            kind: r.kind,
            subaccountId: r.subaccount_id,
            fromAccountId: r.from_account_id,
            fromPosition: r.from_position,
            toAccountId: r.to_account_id,
            actorAccountId: r.actor_account_id,
            createdAtMs: r.created_at.getTime(),
            undone: r.undone_at !== null,
          }
        : null;
    },
    async markWalletMoveUndone(householdId, moveId) {
      await q.query(`UPDATE wallet_moves SET undone_at = now() WHERE household_id = $1 AND id = $2`, [
        householdId,
        moveId,
      ]);
    },
    async walletAccount(householdId, subaccountId) {
      const { rows } = await q.query<{ account_id: string }>(
        `SELECT account_id FROM subaccounts WHERE household_id = $1 AND id = $2`,
        [householdId, subaccountId],
      );
      return rows[0]?.account_id ?? null;
    },
    async setStatementBalance(householdId, subaccountId, statement) {
      await q.query(
        `UPDATE subaccounts SET statement_balance = $3, statement_balance_on = $4::date
          WHERE household_id = $1 AND id = $2`,
        [householdId, subaccountId, statement?.balance ?? null, statement?.on ?? null],
      );
    },
    async setBalanceFromOperations(householdId, subaccountId) {
      await q.query(
        `UPDATE subaccounts SET balance_from_operations = true WHERE household_id = $1 AND id = $2`,
        [householdId, subaccountId],
      );
    },
    enqueueHandOff: (householdId, handOff, changeId) =>
      enqueueHandOff({ ...q, householdId }, handOff, changeId),
    async pendingManaged(householdId, accountId) {
      // Every state but done: queued (also one the route has run already, #252 item 9), running, dead. Also the
      // closings of other accounts whose balance is on its way to this one (a transfer not handed over yet), so this
      // account's balance is never planned — nor the account closed — without it.
      const { rows } = await q.query<{ payload: unknown }>(
        `SELECT payload FROM jobs
          WHERE household_id = $1 AND name = $2 AND state <> 'done'
            AND payload->>'kind' = 'managed'
            AND (payload->>'accountId' = $3
              OR payload->'moves' @> jsonb_build_array(jsonb_build_object('op', 'transfer', 'toAccountId', $3::text)))
          ORDER BY created_at, id`,
        [householdId, HAND_OFF_JOB.name, accountId],
      );
      return rows.map((r) => {
        const handOff = handOffOf(r.payload);
        if (handOff.kind !== "managed") throw new Error("not a managing hand-off");
        return handOff;
      });
    },
    async mergePending(householdId, accountId) {
      // Every state but done (queued, running, dead): the merge's transactions and moves are not all in the journal.
      // The id compared in lower case: a path id may come in upper case (a uuid), the payload's is lower (merge.ts).
      const { rows } = await q.query(
        `SELECT 1 FROM jobs
          WHERE household_id = $1 AND name = $2 AND state <> 'done'
            AND payload->>'kind' = 'merged'
            AND lower($3::text) IN (lower(payload->>'accountId'), lower(payload->>'mergedAccountId'))
          LIMIT 1`,
        [householdId, HAND_OFF_JOB.name, accountId],
      );
      return rows.length > 0;
    },
    async pendingOpenings(householdId, accountId) {
      // Every state but done, as pendingManaged: the account's create and its added currencies not handed over yet.
      const { rows } = await q.query<{ payload: unknown }>(
        `SELECT payload FROM jobs
          WHERE household_id = $1 AND name = $2 AND state <> 'done'
            AND payload->>'kind' IN ('account-created', 'currency-changed') AND payload->>'accountId' = $3
          ORDER BY created_at, id`,
        [householdId, HAND_OFF_JOB.name, accountId],
      );
      return rows.map((r) => openedSubaccounts(handOffOf(r.payload)));
    },
    async account(householdId, accountId) {
      const { rows } = await q.query<AccountRow>(
        `SELECT ${ACCOUNT_COLUMNS} FROM accounts WHERE household_id = $1 AND id = $2`,
        [householdId, accountId],
      );
      return rows[0] ? account(rows[0]) : null;
    },
    async subaccounts(householdId, accountId) {
      const { rows } = await q.query<SubaccountRow>(
        `SELECT ${SUBACCOUNT_COLUMNS} FROM subaccounts WHERE household_id = $1 AND account_id = $2 ORDER BY position`,
        [householdId, accountId],
      );
      return rows.map(subaccount);
    },
    async lockAccount(householdId, accountId) {
      // The account's money lock first, shared with module transactions (row 198), then its row.
      await lockAccounts(q, householdId, [accountId]);
      const { rows } = await q.query<AccountRow>(
        `SELECT ${ACCOUNT_COLUMNS} FROM accounts WHERE household_id = $1 AND id = $2 FOR UPDATE`,
        [householdId, accountId],
      );
      return rows[0] ? account(rows[0]) : null;
    },
    async updateSettings(householdId, a) {
      const written = await q.query(
        `UPDATE accounts SET name = $3, kind = $4, annual_rate = $5, deposit_opened_on = $6, deposit_matures_on = $7,
           card_expires = $8, updated_at = now()
         WHERE household_id = $1 AND id = $2`,
        [
          householdId,
          a.id,
          a.name,
          a.kind,
          a.annualRate,
          a.depositOpenedOn,
          a.depositMaturesOn,
          a.cardExpiry,
        ],
      );
      await netWorthChanged(written, householdId, a.id);
    },
    async updateDetails(householdId, a) {
      const written = await q.query(
        `UPDATE accounts SET institution_name = $3, institution_country = $4, institution_key = $5, number_last4 = $6,
           number_sealed = $7, note = $8, card_expires = $9, annual_rate = $10, updated_at = now()
         WHERE household_id = $1 AND id = $2`,
        [
          householdId,
          a.id,
          a.institutionName,
          a.institutionCountry,
          a.institutionKey,
          a.numberLast4,
          a.numberSealed,
          a.note,
          a.cardExpiry,
          a.annualRate,
        ],
      );
      // The annual rate moves a loan's calculated interest, which net worth carries (FIN-01 FR 26).
      await netWorthChanged(written, householdId, a.id);
    },
    async setDisplay(householdId, accountId, flags) {
      // Read before the write: only «Враховувати в net worth» moves net worth («Обране», «Приховати» do not).
      const { rows } = await q.query<{ in_net_worth: boolean }>(
        `SELECT in_net_worth FROM accounts WHERE household_id = $1 AND id = $2 FOR UPDATE`,
        [householdId, accountId],
      );
      const written = await q.query(
        `UPDATE accounts SET favourite = $3, hidden = $4, in_net_worth = $5, updated_at = now()
         WHERE household_id = $1 AND id = $2`,
        [householdId, accountId, flags.favourite, flags.hidden, flags.inNetWorth],
      );
      if (rows[0] && rows[0].in_net_worth !== flags.inNetWorth)
        await netWorthChanged(written, householdId, accountId);
    },
    async lockOrder(householdId) {
      await q.query(`SELECT pg_advisory_xact_lock(hashtext('accounts:order'), hashtext($1))`, [householdId]);
    },
    async groupOrder(householdId, kinds) {
      const { rows } = await q.query<{ id: string; sort_position: number | null }>(
        `SELECT id, sort_position FROM accounts
          WHERE household_id = $1 AND merged_into IS NULL AND kind = ANY($2::text[])
          ORDER BY ${LIST_ORDER}`,
        [householdId, [...kinds]],
      );
      return rows.map((r) => ({ id: r.id, position: r.sort_position }));
    },
    async setPositions(householdId, changes) {
      await q.query(
        `UPDATE accounts a SET sort_position = c.position, updated_at = now()
           FROM unnest($2::uuid[], $3::int[]) AS c(id, position)
          WHERE a.household_id = $1 AND a.id = c.id`,
        [householdId, changes.map((c) => c.id), changes.map((c) => c.after)],
      );
    },
    async markMerged(householdId, accountId, keptId, closedOn) {
      const written = await q.query(
        `UPDATE accounts SET status = 'closed', closed_on = $4, merged_into = $3, updated_at = now()
         WHERE household_id = $1 AND id = $2`,
        [householdId, accountId, keptId, closedOn],
      );
      await netWorthChanged(written, householdId, accountId);
    },
    async importRemoved(householdId, accountId) {
      const { rows } = await q.query<{ import_removed_at: Date | null }>(
        `SELECT import_removed_at FROM accounts WHERE household_id = $1 AND id = $2`,
        [householdId, accountId],
      );
      return rows[0]?.import_removed_at != null;
    },
    async markImportRemoved(householdId, accountId) {
      const written = await q.query(
        `UPDATE accounts SET import_removed_at = now(), updated_at = now()
          WHERE household_id = $1 AND id = $2 AND import_removed_at IS NULL`,
        [householdId, accountId],
      );
      await netWorthChanged(written, householdId, accountId);
    },
    async setStatus(householdId, accountId, status, closedOn) {
      const written = await q.query(
        `UPDATE accounts SET status = $3, closed_on = $4 WHERE household_id = $1 AND id = $2`,
        [householdId, accountId, status, closedOn],
      );
      await netWorthChanged(written, householdId, accountId);
    },
    async owners(householdId, accountId) {
      const { rows } = await q.query<{
        owner_account_id: string;
        share: string;
        valid_from: string;
        valid_to: string | null;
      }>(
        `SELECT owner_account_id, share::text AS share, valid_from::text AS valid_from, valid_to::text AS valid_to
           FROM account_owners WHERE household_id = $1 AND account_id = $2 ORDER BY valid_from, owner_account_id`,
        [householdId, accountId],
      );
      return rows.map((r): StoredOwner => ({
        ownerAccountId: r.owner_account_id,
        share: decimal(r.share)!,
        validFrom: r.valid_from,
        validTo: r.valid_to,
      }));
    },
  };
}

/**
 * The display names of the accounts `ids` of one space (FIN-03@PoC FR 13: the pair account of a transfer in the
 * transactions list). Bound to `householdId` in the query, so an id of another space gives nothing; a merged account is
 * still named. One query for all the ids.
 */
export async function accountNames(
  q: ModuleQueryRunner,
  householdId: string,
  ids: readonly string[],
): Promise<ReadonlyMap<string, string>> {
  if (ids.length === 0) return new Map();
  const { rows } = await q.query<{ id: string; name: string }>(
    `SELECT id, name FROM accounts WHERE household_id = $1 AND id = ANY($2::uuid[])`,
    [householdId, [...ids]],
  );
  return new Map(rows.map((r) => [r.id, r.name]));
}

/** What «Гроші разом» and «Рахунки» read (FIN-01 FR 13, FR 14, FR 18, FR 22), through the module's own role. */
export function accountsListTx(q: ModuleQueryRunner): AccountsListTx {
  return {
    async listAccounts(householdId, filter) {
      const params: unknown[] = [householdId];
      const where = ["household_id = $1"];
      // FIN-12 FR 12, AC8: an account merged into another leaves the list, «Показати закриті» too.
      where.push(`merged_into IS NULL`, `import_removed_at IS NULL`);
      if (!filter.includeClosed) where.push(`status = 'active'`);
      // FIN-12@accounts FR 10: «Приховані · N» expands the hidden accounts of a group; the default lists both. The filter
      // follows the state, not the flag: a closed account is «Закритий» whatever «Приховати» (FR 8, FR 11), so
      // «Показати закриті» lists it with the group and «Приховані · N» never does — as `summary.hidden` counts.
      if (filter.hidden === "exclude") where.push(`NOT (hidden AND status = 'active')`);
      if (filter.hidden === "only") where.push(`hidden AND status = 'active'`);
      if (filter.kinds) {
        params.push([...filter.kinds]);
        where.push(`kind = ANY($${params.length}::text[])`);
      }
      if (filter.after) {
        // After the cursor's account in the list's order; an id the space does not have gives no rows.
        params.push(filter.after.id);
        where.push(
          `(${LIST_KEY("")}) > (SELECT ${LIST_KEY("c")} FROM accounts c WHERE c.household_id = $1 AND c.id = $${params.length}::uuid)`,
        );
      }
      let limit = "";
      if (filter.limit !== null) {
        params.push(filter.limit);
        limit = ` LIMIT $${params.length}`;
      }
      const { rows } = await q.query<AccountRow>(
        `SELECT ${ACCOUNT_COLUMNS} FROM accounts WHERE ${where.join(" AND ")} ORDER BY ${LIST_ORDER}${limit}`,
        params,
      );
      return rows.map(account);
    },
    async subaccountsOf(householdId, accountIds) {
      const { rows } = await q.query<SubaccountRow>(
        `SELECT ${SUBACCOUNT_COLUMNS} FROM subaccounts WHERE household_id = $1 AND account_id = ANY($2::uuid[])
          ORDER BY account_id, position`,
        [householdId, [...accountIds]],
      );
      return rows.map(subaccount);
    },
  };
}
