import { describe, expect, it } from "vitest";
import type { StatementChecks } from "../../file-parsers/index.ts";
import { accountRows } from "./account-rows.ts";
import { currenciesToAdd } from "./apply.ts";
import {
  ADD_CURRENCIES_MAX,
  checkDecision,
  readiness,
  slotOf,
  type Decided,
  type DecisionInput,
  type FileReview,
} from "./review.ts";

/**
 * IMP-02@main-flows FR 3, AC3 (G14 part 2): «Це мій наявний» with «+ додати ще валюту» is a decision of the draft; the
 * `foreign-account` flag no longer asks for «Так, це правильний рахунок» when every foreign currency is chosen to be
 * added; the apply carries the list out. Pure; synthetic values; codes only, no money is added up.
 */
const FILE = "00000000-0000-4000-8000-000000000001";
const OTHER = "00000000-0000-4000-8000-000000000002";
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

const foreign = (list: string) =>
  checks({
    account: { status: "mismatch", reasons: [{ kind: "currency", file: list, account: "EUR" }] },
    flags: [{ code: "foreign-account", severity: "block" }],
  });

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

describe("IMP-02@main-flows FR 3, AC3 (G14 part 2): the decision «+ додати ще валюту» of «Це мій наявний»", () => {
  it("IMP-02@main-flows AC3: the decision keeps the currencies to add, each once, sorted, as codes", () => {
    const f = file(checks({ currencies: ["EUR", "GBP", "PLN"] }), FILE, null);
    const [d] = decided([f], [pick(FILE, ["PLN", "GBP", "GBP"])]);
    expect(d!.decision).toMatchObject({ action: "existing", addCurrencies: ["GBP", "PLN"] });
  });

  it("IMP-02@main-flows FR 3: a currency the file does not have, an unknown code or a lowercase one is refused", () => {
    const f = file(checks(), FILE, null);
    for (const bad of [["USD"], ["XXX1"], ["gbp"], ["ZZZ"]])
      expect(() => decided([f], [pick(FILE, bad)])).toThrow(
        expect.objectContaining({ issue: "ADD_CURRENCY_INVALID" }),
      );
  });

  it("IMP-02@main-flows FR 3: the list is capped at 20 (issue #1774); 21 codes are refused before any of them is read", () => {
    const f = file(checks(), FILE, null);
    expect(ADD_CURRENCIES_MAX).toBe(20);
    const many = Array.from({ length: 21 }, () => "GBP");
    expect(() => decided([f], [pick(FILE, many)])).toThrow(
      expect.objectContaining({ issue: "ADD_CURRENCY_INVALID" }),
    );
  });

  it("IMP-02@main-flows FR 3: only «Це мій наявний» takes currencies to add; «Створити рахунок» and «Пропустити» with a list are refused", () => {
    const f = file(checks(), FILE, null);
    for (const action of ["create", "skip"] as const)
      expect(() =>
        decided(
          [f],
          [
            {
              kind: "file-account",
              fileId: FILE,
              account: "own",
              action,
              ...(action === "create" ? { name: "Revolut", currency: "EUR" } : {}),
              addCurrencies: ["GBP"],
            },
          ],
        ),
      ).toThrow(expect.objectContaining({ issue: "ADD_CURRENCY_INVALID" }));
  });

  it("IMP-02@main-flows FR 3: the file bound to an account keeps it — the decision naming another account is refused", () => {
    const f = file(foreign("GBP"));
    expect(() => decided([f], [pick(FILE, ["GBP"], "00000000-0000-4000-8000-0000000000a2")])).toThrow(
      expect.objectContaining({ issue: "UNKNOWN_ACCOUNT" }),
    );
  });

  it("IMP-02@main-flows FR 3: a bound file whose account fits takes no own-account decision (nothing to add)", () => {
    expect(() => decided([file(checks())], [pick(FILE, ["GBP"])])).toThrow(
      expect.objectContaining({ issue: "NOT_IN_CHECKS" }),
    );
  });
});

