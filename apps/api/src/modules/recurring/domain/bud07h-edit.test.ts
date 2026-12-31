import { Money } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";
import {
  chargesInMonth,
  chargesOfFinishedMonth,
  editPayment,
  trackPayment,
  type Candidate,
  type ChargeMark,
  type EditablePayment,
  type PaymentFields,
} from "./index.ts";

/**
 * BUD-07@poc FR 23: «Змінити платіж» — «Зміни діють для майбутніх списань. Уже сплачені лишаться як були.» The charges
 * are projections, so the terms a payment had are kept up to the day before the change. Pure rules, synthetic amounts.
 */
const eur = (a: string) => Money.of(a, "EUR");
const TODAY = "2026-12-31";
const CREATED = "2026-09-01";

function tx(date: string, amount: string, more: Partial<Candidate> = {}): Candidate {
  return {
    id: `t-${date}-${amount}`,
    date,
    amount: eur(amount),
    value: eur(amount),
    converted: false,
    approximate: false,
    merchant: true,
    category: false,
    ...more,
  };
}

const gym: EditablePayment = {
  name: "Спортзал",
  expected: eur("40"),
  frequency: "month",
  anchorDate: "2026-09-10",
  categoryId: "c1",
  accountId: null,
  endDate: null,
  type: "expense",
  subscription: false,
  variable: false,
  current: null,
  former: [],
};

const PAID_40 = [
  tx("2026-09-10", "40"),
  tx("2026-10-10", "40"),
  tx("2026-11-10", "40"),
  tx("2026-12-10", "40"),
];

function track(
  p: EditablePayment,
  candidates: readonly Candidate[] = PAID_40,
  today = TODAY,
  marks: ReadonlyMap<string, ChargeMark> = new Map(),
) {
  return trackPayment({
    frequency: p.frequency,
    anchorDate: p.anchorDate,
    endDate: p.endDate,
    createdOn: CREATED,
    keptOn: null,
    type: p.type,
    base: p.expected,
    variable: p.variable,
    marks,
    candidates,
    former: (p.former ?? []).map((terms) => ({ ...terms, candidates })),
    from: "2025-11-01",
    today,
  });
}

/** The form saved on `today`: the charges are read as they are, then the edit is planned. */
function edit(
  p: EditablePayment,
  changes: Partial<PaymentFields>,
  candidates: readonly Candidate[] = PAID_40,
  today = TODAY,
): EditablePayment {
  const fields = { ...p, expected: p.current ?? p.expected, ...changes };
  return editPayment(p, fields, track(p, candidates, today).charges, today).payment;
}

const rows = (t: ReturnType<typeof track>) =>
  t.charges.map((c) => [c.dueOn, c.status, c.expected.toDecimalString()]);

const paidHistory = [
  ["2026-09-10", "paid", "40"],
  ["2026-10-10", "paid", "40"],
  ["2026-11-10", "paid", "40"],
  ["2026-12-10", "paid", "40"],
];

