import { describe, expect, it } from "vitest";
import { INTEGRITY_CHECKS } from "../../src/modules/ledger/index.ts";
import {
  EXIT_CLEAN,
  EXIT_FINDINGS,
  EXIT_NOT_RUN,
  ledgerIntegrityErrorMessage,
  ledgerIntegrityExitCode,
  ledgerIntegrityReport,
  parseLedgerIntegrityArgs,
  READ_ONLY_OPTIONS,
  readOnlyModuleDatabase,
} from "./ledger-integrity.ts";

/**
 * FIN-04@PoC FR 9, wave-4 row 17: the owner's on-demand integrity check — read-only transactions, a report of counts
 * only, exit codes, and error messages without connection details. The run on PostgreSQL:
 * test/fin04-integrity-on-demand.it.test.ts.
 */
const zero = Object.fromEntries(INTEGRITY_CHECKS.map((c) => [c, 0])) as Record<
  (typeof INTEGRITY_CHECKS)[number],
  number
>;

const RO_CHECK = "SELECT current_setting('transaction_read_only') AS ro";

function fakeClient(fail?: string, readOnly = "on") {
  const sent: string[] = [];
  return {
    sent,
    client: {
      escapeIdentifier: (s: string) => `"${s}"`,
      query: async (text: string, values?: unknown[]) => {
        sent.push(values ? `${text} ${JSON.stringify(values)}` : text);
        if (fail && text.includes(fail)) throw Object.assign(new Error("boom"), { code: "XX000" });
        if (text === RO_CHECK) return { rows: [{ ro: readOnly }], rowCount: 1 };
        return { rows: [], rowCount: 0 };
      },
    },
  };
}

describe("FIN-04@PoC FR 9: read-only transactions", () => {
  it("FIN-04@PoC FR 9: every transaction is READ ONLY, in the module's schema, and rolled back — never committed", async () => {
    const { client, sent } = fakeClient();
    const db = readOnlyModuleDatabase(client as never, "ledger");
    await db.inHousehold("00000000-0000-4000-8000-000000000001", async (q) => {
      expect(q.householdId).toBe("00000000-0000-4000-8000-000000000001");
      await q.query("SELECT 1");
    });
    await db.transaction(async (q) => q.query("SELECT 2"));
    expect(sent).toEqual([
      "BEGIN TRANSACTION READ ONLY",
      RO_CHECK,
      `SELECT set_config('search_path', $1, true) ["\\"ledger\\", pg_temp"]`,
      "SET LOCAL TimeZone = 'UTC'",
      "SELECT 1",
      "ROLLBACK",
      "BEGIN TRANSACTION READ ONLY",
      RO_CHECK,
      `SELECT set_config('search_path', $1, true) ["\\"ledger\\", pg_temp"]`,
      "SET LOCAL TimeZone = 'UTC'",
      "SELECT 2",
      "ROLLBACK",
    ]);
    expect(sent.some((s) => /COMMIT/i.test(s))).toBe(false);
    expect(READ_ONLY_OPTIONS).toBe("-c default_transaction_read_only=on");
  });

  it("FIN-04@PoC FR 9: a transaction the server does not report as read-only runs nothing and is rolled back", async () => {
    const { client, sent } = fakeClient(undefined, "off");
    let ran = false;
    await expect(
      readOnlyModuleDatabase(client as never, "ledger").transaction(async () => {
        ran = true;
      }),
    ).rejects.toThrow(/not read-only/);
    expect(ran).toBe(false);
    expect(sent).toEqual(["BEGIN TRANSACTION READ ONLY", RO_CHECK, "ROLLBACK"]);
  });

  it("FIN-04@PoC FR 9: a failing query is rolled back and its error passed on; a runner kept past its transaction refuses", async () => {
    const { client, sent } = fakeClient("SELECT bad");
    const db = readOnlyModuleDatabase(client as never, "household");
    await expect(db.transaction(async (q) => q.query("SELECT bad"))).rejects.toMatchObject({ code: "XX000" });
    expect(sent.at(-1)).toBe("ROLLBACK");
    let kept: { query(text: string): Promise<unknown> } | undefined;
    await db.transaction(async (q) => {
      kept = q;
    });
    await expect(kept!.query("SELECT 3")).rejects.toThrow(/ended/);
    expect(sent).not.toContain("SELECT 3");
  });

  it("FIN-04@PoC FR 9: a space id that is not a UUID is refused before any SQL", async () => {
    const { client, sent } = fakeClient();
    const db = readOnlyModuleDatabase(client as never, "ledger");
    await expect(db.inHousehold("x' OR true --", async () => undefined)).rejects.toThrow(/UUID/);
    expect(sent).toEqual([]);
  });
});

