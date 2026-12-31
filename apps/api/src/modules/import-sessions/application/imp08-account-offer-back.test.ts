import { describe, expect, it } from "vitest";
import type { StatementChecks } from "../../file-parsers/index.ts";
import { joinFiles, overtakenDefaults } from "./account-join.ts";
import { accountRows } from "./account-rows.ts";
import { releaseJoined } from "./decisions.ts";
import {
  checkDecision,
  readiness,
  slotOf,
  type Decided,
  type DecisionInput,
  type FileReview,
  type StoredDecision,
} from "./review.ts";

/**
 * IMP-08@main-flows FR 21: an offer to join files which the person did not answer comes back. The default the screen
 * saved on leaving carries `byDefault` and is no answer of the person. Synthetic checks.
 */
const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
const BATCH = id(9);
const MINE = "00000000-0000-4000-8000-0000000000a1";

const review = (
  n: number,
  [start, end]: [string, string],
  [opening, closing]: [string | null, string | null],
  accountId: string | null = null,
): FileReview =>
  ({
    batchFileId: id(n),
    batchId: BATCH,
    accountId,
    accountCurrency: null,
    suggestedAccountId: null,
    checks: {
      currency: "EUR",
      currencies: ["EUR"],
      controls: [],
      bounds: { start, end, opening, closing, currency: "EUR" },
      account: { status: "match", reasons: [] },
      detected: { bank: "Приклад Банк", mask: "…4417", currency: "EUR", bankInDirectory: false },
    } as unknown as StatementChecks,
  }) as unknown as FileReview;

const jan = review(1, ["2026-01-01", "2026-01-31"], ["100.00", "250.00"]);
/** Opens with another balance than January closes with: offered, not proven. */
const apart = review(2, ["2026-02-01", "2026-02-28"], ["251.00", "180.00"]);
const meets = review(2, ["2026-02-01", "2026-02-28"], ["250.00", "180.00"]);
const forms = new Map([1, 2].map((n) => [id(n), "form"]));

const own = (n: number, more: object): Decided => {
  const d = { kind: "file-account", fileId: id(n), account: "own", ...more } as DecisionInput;
  return {
    slot: slotOf(d),
    fileId: id(n),
    decision: d as StoredDecision,
    decidedBy: id(8),
    decidedAt: new Date(0),
  };
};
const create = (n: number, more: object = {}) =>
  own(n, { action: "create", name: "part", currency: "EUR", ...more });
const byDefault = (n: number) =>
  create(n, { byDefault: true, balances: [{ currency: "EUR", amount: "1.00" }] });

describe("IMP-08@main-flows FR 21: an unanswered offer comes back", () => {
  it("IMP-08@main-flows FR 21: a default the screen saved is no decision on the file — the offer stays, the choice shows", () => {
    const rows = accountRows([jan, apart], [byDefault(1), byDefault(2)], forms);
    expect(rows.map((r) => r.decision)).toEqual(["create", "create"]);
    expect(rows.map((r) => r.offer?.fileIds)).toEqual([
      [id(1), id(2)],
      [id(1), id(2)],
    ]);
  });

  it("IMP-08@main-flows FR 21: a choice the person made is an answer — no offer", () => {
    expect(joinFiles([jan, apart], [create(1), create(2)], forms)).toEqual([]);
    expect(accountRows([jan, apart], [create(1), create(2)], forms).map((r) => r.offer)).toEqual([
      null,
      null,
    ]);
  });

  it("IMP-08@main-flows FR 21: files proven since are one row with no decision, no balance and no name of the saved default", () => {
    const rows = accountRows([jan, meets], [byDefault(1), byDefault(2)], forms);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      parts: [
        { fileId: id(1), key: null },
        { fileId: id(2), key: null },
      ],
      decision: null,
      name: "…4417",
      balances: [],
      balanceMissing: false,
      joined: { status: "proven" },
    });
  });

  it("IMP-08@main-flows FR 21: the decision takes `byDefault` only for «Створити рахунок» of a file's own account", () => {
    const files = new Map([jan, apart].map((f) => [f.batchFileId, f]));
    const input = (more: object) =>
      ({ kind: "file-account", fileId: id(2), account: "own", byDefault: true, ...more }) as DecisionInput;
    expect(checkDecision(input({ action: "create", name: "Рахунок" }), files, 0)).toMatchObject({
      action: "create",
      byDefault: true,
    });
    expect(
      checkDecision(
        { ...input({ action: "create", name: "Рахунок" }), byDefault: undefined } as never,
        files,
        0,
      ),
    ).not.toHaveProperty("byDefault");
    const listed = {
      ...apart,
      checks: {
        ...apart.checks,
        accounts: {
          source: "column",
          accounts: [{ key: "a0", name: "Синтетичний", currency: "EUR" }],
          unassigned: 0,
        },
      },
    } as unknown as FileReview;
    const refused: [DecisionInput, ReadonlyMap<string, FileReview>][] = [
      [input({ action: "existing", accountId: MINE }), files],
      [input({ action: "merge", intoFile: id(1) }), files],
      [input({ action: "skip" }), files],
      [input({ action: "create", account: "a0" }), new Map([...files, [id(2), listed]])],
    ];
    for (const [d, known] of refused)
      expect(() => checkDecision(d, known, 0)).toThrow(expect.objectContaining({ issue: "NOT_IN_CHECKS" }));
  });
});

