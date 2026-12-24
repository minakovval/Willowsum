import { describe, expect, it } from "vitest";
import type { StatementChecks } from "../../file-parsers/index.ts";
import { accountRows } from "./account-rows.ts";
import { accountParts } from "./apply.ts";
import { categoriesToCreate } from "./created-categories.ts";
import { recordChecks } from "./decisions.ts";
import {
  checkDecision,
  ownSkipped,
  readiness,
  slotOf,
  type Decided,
  type DecisionInput,
  type FileReview,
} from "./review.ts";

/**
 * Issue #2376: «Пропустити» on a file's own account. Synthetic checks of the shape the parse gives. Pure: no database,
 * no clock.
 */
const id = (n: string) => `00000000-0000-4000-8000-${n.padStart(12, "0")}`;
const [FILE, OTHER, BATCH, ACCOUNT, TARGET] = ["f1", "f2", "b1", "a1", "a2"].map(id) as [
  string,
  string,
  string,
  string,
  string,
];
const AT = new Date("2026-11-20T10:00:00Z");

/** A file with every kind of question: a control-sum mismatch, an amount, the order of day and month, a sign. */
const checks = (over: Partial<StatementChecks> = {}): StatementChecks =>
  ({
    currency: "EUR",
    bounds: { start: null, end: null, opening: null, closing: null, currency: null },
    account: { status: "match", reasons: [] },
    signs: { rows: [], unconfirmed: [2], card: null },
    clarifications: [
      { kind: "amount", row: 1, cell: "1.234", readings: [{ value: "1234", decimal: "," }] },
      { kind: "date-order", row: 1 },
    ],
    flags: [{ code: "checksum-mismatch" }, { code: "card-sign" }],
    ...over,
  }) as unknown as StatementChecks;

const file = (over: Partial<FileReview> = {}): FileReview =>
  ({
    batchFileId: FILE,
    batchId: BATCH,
    accountId: null,
    accountCurrency: "EUR",
    suggestedAccountId: null,
    checks: checks(),
    ...over,
  }) as FileReview;

const decided = (...inputs: DecisionInput[]): Decided[] => {
  const at = new Map<string, Decided>();
  for (const d of inputs)
    at.set(slotOf(d), {
      slot: slotOf(d),
      fileId: d.fileId,
      decision: d as never,
      decidedBy: "u",
      decidedAt: AT,
    });
  return [...at.values()];
};
const own = (action: "skip" | "existing" | "create", over: object = {}): DecisionInput => ({
  kind: "file-account",
  fileId: FILE,
  account: "own",
  action,
  ...over,
});
const skippedPlan = {
  balance: null,
  system: { reading: 0, "date-order": 0, sign: 0, flag: 0 },
  openFlags: [],
  accounts: [{ key: "own", accountId: null }],
};