describe("FIN-04@PoC FR 9: the report carries counts only", () => {
  it("FIN-04@PoC FR 9: one line per check in the fixed order, the spaces not checked, and fixed words", () => {
    const text = ledgerIntegrityReport({
      findings: { ...zero, "empty-entry": 2, "balance-cache": 1 },
      failedSpaces: 0,
      spaces: 3,
    });
    expect(text.split("\n")).toEqual([
      "Ledger integrity check: 3 space(s).",
      "unbalanced-entry: 0 entries",
      "empty-entry: 2 entries",
      "reversal-mismatch: 0 entries",
      "balance-cache: 1 accounts",
      "spaces-not-checked: 0",
      "Violations found. Nothing was changed; agents see only these counts.",
    ]);
    // Nothing but fixed words and whole numbers: no amount (a decimal point), id or name can appear.
    expect(text).not.toMatch(/\d[.,]\d/);
  });

  it("FIN-04@PoC FR 9: exit 0 when clean, 1 for a violation or a space not checked, 2 reserved for «could not run»", () => {
    expect(ledgerIntegrityExitCode({ findings: zero, failedSpaces: 0, spaces: 1 })).toBe(EXIT_CLEAN);
    for (const check of INTEGRITY_CHECKS)
      expect(ledgerIntegrityExitCode({ findings: { ...zero, [check]: 1 }, failedSpaces: 0, spaces: 1 })).toBe(
        EXIT_FINDINGS,
      );
    expect(ledgerIntegrityExitCode({ findings: zero, failedSpaces: 1, spaces: 1 })).toBe(EXIT_FINDINGS);
    expect(ledgerIntegrityReport({ findings: zero, failedSpaces: 0, spaces: 0 })).toMatch(/No violations\.$/);
    expect([EXIT_CLEAN, EXIT_FINDINGS, EXIT_NOT_RUN]).toEqual([0, 1, 2]);
  });

  it("FIN-04@PoC FR 9: the script takes no arguments", () => {
    expect(() => parseLedgerIntegrityArgs([])).not.toThrow();
    expect(() => parseLedgerIntegrityArgs(["postgres://u:p@h/db"])).toThrow(/no arguments expected: 1 given/);
  });
});

describe("FIN-04@PoC FR 9: errors without connection details", () => {
  const secret = "postgres://owner:S3cr3t@127.0.0.1:5432/ws_dev";
  it.each([
    ["3D000", /does not exist yet/],
    ["28P01", /refused the login \(code 28P01\)/],
    ["ECONNREFUSED", /not reachable \(ECONNREFUSED\)/],
    ["42P01", /no ledger tables \(code 42P01\)/],
    ["53300", /failed \(code 53300\)/],
  ])("FIN-04@PoC FR 9: code %s → a fixed message, never the error's text", (code, expected) => {
    const message = ledgerIntegrityErrorMessage(
      Object.assign(new Error(`at ${secret} value 42.17`), { code }),
    );
    expect(message).toMatch(expected);
    expect(message).not.toContain("S3cr3t");
    expect(message).not.toContain("127.0.0.1");
    expect(message).not.toContain("42.17");
  });

  it("FIN-04@PoC FR 9: an error without a code gives its class only", () => {
    expect(ledgerIntegrityErrorMessage(new TypeError(secret))).toBe(
      "The integrity check failed (TypeError).",
    );
    expect(ledgerIntegrityErrorMessage(Object.assign(new Error(secret), { code: secret }))).toBe(
      "The integrity check failed (Error).",
    );
    expect(ledgerIntegrityErrorMessage("x")).toBe("The integrity check failed (string).");
  });
});
