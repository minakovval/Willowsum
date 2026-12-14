import { describe, expect, it } from "vitest";
import type { StatementChecks } from "../../file-parsers/index.ts";
import {
  checkDecision,
  readiness,
  slotOf,
  type Decided,
  type DecisionInput,
  type FileReview,
} from "./review.ts";

/**
 * sec1781 (security review of PR #1781), fixtures of imp02-g14b-add-currencies.test.ts. IMP-02@main-flows FR 3, AC3 (G14 part 2): «Це мій наявний» with «+ додати ще валюту» is a decision of the draft; the
 * `foreign-account` flag no longer asks for «Так, це правильний рахунок» when every foreign currency is chosen to be
 * added; the apply carries the list out. Pure; synthetic values; codes only, no money is added up.
 */
const FILE = "00000000-0000-4000-8000-000000000001";
const REVOLUT = "00000000-0000-4000-8000-0000000000a1";
const AT = new Date("2026-12-14T10:00:00Z");

const checks = (over: Record<string, unknown> = {}): StatementChecks =>
  ({
    currency: "EUR",
    currencies: ["EUR", "GBP"],
    bounds: { start: null, end: null, opening: null, closing: null, currency: null },
    account: { status: "match", reasons: [] },
    signs: { rows: [], unconfirmed: [], card: null },
    clarifications: [],
    flags: [],
    ...over,
  }) as unknown as StatementChecks;

const file = (c: StatementChecks, id = FILE, accountId: string | null = REVOLUT): FileReview =>
  ({
    batchFileId: id,
    batchId: "00000000-0000-4000-8000-0000000000b1",
    accountId,
    accountCurrency: "EUR",
    suggestedAccountId: null,
    checks: c,
    history: { status: "unknown" },
    previousFileId: null,
    recordedAt: AT,
  }) as unknown as FileReview;

function decided(files: readonly FileReview[], inputs: readonly DecisionInput[]): Decided[] {
  const map = new Map(files.map((f) => [f.batchFileId, f]));
  return inputs.map((d, i) => ({
    slot: slotOf(d),
    fileId: d.fileId,
    decision: checkDecision(d, map, i),
    decidedBy: FILE,
    decidedAt: AT,
  }));
}

const pick = (fileId: string, addCurrencies?: string[], accountId = REVOLUT): DecisionInput => ({
  kind: "file-account",
  fileId,
  account: "own",
  action: "existing",
  accountId,
  ...(addCurrencies ? { addCurrencies } : {}),
});

describe("sec1781: the foreign-account flag is cleared only by a currency reason", () => {
  it("IMP-02@main-flows AC3: a card or IBAN reason is never cleared by «+ додати ще валюту», also when its masked value reads like a chosen code", () => {
    for (const kind of ["card", "iban"] as const) {
      const c = checks({
        account: {
          status: "mismatch",
          reasons: [
            { kind: "currency", file: "GBP", account: "EUR" },
            { kind, file: "GBP", account: "EUR" },
          ],
        },
      });
      const f = file(c);
      expect(readiness([f], decided([f], [pick(FILE, ["GBP"])])).ready).toBe(false);
    }
  });

  it("IMP-02@main-flows AC3: a mismatch with no reason (the binding differs, nothing masked) is not cleared by a currency to add", () => {
    const f = file(checks({ account: { status: "mismatch", reasons: [] } }));
    expect(readiness([f], decided([f], [pick(FILE, ["GBP"])])).ready).toBe(false);
  });
});