describe("BUD-07@poc FR 23: the paid charges stay as they were", () => {
  it("BUD-07@poc AC17: 40 → 45 holds for the next charge; the paid ones stay 40 and never bring 40 back", () => {
    const p = edit(gym, { expected: eur("45") });
    expect(p.former).toMatchObject([{ until: "2026-12-30" }]);
    const t = track(p);
    expect(rows(t)).toEqual([...paidHistory, ["2027-01-10", "expected", "45"]]);
    expect(t.expected).toEqual(eur("45"));
    expect(t.amountChange).toBeNull();
    // After the next payment of 45 nothing is learnt from the old 40s.
    const later = track(p, [...PAID_40, tx("2027-01-10", "45")], "2027-01-20");
    expect(later.expected).toEqual(eur("45"));
  });

  it("BUD-07@poc FR 23, FR 11: after the change a charge more than 5 % off updates the new amount, up and down", () => {
    const p = edit(gym, { expected: eur("45") });
    expect(track(p, [...PAID_40, tx("2027-01-10", "52")], "2027-01-20").expected).toEqual(eur("52"));
    expect(track(p, [...PAID_40, tx("2027-01-10", "30")], "2027-01-20").expected).toEqual(eur("30"));
    const down = edit(gym, { expected: eur("30") });
    expect(track(down).expected).toEqual(eur("30"));
  });

  it("BUD-07@poc AC18: another day or frequency leaves the paid charges as they were; month → week", () => {
    const moved = track(edit(gym, { anchorDate: "2027-01-03" }));
    expect(rows(moved)).toEqual([...paidHistory, ["2027-01-03", "expected", "40"]]);
    const weekly = track(edit(gym, { frequency: "week", anchorDate: "2027-01-02" }));
    expect(rows(weekly)).toEqual([...paidHistory, ["2027-01-02", "expected", "40"]]);
    expect(weekly.state).toBe("active");
  });

  it("BUD-07@poc FR 23: another category or type — the old charges keep the old ones in the months", () => {
    const p = edit(gym, { type: "income", categoryId: "c2" });
    const t = track(p);
    const fields = { ...p, id: "p1" };
    expect(chargesOfFinishedMonth(fields, t, "2026-11")).toMatchObject([
      { type: "expense", categoryId: "c1", status: "paid" },
    ]);
    expect(chargesInMonth(fields, t, "2026-12", TODAY)).toMatchObject([
      { type: "expense", categoryId: "c1", dueOn: "2026-12-10", status: "paid" },
    ]);
    expect(chargesInMonth(fields, t, "2027-01", TODAY)).toMatchObject([
      { type: "income", categoryId: "c2", dueOn: "2027-01-10" },
    ]);
  });

  it("BUD-07@poc FR 23: another currency — the old charges stay in the old one", () => {
    const p = edit(gym, { expected: Money.of("45", "USD") });
    const t = track(p);
    expect(t.charges.map((c) => c.expected.currency)).toEqual(["EUR", "EUR", "EUR", "EUR", "USD"]);
    expect(t.expected).toEqual(Money.of("45", "USD"));
  });

  it("BUD-07@poc FR 23: a variable payment's average starts anew from the amount set", () => {
    const variable = { ...gym, variable: true };
    const p = edit(variable, { expected: eur("60") });
    expect(track(p).expected).toEqual(eur("60"));
    const later = [...PAID_40, tx("2027-01-10", "70"), tx("2027-02-10", "71"), tx("2027-03-10", "72")];
    expect(track(p, later, "2027-02-20").expected).toEqual(eur("60"));
    expect(track(p, later, "2027-03-20").expected).toEqual(eur("71"));
  });

  it("BUD-07@poc FR 23: a charge of today or later already paid — the change starts the day after it", () => {
    const candidates = [...PAID_40, tx("2026-12-31", "40")];
    const early = { ...gym, anchorDate: "2027-01-02", former: [] };
    const p = edit(early, { expected: eur("45") }, candidates);
    expect(p.former).toMatchObject([{ until: "2027-01-02" }]);
    expect(rows(track(p, candidates)).slice(-2)).toEqual([
      ["2027-01-02", "paid", "40"],
      ["2027-02-02", "expected", "45"],
    ]);
  });

  it("BUD-07@poc FR 23: a second change the same day makes no empty or overlapping span", () => {
    const once = edit(gym, { expected: eur("45") });
    const twice = edit(once, { expected: eur("50"), anchorDate: "2027-01-05" });
    expect(twice.former).toEqual(once.former);
    expect(twice.expected).toEqual(eur("50"));
    const next = edit(twice, { expected: eur("55") }, PAID_40, "2027-01-02");
    expect(next.former!.map((t) => t.until)).toEqual(["2026-12-30", "2027-01-01"]);
  });

  it("BUD-07@poc FR 23: the name, the account and «Підписка» make no span and keep the learnt amount", () => {
    const learnt = { ...gym, current: eur("44") };
    const planned = editPayment(
      learnt,
      { ...learnt, expected: eur("44"), name: "Зал", accountId: "a1", subscription: true },
      [],
      TODAY,
    );
    expect(planned.added).toBeNull();
    expect(planned.payment).toMatchObject({ expected: eur("40"), current: eur("44"), name: "Зал" });
  });

  it("BUD-07@poc FR 23: an overdue charge before the change stays overdue, on the old terms, and the misses run on", () => {
    const paid = PAID_40.slice(0, 2);
    const p = edit(gym, { expected: eur("45") }, paid);
    const t = track(p, paid, "2027-01-20");
    expect(rows(t).slice(2)).toEqual([
      ["2026-11-10", "overdue", "40"],
      ["2026-12-10", "overdue", "40"],
      ["2027-01-10", "overdue", "45"],
      ["2027-02-10", "expected", "45"],
    ]);
    expect(t.missesInRow).toBe(3);
    expect(t.state).toBe("possibly-cancelled");
  });

  it("BUD-07@poc FR 23: a charge paid late stays paid when the new day is next to the payment", () => {
    const candidates = [...PAID_40.slice(0, 3), tx("2026-12-29", "40")];
    const p = edit(gym, { anchorDate: "2026-12-31" }, candidates);
    expect(rows(track(p, candidates)).slice(3)).toEqual([
      ["2026-12-10", "paid-late", "40"],
      ["2026-12-31", "expected", "40"],
      ["2027-01-31", "expected", "40"],
    ]);
  });

  it("BUD-07@poc FR 23: a charge paid late today stays paid when the date moves to today", () => {
    const candidates = [...PAID_40.slice(0, 3), tx("2026-12-31", "40")];
    const p = edit(gym, { anchorDate: "2026-12-31" }, candidates);
    expect(rows(track(p, candidates))[3]).toEqual(["2026-12-10", "paid-late", "40"]);
  });

  it("BUD-07@poc FR 23: a second change does not move a late payment to a later span", () => {
    const quarterly: EditablePayment = { ...gym, frequency: "quarter", anchorDate: "2026-09-01" };
    const weekly = edit(quarterly, { frequency: "week", anchorDate: "2026-10-05" }, [], "2026-10-01");
    const paid = [tx("2026-10-19", "40"), tx("2026-10-20", "40")];
    const p = edit(weekly, { expected: eur("41") }, paid, "2026-10-21");
    expect(rows(track(p, paid, "2026-10-21"))[0]).toEqual(["2026-09-01", "paid-late", "40"]);
  });
});
