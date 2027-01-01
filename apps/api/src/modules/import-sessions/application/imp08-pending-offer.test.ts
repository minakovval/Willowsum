import { describe, expect, it } from "vitest";
import type { StatementChecks } from "../../file-parsers/index.ts";
import { checksWithout } from "../adapters/http/routes.ts";
import { suggestedBalanceOf } from "./account-currency.ts";
import { accountRows } from "./account-rows.ts";
import { splitDisproved } from "./decisions.ts";
import { slotOf, type Decided, type DecisionInput, type FileReview, type StoredDecision } from "./review.ts";

/** IMP-08@main-flows FR 8: a file with «в обробці» rows and the balance offered for a new account. Synthetic. */
const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
const BATCH = id(9);
const MINE = "00000000-0000-4000-8000-0000000000a1";

const review = (
  n: number,
  pendingRows: "in-closing" | "outside" | null,
  { closing = "880.00" as string | null, end = "2026-01-31", accountId = null as string | null } = {},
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
      bounds: {
        start: "2026-01-01",
        end,
        opening: null,
        closing,
        currency: "EUR",
        ...(pendingRows && { pendingRows }),
      },
      account: { status: "match", reasons: [] },
      detected: { bank: "Приклад Банк", mask: "…4417", currency: "EUR", bankInDirectory: false },
    } as unknown as StatementChecks,
  }) as unknown as FileReview;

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
const into = (n: number) => own(n, { action: "merge", intoFile: id(1) });
const forms = new Map([1, 2, 3].map((n) => [id(n), "form"]));
const offers = (files: readonly FileReview[], decisions: readonly Decided[]) =>
  accountRows(files, decisions, forms).map((r) => r.suggestedBalance?.amount ?? null);

describe("IMP-08@main-flows FR 8: the offer of one file with «в обробці» rows", () => {
  it("IMP-08@main-flows FR 8: a closing that leaves them out is not offered; one that holds them is", () => {
    expect(suggestedBalanceOf(review(1, null), [])).toMatchObject({ amount: "880.00" });
    expect(suggestedBalanceOf(review(1, "in-closing"), [])).toMatchObject({ amount: "880.00" });
    expect(suggestedBalanceOf(review(1, "outside"), [])).toBeNull();
    expect(offers([review(1, "outside")], [])).toEqual([null]);
  });

  it("IMP-08@main-flows FR 8: the mark is the server's own", () => {
    expect((checksWithout(review(1, "outside").checks) as { bounds: object }).bounds).not.toHaveProperty(
      "pendingRows",
    );
  });
});

const TOGETHER = [create(1), into(2)];
const later = { end: "2026-02-28" };
const CASES: [string, FileReview[], string | null][] = [
  [
    "the later file's closing, the earlier marked «in»",
    [review(1, "in-closing"), review(2, null, later)],
    null,
  ],
  [
    "the later file's closing, the earlier marked «out»",
    [review(1, "outside"), review(2, null, later)],
    null,
  ],
  ["the marked file is the later one", [review(1, null), review(2, "in-closing", later)], "880.00"],
  ["the later one is marked «out»", [review(1, null), review(2, "outside", later)], null],
  ["same end, the head marked", [review(1, "outside"), review(2, null)], null],
  ["same end, the other marked", [review(1, null), review(2, "outside")], null],
  ["same end, both «in»", [review(1, "in-closing"), review(2, "in-closing")], null],
  [
    "same end, one «in», the other silent",
    [review(1, "in-closing"), review(2, null, { closing: null })],
    "880.00",
  ],
  ["no mark", [review(1, null), review(2, null, later)], "880.00"],
];

describe("IMP-08@main-flows FR 8 (FR 21): the offer of a row of several files", () => {
  it.each(CASES)("IMP-08@main-flows FR 8: %s", async (_name, files, amount) => {
    expect(offers(files, TOGETHER)).toEqual([amount]);
    expect(offers([...files].reverse(), TOGETHER)).toEqual([amount]);
    const bound = files.map((f) => ({ ...f, accountId: MINE }));
    expect(offers(bound, [])).toEqual([amount]);
    expect(offers([...bound].reverse(), [])).toEqual([amount]);

    // `rowOffer` agrees: the file is read again and now has the rows; the balance taken before follows the offer.
    for (const marked of files.filter((f) => f.checks.bounds.pendingRows)) {
      const bounds = { ...marked.checks.bounds };
      delete (bounds as { pendingRows?: string }).pendingRows;
      const before = files.map((f) => (f === marked ? { ...f, checks: { ...f.checks, bounds } } : f));
      const taken = offers(before, TOGETHER)[0];
      if (taken === null) continue;
      const stored: Decided[] = [create(1, { balances: [{ currency: "EUR", amount: taken }] }), into(2)];
      const tx = {
        decisions: async () => [...stored],
        dropDecisions: async () => {},
        upsertDecision: async (_: string, next: Decided) => {
          stored.splice(0, stored.length, ...stored.filter((d) => d.slot !== next.slot), next);
        },
      };
      await splitDisproved(tx as unknown as Parameters<typeof splitDisproved>[0], BATCH, before, marked, [
        ...stored,
      ]);
      const head = stored[0]!.fileId === id(1) ? stored[0]! : stored.find((d) => d.fileId === id(1))!;
      const { balances } = head.decision as { balances?: { amount: string }[] };
      expect(balances?.[0]?.amount ?? null).toBe(amount);
    }
  });
});
