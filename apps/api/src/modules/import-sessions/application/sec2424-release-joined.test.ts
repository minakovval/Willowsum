import { describe, expect, it } from "vitest";
import type { StatementChecks } from "../../file-parsers/index.ts";
import { judgeFiles } from "./account-join.ts";
import { accountRows } from "./account-rows.ts";
import { releaseJoined } from "./decisions.ts";
import { slotOf, type Decided, type DecisionInput, type FileReview, type StoredDecision } from "./review.ts";

/** IMP-08@main-flows FR 21: no set of files stays together without the proof that joined it. Synthetic checks. */
const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
const review = (n: number, opening: string, closing: string, more: object = {}): FileReview =>
  ({
    batchFileId: id(n),
    batchId: id(9),
    accountId: null,
    accountCurrency: null,
    suggestedAccountId: null,
    checks: {
      currency: "EUR",
      currencies: ["EUR"],
      controls: [],
      bounds: { start: `2026-0${n}-01`, end: `2026-0${n}-28`, opening, closing, currency: "EUR" },
      account: { status: "match", reasons: [] },
      detected: { bank: "Приклад Банк", mask: "…4417", currency: "EUR", bankInDirectory: false },
    } as unknown as StatementChecks,
    ...more,
  }) as unknown as FileReview;
const stored = (d: DecisionInput): Decided => ({
  slot: slotOf(d),
  fileId: d.fileId,
  decision: d as StoredDecision,
  decidedBy: id(8),
  decidedAt: new Date(0),
});
const own = (n: number, more: object) =>
  stored({ kind: "file-account", fileId: id(n), account: "own", ...more } as DecisionInput);

function memory(reviews: readonly FileReview[], initial: readonly Decided[]) {
  let now = [...initial];
  return {
    now: () => now,
    tx: {
      reviews: async () => reviews,
      decisions: async () => [...now],
      dropDecisions: async (_: string, fileId: string) => {
        now = now.filter((d) => d.fileId !== fileId && d.fileId !== null);
      },
      upsertDecision: async (_: string, d: Decided) => {
        now = [...now.filter((x) => x.slot !== d.slot), d];
      },
    } as unknown as Parameters<typeof releaseJoined>[0],
  };
}
const together = (decisions: readonly Decided[], head: string) =>
  decisions.flatMap((d) =>
    d.decision.kind === "file-account" && d.decision.intoFile === head ? [d.fileId!] : [],
  );

describe("IMP-08@main-flows FR 21: releaseJoined", () => {
  // Balances at each border of four files; two levels, so that some rests still meet and some do not.
  const levels = ["100.00", "200.00"];
  const chains = Array.from({ length: 32 }, (_, bits) =>
    [0, 1, 2, 3, 4].map((i) => levels[(bits >> i) & 1]!),
  );

  it("IMP-08@main-flows FR 21: whatever file leaves a proven row of four, the rest is proven or asked again", async () => {
    let released = 0;
    let kept = 0;
    for (const c of chains)
      for (const head of [1, 2, 3, 4])
        for (const leaving of [1, 2, 3, 4]) {
          const files = [1, 2, 3, 4].map((n) => review(n, c[n - 1]!, c[n]!));
          expect(judgeFiles(files).status).toBe("proven");
          const batchOwn = stored({
            kind: "group",
            fileId: null,
            group: "review",
            action: "accept",
          } as DecisionInput);
          const m = memory(files, [
            own(head, { action: "create", name: "Рахунок" }),
            ...[1, 2, 3, 4]
              .filter((n) => n !== head)
              .map((n) => own(n, { action: "merge", intoFile: id(head) })),
            batchOwn,
          ]);
          await releaseJoined(m.tx, id(9), id(leaving));
          const left = m.now().filter((d) => d.fileId !== id(leaving));
          expect(left).toContainEqual(batchOwn);
          const put = together(left, id(head));
          const rest = files.filter((f) => f.batchFileId !== id(leaving));
          if (leaving === head || judgeFiles(rest).status !== "proven") {
            expect(put).toEqual([]);
            released++;
          } else {
            expect(put).toHaveLength(2);
            kept++;
          }
        }
    expect(released).toBeGreaterThan(0);
    expect(kept).toBeGreaterThan(0);
  });

  it("IMP-08@main-flows FR 21: files joined from an offer stay when another of them leaves", async () => {
    const files = [review(1, "1.00", "2.00"), review(2, "5.00", "6.00"), review(3, "7.00", "8.00")];
    const m = memory(files, [
      own(1, { action: "create", name: "Рахунок" }),
      own(2, { action: "merge", intoFile: id(1) }),
      own(3, { action: "merge", intoFile: id(1) }),
    ]);
    await releaseJoined(m.tx, id(9), id(2));
    expect(together(m.now(), id(1))).toContain(id(3));
  });
});