describe("IMP-08@main-flows FR 21: a saved default of files proven since answers nothing at the apply", () => {
  const applied = (r: FileReview) =>
    ({
      ...r,
      checks: { ...r.checks, clarifications: [], flags: [], signs: { rows: [], unconfirmed: [] } },
    }) as unknown as FileReview;
  const files = [applied(jan), applied(meets)];
  const defaults = [byDefault(1), byDefault(2)];
  const asked = (of: readonly FileReview[], decisions: readonly Decided[]) =>
    readiness(of, decisions, overtakenDefaults(decisions, joinFiles(of, decisions, forms)));

  it("IMP-08@main-flows FR 21: readiness asks for the account of each such file and changes no plan", () => {
    const r = asked(files, defaults);
    expect(r.ready).toBe(false);
    expect(r.refusals).toMatchObject([
      {
        code: "confirm-account",
        files: [
          { fileId: id(1), missing: true },
          { fileId: id(2), missing: true },
        ],
      },
    ]);
    expect(r.files).toEqual(readiness(files, defaults).files);
    expect(accountRows(files, defaults, forms).map((x) => x.decision)).toEqual([null]);
  });

  it.each([
    ["a choice of the person", files, [create(1), create(2)]],
    ["defaults of files only offered", [applied(jan), applied(apart)], defaults],
    ["the saved row", files, [byDefault(1), own(2, { action: "merge", intoFile: id(1) })]],
  ] as const)("IMP-08@main-flows FR 21: %s stays ready", (_, of, decisions) => {
    expect(asked(of, decisions).ready).toBe(true);
  });
});

describe("IMP-08@main-flows FR 8: two files of one account ending the same day", () => {
  const printed = review(2, ["2026-01-01", "2026-01-31"], [null, "180.00"]);
  /** No printed closing balance: only the balance after its last row. */
  const beside = (accountId: string | null = null): FileReview => {
    const r = review(1, ["2026-01-01", "2026-01-31"], [null, null], accountId);
    return { ...r, checks: { ...r.checks, bounds: { ...r.checks.bounds, closingOfRows: "1062" } } };
  };
  const joined = [create(1), own(2, { action: "merge", intoFile: id(1) })];

  it.each([
    ["the rows' file first", [beside(MINE), { ...printed, accountId: MINE }], []],
    ["the printed file first", [{ ...printed, accountId: MINE }, beside(MINE)], []],
    ["files put together by the person", [beside(), printed], joined],
  ] as const)(
    "IMP-08@main-flows FR 8: %s — the printed closing balance is offered",
    (_, files, decisions) => {
      const rows = accountRows(files, decisions, forms);
      expect(rows.map((r) => r.suggestedBalance?.amount)).toEqual(["180.00"]);
    },
  );

  // The other file may hold a «pending» row: its day is not in `bounds.end`, and the row is written to the account.
  const silent = review(2, ["2026-01-10", "2026-01-31"], [null, null]);
  const earlier = review(2, ["2026-01-10", "2026-01-20"], [null, null]);
  it.each([
    ["both end the same day", [beside(), silent], joined],
    ["the other file ends earlier", [beside(), earlier], joined],
    ["both are one account of the space", [beside(MINE), { ...silent, accountId: MINE }], []],
  ] as const)(
    "IMP-08@main-flows FR 8: %s and print no closing balance — nothing is offered for them together",
    (_, files, decisions) => {
      expect(accountRows([files[0]], [], forms)[0]!.suggestedBalance).toMatchObject({ amount: "1062" });
      const rows = accountRows(files, decisions, forms);
      expect(rows.map((r) => r.suggestedBalance)).toEqual([null]);
    },
  );

  it("IMP-08@main-flows FR 8: the printed file leaves two others — its balance is not replaced by one file's rows", async () => {
    const third = { ...silent, batchFileId: id(3) };
    const stored: Decided[] = [
      create(1, { balances: [{ currency: "EUR", amount: "180.00" }] }),
      own(2, { action: "merge", intoFile: id(1) }),
      own(3, { action: "merge", intoFile: id(1) }),
    ];
    const tx = {
      decisions: async () => [...stored],
      reviews: async () => [beside(), printed, third],
      dropDecisions: async () => {},
      upsertDecision: async (_: string, next: Decided) => {
        stored.splice(0, stored.length, ...stored.filter((d) => d.slot !== next.slot), next);
      },
    };
    await releaseJoined(tx as unknown as Parameters<typeof releaseJoined>[0], BATCH, id(2));
    expect(stored.find((d) => d.fileId === id(1))!.decision).not.toHaveProperty("balances");
  });

  it("IMP-08@main-flows FR 8: the printed file leaves — the balance taken from the offer follows the rows'", async () => {
    const stored: Decided[] = [
      create(1, { balances: [{ currency: "EUR", amount: "180.00" }] }),
      own(2, { action: "merge", intoFile: id(1) }),
    ];
    const tx = {
      decisions: async () => [...stored],
      reviews: async () => [beside(), printed],
      dropDecisions: async (_: string, fileId: string) => {
        stored.splice(0, stored.length, ...stored.filter((d) => d.fileId !== fileId));
      },
      upsertDecision: async (_: string, next: Decided) => {
        stored.splice(0, stored.length, ...stored.filter((d) => d.slot !== next.slot), next);
      },
    };
    await releaseJoined(tx as unknown as Parameters<typeof releaseJoined>[0], BATCH, id(2));
    const head = stored.find((d) => d.fileId === id(1))!.decision;
    expect(head).toMatchObject({ balances: [{ currency: "EUR", amount: "1062" }] });
  });
});
