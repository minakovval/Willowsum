import type { HouseholdQueryRunner } from "../../../../platform/db/module-db.ts";
import type { SavedViewsTx, StoredColumns, StoredView } from "../../application/index.ts";
import type { Column, ListKey, ViewState } from "../../domain/index.ts";

/**
 * The saved-views schema through the module's own role (migrations/0001_saved_views.sql). The row policy binds the
 * space; every statement filters by the space and by the caller's account too, so another user's rows are never read
 * or changed.
 */

const VIEW_COLUMNS = `id, list_key, name, state, is_default, version, created_at, updated_at`;

interface ViewRow {
  id: string;
  list_key: ListKey;
  name: string;
  state: ViewState;
  is_default: boolean;
  version: number;
  created_at: Date;
  updated_at: Date;
}

const view = (r: ViewRow): StoredView => ({
  id: r.id,
  list: r.list_key,
  name: r.name,
  state: r.state,
  isDefault: r.is_default,
  version: r.version,
  createdAt: r.created_at.toISOString(),
  updatedAt: r.updated_at.toISOString(),
});

interface ColumnsRow {
  id: string;
  list_key: ListKey;
  columns: Column[];
  version: number;
}

const columnsOf = (r: ColumnsRow): StoredColumns => ({
  id: r.id,
  list: r.list_key,
  columns: r.columns,
  version: r.version,
});

export function savedViewsTx(q: HouseholdQueryRunner): SavedViewsTx {
  const one = async (sql: string, values: unknown[]): Promise<StoredView> => {
    const { rows } = await q.query<ViewRow>(sql, values);
    return view(rows[0]!);
  };
  return {
    async views(c, list) {
      const { rows } = await q.query<ViewRow>(
        `SELECT ${VIEW_COLUMNS} FROM views
          WHERE household_id = $1 AND account_id = $2 AND list_key = $3 ORDER BY created_at, id`,
        [c.householdId, c.accountId, list],
      );
      return rows.map(view);
    },
    async view(c, id) {
      const { rows } = await q.query<ViewRow>(
        `SELECT ${VIEW_COLUMNS} FROM views WHERE household_id = $1 AND account_id = $2 AND id = $3`,
        [c.householdId, c.accountId, id],
      );
      return rows[0] ? view(rows[0]) : null;
    },
    async lockView(c, id) {
      const { rows } = await q.query<ViewRow>(
        `SELECT ${VIEW_COLUMNS} FROM views WHERE household_id = $1 AND account_id = $2 AND id = $3 FOR UPDATE`,
        [c.householdId, c.accountId, id],
      );
      return rows[0] ? view(rows[0]) : null;
    },
    async lockList(c, list) {
      await q.query(
        `SELECT pg_advisory_xact_lock(hashtext('saved-views:' || $1), hashtext($2 || ':' || $3))`,
        [c.householdId, c.accountId, list],
      );
    },
    async nameTaken(c, list, key, exceptId) {
      const { rows } = await q.query(
        `SELECT 1 FROM views
          WHERE household_id = $1 AND account_id = $2 AND list_key = $3 AND name_key = $4
            AND ($5::uuid IS NULL OR id <> $5::uuid)`,
        [c.householdId, c.accountId, list, key, exceptId],
      );
      return rows.length > 0;
    },
    insertView: (c, v) =>
      one(
        `INSERT INTO views (household_id, id, account_id, list_key, name, name_key, state, is_default)
         VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8) RETURNING ${VIEW_COLUMNS}`,
        [c.householdId, v.id, c.accountId, v.list, v.name, v.nameKey, JSON.stringify(v.state), v.isDefault],
      ),
    updateView: (c, id, v) =>
      one(
        `UPDATE views SET name = $4, name_key = $5, state = $6::jsonb, is_default = $7, version = version + 1,
                updated_at = now()
          WHERE household_id = $1 AND account_id = $2 AND id = $3 RETURNING ${VIEW_COLUMNS}`,
        [c.householdId, c.accountId, id, v.name, v.nameKey, JSON.stringify(v.state), v.isDefault],
      ),
    async deleteView(c, id) {
      await q.query(`DELETE FROM views WHERE household_id = $1 AND account_id = $2 AND id = $3`, [
        c.householdId,
        c.accountId,
        id,
      ]);
    },
    async clearDefault(c, list, exceptId) {
      const { rows } = await q.query<{ id: string }>(
        `UPDATE views SET is_default = false, version = version + 1, updated_at = now()
          WHERE household_id = $1 AND account_id = $2 AND list_key = $3 AND is_default
            AND ($4::uuid IS NULL OR id <> $4::uuid)
          RETURNING id`,
        [c.householdId, c.accountId, list, exceptId],
      );
      return rows.map((r) => r.id);
    },
    async columns(c, list, lock) {
      const { rows } = await q.query<ColumnsRow>(
        `SELECT id, list_key, columns, version FROM list_columns
          WHERE household_id = $1 AND account_id = $2 AND list_key = $3${lock ? " FOR UPDATE" : ""}`,
        [c.householdId, c.accountId, list],
      );
      return rows[0] ? columnsOf(rows[0]) : null;
    },
    async saveColumns(c, list, id, columns, version) {
      const { rows } = await q.query<ColumnsRow>(
        `INSERT INTO list_columns (household_id, id, account_id, list_key, columns, version)
         VALUES ($1, $2, $3, $4, $5::jsonb, $6)
         ON CONFLICT (household_id, account_id, list_key)
           DO UPDATE SET columns = EXCLUDED.columns, version = EXCLUDED.version, updated_at = now()
         RETURNING id, list_key, columns, version`,
        [c.householdId, id, c.accountId, list, JSON.stringify(columns), version],
      );
      return columnsOf(rows[0]!);
    },
  };
}