describe("IMP-08@main-flows FR 21: a shared or skipped row is called joined only with the whole proof", () => {
  const MINE = "00000000-0000-4000-8000-0000000000a1";
  const forms = new Map([1, 2].map((n) => [id(n), "form"]));
  const existing = (n: number) => own(n, { action: "existing", accountId: MINE });
  const jan = review(1, "100.00", "250.00");
  const feb = review(2, "250.00", "180.00");
  const checks = (f: FileReview, more: object) => ({ ...f, checks: { ...f.checks, ...more } }) as FileReview;

  it("IMP-08@main-flows FR 21: a file of several currencies does not make a joined row", () => {
    const rows = accountRows(
      [jan, checks(feb, { currencies: ["EUR", "USD"] })],
      [existing(1), existing(2)],
      forms,
    );
    expect(rows.map((r) => [r.parts.length, r.joined])).toEqual([[2, null]]);
  });

  it("IMP-08@main-flows FR 21: another card number does not make a joined row", () => {
    const other = checks(feb, { detected: { ...feb.checks.detected, mask: "…9021" } });
    const rows = accountRows([jan, other], [existing(1), existing(2)], forms);
    expect(rows.map((r) => [r.parts.length, r.joined])).toEqual([[2, null]]);
  });

  it("IMP-08@main-flows FR 21: two earlier accounts of the files are not one offer", () => {
    const seen = (f: FileReview, accountId: string) =>
      checks(f, { previousAccounts: [{ key: "own", accountId }] });
    const rows = accountRows([seen(jan, id(6)), seen(feb, id(7))], [existing(1), existing(2)], forms);
    expect(rows).toMatchObject([{ joined: { status: "proven" }, previousAccountId: null }]);
  });

  it("IMP-08@main-flows FR 21: skipped files bound to an account stay apart", () => {
    const rows = accountRows(
      [jan, { ...feb, accountId: MINE }],
      [own(1, { action: "skip" }), own(2, { action: "skip" })],
      forms,
    );
    expect(rows.map((r) => [r.parts.length, r.accountId])).toEqual([
      [1, null],
      [1, null],
    ]);
  });

  it("IMP-08@main-flows FR 21: skipped files without the proof are not offered to be joined", () => {
    const other = review(2, "251.00", "180.00");
    const rows = accountRows([jan, other], [own(1, { action: "skip" }), own(2, { action: "skip" })], forms);
    expect(rows.map((r) => [r.joined, r.offer])).toEqual([
      [null, null],
      [null, null],
    ]);
  });

  it("IMP-08@main-flows FR 21: one account of a file with several keeps its key in the shared row", () => {
    const account = (key: string) => ({
      key,
      name: key,
      source: "column",
      currency: "EUR",
      period: null,
      rowCount: 1,
    });
    const several = checks(feb, {
      accounts: { source: "column", accounts: [account("a0"), account("a1")], unassigned: 0 },
    });
    const one = stored({
      kind: "file-account",
      fileId: id(2),
      account: "a0",
      action: "existing",
      accountId: MINE,
    } as DecisionInput);
    const rows = accountRows([jan, several], [existing(1), one], forms);
    expect(rows[0]).toMatchObject({
      parts: [
        { fileId: id(1), key: null },
        { fileId: id(2), key: "a0" },
      ],
      joined: null,
    });
  });
});