describe("IMP-08@main-flows FR 13 (#2376): a skipped file holds nothing up", () => {
  it("IMP-08@main-flows FR 13: a file with no decision still waits for its account", () => {
    const r = readiness([file()], []);
    expect(r.ready).toBe(false);
    expect(r.refusals).toContainEqual({
      code: "confirm-account",
      files: [{ fileId: FILE, missing: true, reasons: [], suggestedAccountId: null }],
    });
  });

  it("IMP-08@main-flows FR 13: a skipped file with a mismatch, amount, date and sign questions blocks and counts nothing", () => {
    const r = readiness([file()], decided(own("skip")));
    expect(r).toMatchObject({ ready: true, refusals: [], files: [{ fileId: FILE, ...skippedPlan }] });
    expect(accountParts(file(), r.files[0]!, new Map())).toEqual([]);
  });

  it("IMP-08@main-flows FR 13: the other files are still asked for", () => {
    const r = readiness([file(), file({ batchFileId: OTHER })], decided(own("skip")));
    expect(r.refusals.flatMap((x) => x.files.map((f) => f.fileId))).toEqual([OTHER, OTHER]);
  });

  it("IMP-15@main-flows FR 3: a skipped file bound to an account goes to no part of it — never written there", () => {
    const bound = file({
      accountId: ACCOUNT,
      checks: checks({
        account: { status: "mismatch", reasons: [{ kind: "currency", file: "USD", account: "EUR" }] },
      }),
    });
    const skip = checkDecision(own("skip"), new Map([[FILE, bound]]), 0);
    const r = readiness([bound], decided(skip));
    expect(r).toMatchObject({ ready: true, files: [skippedPlan] });
    expect(accountParts(bound, r.files[0]!, new Map())).toEqual([]);
    // «Так, це правильний рахунок» does not take the skip back.
    const confirmed = readiness([bound], decided(skip, { kind: "account", fileId: FILE }));
    expect(accountParts(bound, confirmed.files[0]!, new Map())).toEqual([]);
  });

  it.each([
    ["existing", { accountId: TARGET }],
    ["create", { name: "Готівка", currency: "EUR" }],
  ] as const)(
    "IMP-08@main-flows FR 13: «%s» after «Пропустити» brings the file and its questions back",
    (action, over) => {
      const r = readiness([file()], decided(own("skip"), own(action, over)));
      expect(r.refusals.map((x) => x.code)).toEqual(["flags"]);
      expect(r.files[0]).toMatchObject({ system: { reading: 1, "date-order": 1, sign: 1, flag: 1 } });
      expect(r.files[0]!.accounts).toBeUndefined();
      expect(accountParts(file(), r.files[0]!, new Map())).toHaveLength(1);
    },
  );

  it("IMP-08@main-flows FR 8: «Рахунки» shows a skipped bound file apart from another file of the same account", () => {
    const rows = accountRows(
      [file({ accountId: ACCOUNT }), file({ batchFileId: OTHER, accountId: ACCOUNT })],
      decided(own("skip")),
    );
    expect(rows.map((r) => [r.decision, r.accountId, r.parts.map((p) => p.fileId)])).toEqual([
      ["skip", null, [FILE]],
      [null, ACCOUNT, [OTHER]],
    ]);
  });

  it("IMP-08@main-flows FR 13: no category is made for a skipped file", () => {
    const category: DecisionInput = {
      kind: "file-category",
      fileId: FILE,
      value: "Хобі",
      action: "create",
      name: "Хобі",
      newGroup: { name: "Дозвілля", type: "expense" },
    };
    expect(categoriesToCreate([file()], decided(category))).toHaveLength(1);
    expect(categoriesToCreate([file()], decided(category, own("skip")))).toEqual([]);
  });

  it("IMP-15@main-flows FR 3: a file with a list of accounts is never left out by an `own` decision: it is refused, and a stray one skips nothing", () => {
    const listed = file({
      checks: {
        ...checks(),
        accounts: { source: "column", accounts: [{ key: "a0" }, { key: "a1" }] },
      } as unknown as FileReview["checks"],
    });
    expect(() => checkDecision(own("skip"), new Map([[FILE, listed]]), 0)).toThrow();
    expect(ownSkipped(listed, new Map([[slotOf(own("skip")), own("skip") as never]]))).toBe(false);
    expect(ownSkipped(file(), new Map([[slotOf(own("skip")), own("skip") as never]]))).toBe(true);
  });

  it("IMP-15@main-flows FR 3: a skipped file read again keeps «Пропустити», unless it now has a list of accounts", async () => {
    const run = async (accounts?: object) => {
      const kept: unknown[] = [];
      const tx = {
        lockBatch: async () => ({ id: BATCH, state: "processing" }),
        files: async () => [{ id: FILE, fileId: "f", position: 1 }],
        reviews: async () => [file()],
        previousStatement: async () => null,
        upsertReview: async () => undefined,
        decisions: async () => decided(own("skip")),
        dropDecisions: async () => undefined,
        upsertDecision: async (_: string, d: unknown) => void kept.push(d),
        updateBatch: async () => undefined,
        enqueueHandOff: async () => undefined,
      };
      await recordChecks({ now: () => AT, newId: () => id("c1") } as never, tx as never, {
        actorId: null,
        batchId: BATCH,
        batchFileId: FILE,
        account: { id: null, currency: null },
        checks: { ...checks({ clarifications: [] }), ...(accounts ? { accounts } : {}) } as never,
      });
      return kept.length;
    };
    expect(await run()).toBe(1);
    expect(await run({ source: "column", accounts: [{ key: "a0", name: "Моно", source: "column" }] })).toBe(
      0,
    );
  });
});
