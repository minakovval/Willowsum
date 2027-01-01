// Synthetic import batches (ARC-03 FR 6) for tests and staging; loaded by tools/synthetic. Never real data. Each space
// gets open batches; the first one holds an accepted file (an opaque file-storage id) and rejected ones by code. Their
// audit hand-off jobs are done; the module publishes no events: outbox_events gets one dispatched row for the
// isolation check.
import { createHash } from "node:crypto";
import { defineSyntheticTable } from "@willowsum/synthetic";

function key(householdId: string, table: string, n: number): string {
  const h = createHash("sha256").update(`${householdId}/import-sessions/${table}/${n}`).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

export const synthetic = [
  defineSyntheticTable({
    table: "import_sessions.batches",
    perHousehold: 1,
    *rows({ household, count }) {
      for (let i = 0; i < count; i++)
        yield {
          household_id: household.id,
          id: key(household.id, "batch", i),
          name: i === 0 ? "Виписки за жовтень" : null,
          state: "uploaded",
          created_by: key(household.id, "account", 0),
          version: "1",
          created_at: "2026-10-15T10:00:00Z",
          last_action_at: "2026-10-15T10:00:00Z",
        };
    },
  }),
  defineSyntheticTable({
    table: "import_sessions.batch_files",
    perHousehold: 1,
    *rows({ household, count }) {
      for (let i = 0; i < count; i++)
        yield {
          household_id: household.id,
          id: key(household.id, "file", i),
          batch_id: key(household.id, "batch", 0),
          position: String(i + 1),
          file_name: i === 0 ? "vypyska-zhovten.csv" : `statement-${i}.xlsm`,
          file_id: i === 0 ? key(household.id, "original", i) : null,
          format: i === 0 ? "csv" : null,
          size_bytes: i === 0 ? "48213" : null,
          rejection_code: i === 0 ? null : "UNSUPPORTED_FORMAT",
          content_sha256:
            i === 0 ? createHash("sha256").update(`${household.id}/original/${i}`).digest("hex") : null,
        };
    },
  }),
  // IMP-05 part 2: the checks of the batch's files (masked values only) and a decision per row.
  defineSyntheticTable({
    table: "import_sessions.file_checks",
    perHousehold: 1,
    *rows({ household, count }) {
      for (let i = 0; i < count; i++)
        yield {
          household_id: household.id,
          batch_file_id: key(household.id, "file", i),
          batch_id: key(household.id, "batch", 0),
          account_id: key(household.id, "account-ref", 0),
          account_currency: "UAH",
          checks: JSON.stringify({
            currency: "UAH",
            bounds: {
              start: "2026-10-01",
              end: "2026-10-31",
              opening: "1000.00",
              closing: "1450.00",
              currency: "UAH",
            },
            account: { status: "mismatch", reasons: [{ kind: "iban", file: "…4821", account: "…1190" }] },
            flags: [{ code: "foreign-account", severity: "block" }],
          }),
          history: JSON.stringify({ status: "unknown", range: null }),
          recorded_at: "2026-10-15T10:00:00Z",
        };
    },
  }),
  defineSyntheticTable({
    table: "import_sessions.decisions",
    perHousehold: 1,
    *rows({ household, count }) {
      for (let i = 0; i < count; i++)
        yield {
          household_id: household.id,
          batch_id: key(household.id, "batch", 0),
          slot: `row:${key(household.id, "file", 0)}:${i + 1}`,
          batch_file_id: key(household.id, "file", 0),
          decision: JSON.stringify({
            kind: "row",
            fileId: key(household.id, "file", 0),
            row: i + 1,
            action: "accept",
          }),
          decided_by: key(household.id, "account", 0),
          decided_at: "2026-10-15T10:00:00Z",
        };
    },
  }),
  // The parse step: the batch's file whose parse was refused (a code only; parsed rows are sealed, none here).
  defineSyntheticTable({
    table: "import_sessions.file_parses",
    perHousehold: 1,
    *rows({ household, count }) {
      for (let i = 0; i < count; i++)
        yield {
          household_id: household.id,
          batch_file_id: key(household.id, "file", i),
          batch_id: key(household.id, "batch", 0),
          parse_id: key(household.id, "parse", i),
          state: "failed",
          refusal_code: "TOO_MANY_ROWS",
          engine_version: "1",
          requested_by: key(household.id, "account", 0),
          requested_at: "2026-10-15T10:00:00Z",
          parsed_at: "2026-10-15T10:00:00Z",
        };
    },
  }),
  // ENG-08@engine FR 6: the answers kept with a file (sealed bytes, never opened here).
  defineSyntheticTable({
    table: "import_sessions.file_engine_answers",
    perHousehold: 1,
    *rows({ household, count }) {
      for (let i = 0; i < count; i++)
        yield {
          household_id: household.id,
          batch_id: key(household.id, "batch", 0),
          batch_file_id: key(household.id, "file", i),
          answers_sealed: "\\x00",
          updated_at: "2026-10-15T10:00:00Z",
        };
    },
  }),
  // ENG-09@engine FR 7: which account format a file of a batch confirmed (ids and field names only).
  defineSyntheticTable({
    table: "import_sessions.batch_format_uses",
    perHousehold: 1,
    *rows({ household, count }) {
      for (let i = 0; i < count; i++)
        yield {
          household_id: household.id,
          batch_id: key(household.id, "batch", 0),
          file_id: key(household.id, "file", i),
          account_id: key(household.id, "account", 0),
          format_id: key(household.id, "account-format", i),
          format_version: "1",
          fields: "{dateOrder,amount}",
          corrected: "{}",
        };
    },
  }),
  // BUD-21 a: a history file's read that was refused (a code only; the read and the answers are sealed, none here). One
  // per batch (the primary key), so one per space.
  defineSyntheticTable({
    table: "import_sessions.history_parses",
    perHousehold: 1,
    maxPerHousehold: 1,
    *rows({ household, count }) {
      for (let i = 0; i < count; i++)
        yield {
          household_id: household.id,
          batch_id: key(household.id, "batch", 0),
          batch_file_id: key(household.id, "file", i),
          parse_id: key(household.id, "history-parse", i),
          state: "failed",
          refusal_code: "TOO_MANY_ROWS",
          engine_version: "1",
          requested_by: key(household.id, "account", 0),
          requested_at: "2026-10-15T10:00:00Z",
          parsed_at: "2026-10-15T10:00:00Z",
        };
    },
  }),
  // IMP-04 a: the stored result of applying a batch (counts only).
  defineSyntheticTable({
    table: "import_sessions.batch_applications",
    perHousehold: 1,
    *rows({ household, count }) {
      for (let i = 0; i < count; i++)
        yield {
          household_id: household.id,
          batch_id: key(household.id, "batch", i),
          result: JSON.stringify({ counts: { import: 2, duplicate: 1 } }),
          applied_by: key(household.id, "account", 0),
          applied_at: "2026-10-15T10:00:00Z",
        };
    },
  }),
  // IMP-08@main-flows FR 8 (G3): the accounts a batch made from a file's data (ids only).
  defineSyntheticTable({
    table: "import_sessions.batch_created_accounts",
    perHousehold: 1,
    *rows({ household, count }) {
      for (let i = 0; i < count; i++)
        yield {
          household_id: household.id,
          batch_id: key(household.id, "batch", i),
          file_id: key(household.id, "file", 0),
          account_key: "own",
          account_id: key(household.id, "created-account", i),
          created_at: "2026-10-15T10:00:00Z",
        };
    },
  }),
  // IMP-16@main-flows FR 3 (#1782): the currencies a batch added to existing accounts (ids and codes only).
  defineSyntheticTable({
    table: "import_sessions.batch_added_wallets",
    perHousehold: 1,
    *rows({ household, count }) {
      for (let i = 0; i < count; i++)
        yield {
          household_id: household.id,
          batch_id: key(household.id, "batch", i),
          account_id: key(household.id, "account", 0),
          currency: "GBP",
          created_at: "2026-10-15T10:00:00Z",
        };
    },
  }),
  // IMP-16@main-flows FR 3 (G4): the opening balance an account had before the batch set it, and the figure the batch left (decimal text).
  defineSyntheticTable({
    table: "import_sessions.batch_opening_balances",
    perHousehold: 1,
    *rows({ household, count }) {
      for (let i = 0; i < count; i++)
        yield {
          household_id: household.id,
          batch_id: key(household.id, "batch", i),
          account_id: key(household.id, "created-account", i),
          currency: "UAH",
          before_figure: "0",
          after_figure: "1500.00",
          after_at: "2026-10-15T10:00:00Z",
          recorded_at: "2026-10-15T10:00:00Z",
        };
    },
  }),
  // IMP-08@main-flows FR 2, AC22: the wizard step a batch's draft was left on (one row per batch).
  defineSyntheticTable({
    table: "import_sessions.batch_draft_steps",
    perHousehold: 1,
    *rows({ household, count }) {
      for (let i = 0; i < count; i++)
        yield {
          household_id: household.id,
          batch_id: key(household.id, "batch", i),
          step: "categories",
          updated_at: "2026-10-15T10:00:00Z",
        };
    },
  }),
  // IMP-08@main-flows FR 9 (G3 part 3): the categories a batch made from a file's category column (ids and hashed keys only).
  defineSyntheticTable({
    table: "import_sessions.batch_created_categories",
    perHousehold: 1,
    *rows({ household, count }) {
      for (let i = 0; i < count; i++)
        yield {
          household_id: household.id,
          batch_id: key(household.id, "batch", i),
          file_id: key(household.id, "file", 0),
          category_key: `${"0".repeat(31)}${(i % 16).toString(16)}`,
          category_id: key(household.id, "created-category", i),
          group_id: key(household.id, "created-group", i),
          group_made: "false",
          created_at: "2026-10-15T10:00:00Z",
        };
    },
  }),
  // IMP-16 FR 7: rows an applied batch skipped as duplicates of another batch's transactions (ids and the row's key only).
  defineSyntheticTable({
    table: "import_sessions.skipped_rows",
    perHousehold: 2,
    *rows({ household, count }) {
      for (let i = 0; i < count; i++)
        yield {
          household_id: household.id,
          batch_id: key(household.id, "batch", 0),
          batch_file_id: key(household.id, "file", 0),
          row_number: String(i + 3),
          account_id: key(household.id, "skipped-account", 0),
          of_transaction_id: key(household.id, "skipped-of", i),
          of_batch_id: key(household.id, "skipped-of-batch", 0),
          restored_at: i === 0 ? null : "2026-10-16T10:00:00Z",
        };
    },
  }),
  // IMP-17 FR 3, FR 4: the balance step of an applied batch's file (ids, dates and a decimal amount only).
  defineSyntheticTable({
    table: "import_sessions.statement_steps",
    perHousehold: 1,
    *rows({ household, count }) {
      for (let i = 0; i < count; i++)
        yield {
          household_id: household.id,
          batch_id: key(household.id, "batch", 0),
          batch_file_id: key(household.id, "step-file", i),
          account_id: key(household.id, "skipped-account", 0),
          currency: "EUR",
          statement_end: "2026-10-15",
          closing: "640.00",
          choice: "update",
          actor_id: key(household.id, "account", 0),
          state: "done",
          before_recorded: "true",
          after_delta: "-10",
          after_date: "2026-10-15",
        };
    },
  }),
  // IMP-08@main-flows FR 8: a balance of an applied batch set by its job (ids, dates and decimal amounts only).
  defineSyntheticTable({
    table: "import_sessions.opening_balance_steps",
    perHousehold: 1,
    *rows({ household, count }) {
      for (let i = 0; i < count; i++)
        yield {
          household_id: household.id,
          batch_id: key(household.id, "batch", 0),
          account_id: key(household.id, "opening-account", i),
          currency: "EUR",
          amount: "640.00",
          actor_id: key(household.id, "account", 0),
          said_at: "2026-10-15T10:00:00Z",
          said_day: "2026-10-15",
          operations: "-10",
          expected_state: "||",
          state: "done",
        };
    },
  }),
  defineSyntheticTable({
    table: "import_sessions.idempotency_keys",
    perHousehold: 1,
    *rows({ household, rng, count }) {
      for (let i = 0; i < count; i++)
        yield {
          household_id: household.id,
          key: rng.uuid(),
          request_hash: "0".repeat(64),
          state: "pending",
          response_status: null,
          response_body: null,
          expires_at: "2026-12-31T00:00:00Z",
        };
    },
  }),
  defineSyntheticTable({
    table: "import_sessions.jobs",
    perHousehold: 1,
    *rows({ household, rng, count }) {
      for (let i = 0; i < count; i++)
        yield {
          id: rng.uuid(),
          household_id: household.id,
          name: "import-sessions.hand-off",
          dedupe_key: `import-sessions.batch:create:${key(household.id, "batch", i)}:${rng.uuid()}`,
          payload: "{}",
          state: "done",
          attempts: "1",
          finished_at: "2026-10-15T10:00:00Z",
        };
    },
  }),
  defineSyntheticTable({
    table: "import_sessions.outbox_events",
    perHousehold: 1,
    *rows({ household, rng, count }) {
      for (let i = 0; i < count; i++)
        yield {
          id: rng.uuid(),
          household_id: household.id,
          event_name: "import-sessions.synthetic-event",
          event_version: "1",
          payload: "{}",
          dispatched_at: "2026-10-15T10:00:00Z",
        };
    },
  }),
];
