import { describe, expect, it } from "vitest";
import type { StatementChecks } from "../../file-parsers/index.ts";
import { maskedChecks } from "./decisions.ts";

/**
 * FLW-10@main-flows AC1, IMP-08@main-flows AC27 (main-flows PR 7): the card's facts of the parse worker are kept at the
 * boundary only when they have the shape of a card — a known encoding and delimiter, ISO dates, whole counts. The
 * worker's answer is not trusted. Pure; synthetic checks.
 */
const base = {
  currency: "UAH",
  figures: { opening: null, closing: null, totals: null, period: null },
  controls: [],
  bounds: { start: null, end: null, opening: null, closing: null, currency: null },
  account: { status: "not-checked", reasons: [] },
  signs: { rows: [], groups: [] },
  clarifications: [],
  flags: [],
};
const card = {
  kind: "statement",
  encoding: "windows-1251",
  delimiter: ";",
  period: { from: "2026-03-05", to: "2026-03-09" },
  rows: { parsed: 3, inTable: 4 },
  categoryQuestion: true,
};
const keep = (c: unknown) => maskedChecks({ ...base, card: c } as unknown as StatementChecks).card;

describe("FLW-10@main-flows AC1: the card at the boundary", () => {
  it("FLW-10@main-flows AC1: a well-formed card is kept as it is", () => {
    expect(keep(card)).toEqual(card);
  });

  it("FLW-10@main-flows AC1: an unknown encoding or delimiter, a text that is not a date and a free text are dropped, not passed on", () => {
    expect(keep({ ...card, encoding: "klingon", delimiter: "ab" })).toMatchObject({
      encoding: null,
      delimiter: null,
    });
    expect(keep({ ...card, period: { from: "05.03.2026", to: "2026-03-09" } })!.period).toBeNull();
    expect(keep({ ...card, period: { from: "2026-03-09", to: "2026-03-05" } })!.period).toBeNull();
    expect(keep({ ...card, extra: "4441 1111 2222 3333" })).not.toHaveProperty("extra");
  });

  it("FLW-10@main-flows AC1: counts that are not whole, or a share above one, or an unknown kind: no card", () => {
    expect(keep({ ...card, rows: { parsed: 5, inTable: 4 } })).toBeUndefined();
    expect(keep({ ...card, rows: { parsed: -1, inTable: 4 } })).toBeUndefined();
    expect(keep({ ...card, rows: { parsed: 1.5, inTable: 4 } })).toBeUndefined();
    expect(keep({ ...card, kind: "other" })).toBeUndefined();
    expect(keep("card")).toBeUndefined();
    expect(keep(undefined)).toBeUndefined();
  });
});