describe("IMP-02@main-flows AC3 (G14 part 2): the foreign-account flag and the readiness", () => {
  it("IMP-02@main-flows AC3: a foreign currency of the file that is not chosen still asks «Підтвердіть рахунок»", () => {
    const f = file(foreign("GBP"));
    expect(readiness([f], []).refusals.map((r) => r.code)).toContain("confirm-account");
    expect(readiness([f], decided([f], [pick(FILE)])).refusals.map((r) => r.code)).toContain(
      "confirm-account",
    );
  });

  it("IMP-02@main-flows AC3: every foreign currency chosen to be added — the flag no longer blocks", () => {
    const f = file(foreign("GBP, PLN"));
    const f2 = { ...f, checks: { ...f.checks, currencies: ["EUR", "GBP", "PLN"] } } as FileReview;
    expect(readiness([f2], decided([f2], [pick(FILE, ["GBP", "PLN"])])).ready).toBe(true);
  });

  it("IMP-02@main-flows AC3: only some of the foreign currencies chosen — still blocked", () => {
    const f = file(foreign("GBP, PLN"));
    const f2 = { ...f, checks: { ...f.checks, currencies: ["EUR", "GBP", "PLN"] } } as FileReview;
    expect(readiness([f2], decided([f2], [pick(FILE, ["GBP"])])).ready).toBe(false);
  });

  it("IMP-02@main-flows AC3: another reason of the mismatch (a number, the bank) is not cleared by adding a currency", () => {
    const c = checks({
      account: {
        status: "mismatch",
        reasons: [
          { kind: "currency", file: "GBP", account: "EUR" },
          { kind: "iban", file: "…4821", account: "…1190" },
        ],
      },
    });
    const f = file(c);
    expect(readiness([f], decided([f], [pick(FILE, ["GBP"])])).ready).toBe(false);
  });

  it("IMP-02@main-flows AC3: the choice of one file does not clear the same flag of another file", () => {
    const a = file(foreign("GBP"));
    const b = file(foreign("GBP"), OTHER);
    const r = readiness([a, b], decided([a, b], [pick(FILE, ["GBP"])]));
    expect(r.refusals.map((x) => [x.code, x.files.map((y) => y.fileId)])).toEqual([
      ["confirm-account", [OTHER]],
    ]);
  });

  it("IMP-02@main-flows AC3: a stored decision for another account than the file's does not clear the flag", () => {
    const f = file(foreign("GBP"));
    const forged: Decided[] = [
      {
        slot: `file-account:${FILE}:own`,
        fileId: FILE,
        decision: {
          kind: "file-account",
          fileId: FILE,
          account: "own",
          action: "existing",
          accountId: "00000000-0000-4000-8000-0000000000a2",
          addCurrencies: ["GBP"],
        },
        decidedBy: FILE,
        decidedAt: AT,
      },
    ];
    expect(readiness([f], forged).ready).toBe(false);
  });
});

describe("IMP-02@main-flows AC3 (G14 part 2): what the step and the apply read from the decisions", () => {
  it("IMP-02@main-flows AC3: the row of the step lists the currencies chosen to be added", () => {
    const f = file(foreign("GBP"));
    const [row] = accountRows([f], decided([f], [pick(FILE, ["GBP"])]));
    expect(row!.decision).toBe("existing");
    expect(row!.addCurrencies).toEqual(["GBP"]);
  });

  it("IMP-02@main-flows AC3: the apply gets the currencies by account, the union of the files, each once, sorted", () => {
    const a = file(checks({ currencies: ["EUR", "GBP", "PLN"] }), FILE, null);
    const b = file(checks({ currencies: ["EUR", "GBP"] }), OTHER, null);
    const d = decided([a, b], [pick(FILE, ["PLN", "GBP"]), pick(OTHER, ["GBP"])]);
    expect(currenciesToAdd([a, b], d)).toEqual({ [REVOLUT]: ["GBP", "PLN"] });
  });

  it("IMP-02@main-flows AC3: a decision of a file that is not in the batch, or with no list, adds nothing", () => {
    const a = file(checks(), FILE, null);
    const d = decided([a], [pick(FILE)]);
    expect(currenciesToAdd([a], d)).toEqual({});
    const withList = decided([a], [pick(FILE, ["GBP"])]);
    expect(currenciesToAdd([], withList)).toEqual({});
  });
});
