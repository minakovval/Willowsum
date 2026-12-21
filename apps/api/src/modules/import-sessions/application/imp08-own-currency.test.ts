import { describe, expect, it } from "vitest";
import { OWN_ACCOUNT } from "./account-ids.ts";
import { ownCurrencies } from "./decisions.ts";
import type { Decided, FileReview, StoredDecision } from "./review.ts";

/**
 * IMP-08@main-flows FR 3, FR 8: «Файли» asks no account, so a file with no account column and no currency column is
 * read with no account and no currency. Its decision on «Рахунки» gives it the currency its rows are read in on
 * «Перевірка» and at the apply. Pure; synthetic ids.
 */
const FILE = "00000000-0000-4000-8000-000000000001";
const BOUND = "00000000-0000-4000-8000-000000000002";
const MINE = "00000000-0000-4000-8000-0000000000A1";

const review = (batchFileId: string, accountId: string | null, accountCurrency: string | null) =>
  ({ batchFileId, batchId: "b", accountId, accountCurrency }) as unknown as FileReview;
const files = (...r: FileReview[]) => new Map(r.map((x) => [x.batchFileId, x]));
const decided = (decision: Partial<StoredDecision> & Record<string, unknown>): Decided =>
  ({
    slot: "s",
    fileId: decision["fileId"],
    decision: { kind: "file-account", account: OWN_ACCOUNT, ...decision },
    decidedBy: "u",
    decidedAt: new Date(0),
  }) as unknown as Decided;

describe("IMP-08@main-flows FR 8: the currency of a file's own account decided on «Рахунки»", () => {
  it("IMP-08@main-flows FR 8: «Це мій наявний» gives the file the chosen account's one currency, «Створити рахунок» the currency it is made in", () => {
    const currencies = new Map([[MINE.toLowerCase(), "EUR"]]);
    const existing = decided({ fileId: FILE, action: "existing", accountId: MINE });
    expect(ownCurrencies(files(review(FILE, null, null)), [existing], currencies)).toEqual([
      review(FILE, null, "EUR"),
    ]);
    const create = decided({ fileId: FILE, action: "create", name: "rozbir", currency: "UAH" });
    expect(ownCurrencies(files(review(FILE, null, "EUR")), [create], undefined)).toEqual([
      review(FILE, null, "UAH"),
    ]);
  });

  it("IMP-08@main-flows FR 8: another decision takes it back; an account of several currencies gives none; a bound file and an unchanged one are not stored again", () => {
    const several = new Map([[MINE.toLowerCase(), null]]);
    const existing = decided({ fileId: FILE, action: "existing", accountId: MINE });
    expect(ownCurrencies(files(review(FILE, null, "EUR")), [existing], several)).toEqual([
      review(FILE, null, null),
    ]);
    const skip = decided({ fileId: FILE, action: "skip" });
    expect(ownCurrencies(files(review(FILE, null, "EUR")), [skip], undefined)).toEqual([
      review(FILE, null, null),
    ]);
    const onBound = decided({ fileId: BOUND, action: "existing", accountId: MINE });
    expect(ownCurrencies(files(review(BOUND, MINE, "UAH")), [onBound], several)).toEqual([]);
    expect(ownCurrencies(files(review(FILE, null, null)), [skip], undefined)).toEqual([]);
    // IMP-05 FR 10: a file bound by its own decision takes the currency of the new choice
    expect(
      ownCurrencies(
        files(review(BOUND, MINE, "UAH")),
        [onBound],
        new Map([[MINE.toLowerCase(), "EUR"]]),
        new Set([BOUND]),
      ),
    ).toEqual([review(BOUND, MINE, "EUR")]);
    const ofList = decided({ fileId: FILE, account: "a1", action: "existing", accountId: MINE });
    expect(
      ownCurrencies(files(review(FILE, null, null)), [ofList], new Map([[MINE.toLowerCase(), "EUR"]])),
    ).toEqual([]);
  });
});
