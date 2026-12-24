import { describe, expect, it } from "vitest";
import type { StatementChecks } from "../../file-parsers/index.ts";
import { joinFiles, overtakenDefaults } from "./account-join.ts";
import { releaseJoined, splitDisproved } from "./decisions.ts";
import {
  readiness,
  slotOf,
  type Decided,
  type DecisionInput,
  type FileReview,
  type StoredDecision,
} from "./review.ts";

/** IMP-08@main-flows FR 21: after files are asked again, the step offers to join them with the head again. Synthetic. */
const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
const MINE = "00000000-0000-4000-8000-0000000000a1";
const review = (n: number, opening: string, closing: string | null): FileReview =>
  ({
    batchFileId: id(n),
    batchId: id(9),
    accountId: null,
    accountCurrency: null,
    suggestedAccountId: null,
    history: { status: "none" },
    checks: {
      currency: "EUR",
      currencies: ["EUR"],
      controls: [],
      flags: [],
      clarifications: [],
      signs: { unconfirmed: [], rows: [] },
      bounds: { start: `2026-0${n}-01`, end: `2026-0${n}-28`, opening, closing, currency: "EUR" },
      account: { status: "match", reasons: [] },
      detected: { bank: "Приклад Банк", mask: "…4417", currency: "EUR", bankInDirectory: false },
    } as unknown as StatementChecks,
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
const HEAD = {
  action: "create",
  name: "Рахунок",
  currency: "EUR",
  balances: [{ currency: "EUR", amount: "5.00" }],
};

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
const headOf = (decisions: readonly Decided[]) => decisions.find((d) => d.fileId === id(1))!;
const offered = (reviews: readonly FileReview[], decisions: readonly Decided[]) =>
  joinFiles(reviews, decisions, new Map(reviews.map((r) => [r.batchFileId, "form"])));

const chain = [review(1, "1.00", "2.00"), review(2, "2.00", "3.00"), review(3, "3.00", "4.00")];
const joined = (head: object = HEAD) => [
  own(1, head),
  own(2, { action: "merge", intoFile: id(1) }),
  own(3, { action: "merge", intoFile: id(1) }),
];

function expectOfferedAgain(reviews: readonly FileReview[], decisions: readonly Decided[]) {
  expect(headOf(decisions).decision).toEqual({ ...own(1, HEAD).decision, byDefault: true });
  const groups = offered(reviews, decisions);
  expect(groups.map((g) => g.status)).toEqual(["offered"]);
  expect(groups[0]!.fileIds).toContain(id(1));
  const r = readiness(reviews, decisions, overtakenDefaults(decisions, groups));
  expect(r.ready).toBe(false);
}

describe("IMP-08@main-flows FR 21: the head of released files is offered to be joined again", () => {
  it("IMP-08@main-flows FR 21: a file leaving releaseJoined — the head's default is asked with the released", async () => {
    const m = memory(chain, joined());
    await releaseJoined(m.tx, id(9), id(2));
    const rest = chain.filter((f) => f.batchFileId !== id(2));
    expectOfferedAgain(
      rest,
      m.now().filter((d) => d.fileId !== id(2)),
    );
  });

  it("IMP-08@main-flows FR 21: a new reading that disproves — splitDisproved keeps the head offered", async () => {
    const m = memory(chain, joined());
    const after = review(2, "7.00", "3.00");
    await splitDisproved(m.tx, id(9), chain, after, m.now());
    expectOfferedAgain([chain[0]!, after, chain[2]!], m.now());
  });

  it.each([
    ["the row's offer", "4", "2.00"],
    ["typed", "5.00", "5.00"],
  ])("IMP-08@main-flows FR 21: the head's balance after a release — %s", async (_, amount, kept) => {
    // The dollar figure is the person's own: the row offers euros only.
    const usd = { currency: "USD", amount: "4.00" };
    const head = { ...HEAD, balances: [{ currency: "EUR", amount }, usd] };
    const expected = [{ currency: "EUR", amount: kept }, usd];
    const l = memory(chain, joined(head));
    await releaseJoined(l.tx, id(9), id(2));
    expect(headOf(l.now()).decision).toMatchObject({ balances: expected });
    const m = memory(chain, joined(head));
    await splitDisproved(m.tx, id(9), chain, review(2, "7.00", "3.00"), m.now());
    expect(headOf(m.now()).decision).toMatchObject({ balances: expected });
  });

  const eur = (amount: string) => ({ ...HEAD, balances: [{ currency: "EUR", amount }] });
  const two = (amount: string) => [own(1, eur(amount)), own(2, { action: "merge", intoFile: id(1) })];
  const bound = (r: FileReview): FileReview => ({ ...r, accountId: MINE });
  const withBounds = (r: FileReview, more: object): FileReview => ({
    ...r,
    checks: { ...r.checks, bounds: { ...r.checks.bounds, ...more } },
  });
  const inUsd = (r: FileReview) => withBounds(r, { currency: "USD" });
  const sameEnd = (r: FileReview) => withBounds(r, { end: "2026-01-28", start: "2026-01-01" });
  const several = (r: FileReview): FileReview => ({
    ...r,
    checks: { ...r.checks, accounts: { source: "column", accounts: [], unassigned: 0 } },
  });
  it.each<
    [string, readonly FileReview[], (m: ReturnType<typeof memory>) => Promise<void>, Decided[], object]
  >([
    [
      "the joined file of a two-file row leaves",
      chain.slice(0, 2),
      (m) => releaseJoined(m.tx, id(9), id(2)),
      two("3.00"),
      eur("2.00"),
    ],
    [
      "the last file leaves, the rest stay proven",
      chain,
      (m) => releaseJoined(m.tx, id(9), id(3)),
      joined(eur("4.00")),
      eur("3.00"),
    ],
    [
      "the only joined file is read for a space account",
      chain.slice(0, 2),
      (m) => splitDisproved(m.tx, id(9), chain.slice(0, 2), bound(chain[1]!), m.now()),
      two("3.00"),
      eur("2.00"),
    ],
    ...["3.00", "9.00", null].map(
      (
        closing,
      ): [
        string,
        readonly FileReview[],
        (m: ReturnType<typeof memory>) => Promise<void>,
        Decided[],
        object,
      ] => [
        `the only joined file is read as several accounts, closing ${closing}`,
        chain.slice(0, 2),
        (m) => splitDisproved(m.tx, id(9), chain.slice(0, 2), several(review(2, "2.00", closing)), m.now()),
        two("3.00"),
        eur("2.00"),
      ],
    ),
    [
      "a file joined by hand leaves",
      [chain[0]!, review(2, "7.00", "3.00")],
      (m) => releaseJoined(m.tx, id(9), id(2)),
      two("3.00"),
      eur("2.00"),
    ],
    [
      "the head's own file offers none",
      [review(1, "1.00", null), chain[1]!],
      (m) => releaseJoined(m.tx, id(9), id(2)),
      two("3.00"),
      { ...HEAD, balances: undefined },
    ],
    [
      "the head's own file offers another currency",
      [inUsd(chain[0]!), chain[1]!],
      (m) => releaseJoined(m.tx, id(9), id(2)),
      two("3.00"),
      { ...HEAD, balances: undefined },
    ],
    [
      "two files end on one day: the head's figure is the offer, the other one is typed",
      [sameEnd(chain[1]!), chain[0]!],
      (m) => releaseJoined(m.tx, id(9), id(2)),
      two("3.00"),
      eur("3.00"),
    ],
    [
      "an existing account's balance stays",
      chain.slice(0, 2),
      (m) => releaseJoined(m.tx, id(9), id(2)),
      [own(1, { ...eur("3.00"), action: "existing", accountId: MINE }), two("3.00")[1]!],
      { ...eur("3.00"), action: "existing", accountId: MINE },
    ],
    [
      "a typed balance stays",
      chain.slice(0, 2),
      (m) => releaseJoined(m.tx, id(9), id(2)),
      two("5.00"),
      eur("5.00"),
    ],
    [
      "the offer is the same after the change",
      chain,
      (m) => splitDisproved(m.tx, id(9), chain, chain[1]!, m.now()),
      joined(eur("4")),
      eur("4"),
    ],
  ])(
    "IMP-08@main-flows FR 21: the head's balance follows the row — %s",
    async (_, files, act, initial, head) => {
      const m = memory(files, initial);
      await act(m);
      // The head keeps its answer: nothing was released from it.
      expect(headOf(m.now()).decision).toEqual(own(1, JSON.parse(JSON.stringify(head))).decision);
    },
  );

  it.each([
    ["existing", { action: "existing", accountId: MINE }],
    ["skip", { action: "skip" }],
  ])("IMP-08@main-flows FR 21: a head answered «%s» stays as it was", async (_, head) => {
    const m = memory(chain, joined(head));
    await splitDisproved(m.tx, id(9), chain, review(2, "7.00", "3.00"), m.now());
    expect(headOf(m.now())).toEqual(own(1, head));
    const l = memory(chain, joined(head));
    await releaseJoined(l.tx, id(9), id(2));
    expect(headOf(l.now())).toEqual(own(1, head));
  });

  it("IMP-08@main-flows FR 21: a head with no released files is not touched", async () => {
    const two = [own(1, HEAD), own(2, { action: "merge", intoFile: id(1) })];
    const l = memory(chain.slice(0, 2), two);
    await releaseJoined(l.tx, id(9), id(2));
    expect(headOf(l.now())).toEqual(own(1, HEAD));
    const kept = memory(chain, joined());
    await splitDisproved(kept.tx, id(9), chain, review(2, "2.00", "3.00"), kept.now());
    expect(headOf(kept.now())).toEqual(own(1, HEAD));
    const tail = memory(chain, joined());
    await releaseJoined(tail.tx, id(9), id(3));
    expect(headOf(tail.now())).toEqual(own(1, HEAD));
  });
});
