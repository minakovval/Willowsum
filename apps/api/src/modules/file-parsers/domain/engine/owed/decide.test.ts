// Money or debt (ENG-05 FR 7), with the direction it unlocks. Synthetic rows only.
import { Decimal } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";

import { answerDirection, type DirectionCell, type DirectionRow } from "../direction/decide.ts";
import { answerOwed, decideOwed, OwedError, type Owed, type OwedInput } from "./decide.ts";

const dec = (text: string) => new Decimal(text);
const cell = (text: string): DirectionCell | null => {
  if (text === "") return null;
  const value = dec(text);
  return { value, sign: value.isNegative() ? "minus" : null, word: null };
};

const row = (amount: string | string[], balance: string | null = null): DirectionRow => ({
  cells: (Array.isArray(amount) ? amount : [amount]).map(cell),
  type: null,
  balance: balance === null ? null : dec(balance),
});

/** Rows whose printed balance moves by the changes given. */
function chained(amounts: readonly string[], changes: readonly string[], opening = "300"): DirectionRow[] {
  let balance = dec(opening);
  return amounts.map((amount, i) => {
    balance = balance.plus(changes[i]!);
    return row(amount, balance.toFixed());
  });
}

const day = (i: number) => new Date(Date.UTC(2026, 2, 1 + i)).toISOString().slice(0, 10);

function input(rows: readonly DirectionRow[], more: Partial<OwedInput> = {}): OwedInput {
  return {
    rows,
    headers: rows[0]!.cells.length === 2 ? ["Debit", "Credit"] : ["Amount"],
    opening: null,
    closing: null,
    headerContradicts: false,
    dateColumns: [[rows.map((_, i) => day(i))]],
    others: [],
    chosen: null,
    lines: [],
    descriptions: rows.map(() => null),
    ...more,
  };
}

const amounts = (owed: Owed) => owed.direction.rows.map((r) => r.amount?.toFixed() ?? null);
const noAmounts = (owed: Owed) => expect(amounts(owed).every((amount) => amount === null)).toBe(true);
/** Questions about the direction, once money or debt is known. */
const directionOpen = (owed: Owed) => owed.direction.rule?.basis === "open";

// A current account: what is spent is printed with a minus and lowers the balance.
const SIGNED = ["-10", "-20", "30", "-40", "50", "-60", "-70", "-80"];
const money = () => chained(SIGNED, SIGNED, "1000");
// A card: purchases raise the debt, the payment lowers it.
const CARD = ["54.20", "12.00", "33.10", "7.45", "-200.00", "81.00", "19.99", "5.00"];
const cardDebt = () => chained(CARD, CARD);
// Purchases printed with a minus and raising the debt: read as money they would come in.
const MINUS_UP = ["-54.20", "-12.00", "-33.10", "-7.45", "200.00", "-81.00", "-19.99", "-5.00"];
const turned = () =>
  chained(
    MINUS_UP,
    MINUS_UP.map((a) => dec(a).negated().toFixed()),
  );

describe("money or debt: the chosen account type", () => {
  it("ENG-05@engine FR 7: a money account proves money and the chain then proves the direction", () => {
    const owed = decideOwed(input(money(), { chosen: "money" }));
    expect(owed.balanceMeans).toMatchObject({ value: "money", basis: "proof", because: "chosen-account" });
    expect(owed.question).toBeNull();
    expect(amounts(owed)).toEqual(SIGNED.map((a) => dec(a).toFixed()));
  });

  it("ENG-05@engine FR 7 AC 6: a loan asks what the balance is, and the answer asks no direction", () => {
    const paid = ["40.00", "60.00", "25.80", "100.00", "30.00", "90.00", "15.00"];
    const rows = chained(
      paid,
      paid.map((a) => `-${a}`),
      "515.00",
    );
    const file = input(rows, { chosen: "debt", headers: ["Payment"], lines: ["Outstanding balance"] });
    const open = decideOwed({ ...file, opening: dec("515.00"), closing: rows[6]!.balance });
    expect(open.balanceMeans).toMatchObject({ value: null, basis: "open" });
    expect(open.question).toMatchObject({ field: "balance-sign", variants: ["debt", "money"] });
    expect(open.question!.example).toEqual({ figure: "balance", row: 0 });
    noAmounts(open);
    const done = answerOwed(open, "debt");
    expect(done.balanceMeans).toMatchObject({ value: "debt", basis: "person" });
    expect(done.question).toBeNull();
    // A payment lowers the debt: it comes in to the loan.
    expect(amounts(done)).toEqual(paid.map((a) => dec(a).toFixed()));
    expect(done.direction.rows.every((r) => r.rule.basis === "proof")).toBe(true);
    // Without the opening balance no link looks at the oldest row of a file of one sign: it stays open (ENG-03).
    expect(amounts(answerOwed(decideOwed(file), "debt"))[0]).toBeNull();
  });

  it("ENG-05@engine FR 7, edge case 1: a card with a credit limit line", () => {
    const open = decideOwed(
      input(cardDebt(), { chosen: "debt", headers: ["Amount"], lines: ["Credit limit 5000", "Balance"] }),
    );
    expect(open.question).toMatchObject({ field: "balance-sign", variants: ["debt", "money"] });
    noAmounts(open);
    const done = answerOwed(open, "debt");
    expect(done.direction.rows[0]!.amount!.toFixed()).toBe("-54.2");
    expect(done.direction.rows[4]!.amount!.toFixed()).toBe("200");
    expect(done.question).toBeNull();
    expect(done.direction.rows.every((r) => r.rule.basis === "proof")).toBe(true);
  });

  it("ENG-05@engine FR 7: until the answer a debt account has no evidential chain, whatever the file says", () => {
    const open = decideOwed(
      input(cardDebt(), {
        chosen: "debt",
        named: "debt",
        opening: dec("300"),
        closing: cardDebt()[7]!.balance,
      }),
    );
    noAmounts(open);
    expect(open.balanceMeans!.basis).toBe("open");
  });

  it("ENG-05@engine FR 7: the named type and the balance name only order the variants", () => {
    const named = decideOwed(input(cardDebt(), { chosen: "debt", named: "money" }));
    expect(named.question!.variants).toEqual(["money", "debt"]);
    const outweighed = decideOwed(
      input(cardDebt(), { chosen: "debt", named: "money", lines: ["Сума боргу"] }),
    );
    expect(outweighed.question!.variants).toEqual(["debt", "money"]);
    expect(named.balanceMeans!.basis).toBe("open");
  });

  it("ENG-05@engine FR 7: a balance printed below zero is asked about as it is printed", () => {
    const rows = chained(
      CARD,
      CARD.map((a) => dec(a).negated().toFixed()),
      "-300",
    );
    const open = decideOwed(input(rows, { chosen: "debt" }));
    expect(open.question!.variants).toEqual(["debt", "money"]);
    expect(open.balanceMeans!.alive).toEqual(["money", "debt"]);
    // «-354.20 is your debt»: the column counts money, below zero.
    const done = answerOwed(open, "debt");
    expect(done.balanceMeans!.value).toBe("money");
    expect(done.direction.rows[0]!.amount!.toFixed()).toBe("-54.2");
    expect(done.direction.rows[4]!.amount!.toFixed()).toBe("200");
  });

  it("ENG-05@engine FR 7: the question is shown on a row with a balance other than zero", () => {
    const rows = [row("5", "0"), row("5", null), row("5", "-5"), row("5", "10")];
    expect(decideOwed(input(rows)).question!.example).toEqual({ figure: "balance", row: 3 });
    expect(decideOwed(input(rows.slice(0, 3))).question!.example).toEqual({ figure: "balance", row: 2 });
  });

  it("ENG-05@engine FR 7: opening and closing balances are balances too", () => {
    const rows = [row("5"), row("7")];
    const open = decideOwed(input(rows, { opening: dec("10"), closing: dec("22") }));
    expect(open.question!.example).toEqual({ figure: "closing", row: null });
    expect(amounts(answerOwed(open, "money"))).toEqual(["5", "7"]);
    const zero = decideOwed(input(rows, { opening: dec("12"), closing: dec("0") }));
    expect(zero.question!.example).toEqual({ figure: "opening", row: null });
    const closing = decideOwed(input(rows, { closing: dec("22") }));
    expect(closing.question!.example).toEqual({ figure: "closing", row: null });
    const known = decideOwed(input(rows, { chosen: "money", closing: dec("22") }));
    expect(known.balanceMeans!.value).toBe("money");
    const proven = decideOwed(input(rows, { chosen: "money", opening: dec("10"), closing: dec("22") }));
    expect(amounts(proven)).toEqual(["5", "7"]);
  });

  it("ENG-05@engine FR 7: with nothing but zero balances there is nothing to ask about", () => {
    const owed = decideOwed(input([row("5", "0"), row("-5", "0")]));
    expect(owed.balanceMeans).toBeNull();
    expect(owed.question).toBeNull();
  });
});

describe("money or debt: no account and no type", () => {
  it("ENG-05@engine FR 7, edge case 3: one question, nothing applied before it", () => {
    const open = decideOwed(input(money(), { headers: ["Сума"] }));
    expect(open.question).toMatchObject({ field: "money-or-debt", variants: ["money", "debt"] });
    expect(open.balanceMeans).toMatchObject({ basis: "open", value: null });
    noAmounts(open);
    const done = answerOwed(open, "money");
    expect(done.question).toBeNull();
    expect(directionOpen(done)).toBe(false);
    expect(amounts(done)).toEqual(SIGNED.map((a) => dec(a).toFixed()));
  });

  it("ENG-05@engine FR 7: the named type or a debt line puts debt first", () => {
    expect(decideOwed(input(money(), { named: "debt" })).question!.variants).toEqual(["debt", "money"]);
    expect(decideOwed(input(money(), { lines: ["Minimum payment 25"] })).question!.variants).toEqual([
      "debt",
      "money",
    ]);
  });

  it("ENG-05@engine FR 7: an answer outside the open field is refused", () => {
    const proven = decideOwed(input(money(), { chosen: "money" }));
    expect(() => answerOwed(proven, "debt")).toThrow(OwedError);
    expect(answerOwed(proven, "money")).toBe(proven);
    const nothing = decideOwed(input([row("5")]));
    expect(() => answerOwed(nothing, "money")).toThrow("cannot be taken");
    const answered = answerOwed(decideOwed(input(money())), "money");
    expect(answerOwed(answered, "debt").balanceMeans!.value).toBe("debt");
    expect(() => decideOwed(input(money(), { descriptions: ["x"] }))).toThrow(OwedError);
  });

  it("ENG-05@engine FR 7: the result is frozen", () => {
    const owed = decideOwed(input(money(), { chosen: "money", lines: ["Credit limit"] }));
    for (const part of [owed, owed.signs, owed.question, owed.question!.variants, owed.question!.example])
      expect(Object.isFrozen(part)).toBe(true);
  });
});

describe("money or debt: a money account and a sign of the opposite", () => {
  const opened = (owed: Owed) => {
    expect(owed.balanceMeans).toMatchObject({ value: null, basis: "open" });
    expect(owed.question).toMatchObject({ field: "money-or-debt", variants: ["money", "debt"] });
    noAmounts(owed);
  };

  it.each([
    ["credit-limit", "Credit limit 5000"],
    ["credit-limit", "Кредитний ліміт: 20 000,00"],
    ["credit-limit", "Verfügbarer Kreditrahmen"],
    ["credit-limit", "Límite de crédito"],
    ["credit-limit", "LIMIT KREDYTOWY"],
    ["minimum-payment", "Minimum Payment Due"],
    ["minimum-payment", "Мінімальний платіж"],
    ["minimum-payment", "Paiement minimum"],
    ["minimum-payment", "Обов'язковий платіж"],
    ["debt-line", "Заборгованість на кінець періоду"],
    ["debt-line", "Total amount owed"],
    ["debt-line", "Montant dû"],
    ["debt-line", "Saldo deudor"],
    ["credit-limit", "Credit li\u200bmit"],
    ["debt-line", `${"Terms ".repeat(2000)}debt`],
  ])("ENG-05@engine FR 7: %s in «%s» opens the field", (sign, line) => {
    const owed = decideOwed(input(money(), { chosen: "money", lines: ["Statement", line] }));
    expect(owed.signs).toEqual([sign]);
    opened(owed);
  });

  it.each([
    "Overdraft limit 500",
    "Carta di debito",
    "Direct debit",
    "Debtor name",
    "Creditlimited",
    "Subdebt",
  ])("ENG-05@engine FR 7: «%s» is no such line", (line) => {
    expect(decideOwed(input(money(), { chosen: "money", lines: [line] })).signs).toEqual([]);
  });

  it("ENG-05@engine FR 7, edge case 12: a card file in a current account", () => {
    const purchases = ["54.20", "12.00", "33.10", "7.45", "-200.00", "81.00", "19.99"];
    const owed = decideOwed(
      input(chained(purchases, purchases), { chosen: "money", lines: ["Credit limit 5000"] }),
    );
    opened(owed);
    // The person says debt: the purchases raise it and are expenses.
    expect(answerOwed(owed, "debt").direction.rows[0]!.amount!.toFixed()).toBe("-54.2");
  });

  it("ENG-05@engine FR 7, edge case 14: every amount with a minus raises the balance", () => {
    const owed = decideOwed(input(turned(), { chosen: "money" }));
    expect(owed.signs).toEqual(["expense-rows-come-in"]);
    opened(owed);
  });

  it("ENG-05@engine FR 7: a DR mark or a debit column that raises the balance is such a sign too", () => {
    const bought = ["54.20", "12.00", "33.10", "7.45", "81.00", "19.99", "5.00"];
    const rows = chained(bought, bought);
    const marked = rows.map((r) => ({ ...r, cells: [{ ...r.cells[0]!, word: "DR" }] }));
    const paired = rows.map((r) => ({ ...r, cells: [r.cells[0]!, null] }));
    for (const file of [
      input(marked, { chosen: "money" }),
      input(paired, { chosen: "money", headers: ["Debit", "Credit"] }),
    ]) {
      const owed = decideOwed(file);
      expect(owed.signs).toEqual(["expense-rows-come-in"]);
      opened(owed);
    }
  });

  it("ENG-05@engine FR 7: a chain too short to prove still opens the field", () => {
    const owed = decideOwed(input(turned().slice(0, 3), { chosen: "money" }));
    expect(owed.signs).toEqual(["expense-rows-come-in"]);
  });

  it("ENG-05@engine FR 7: one misprinted balance does not hide what the other links show", () => {
    const rows = turned();
    rows[5] = { ...rows[5]!, balance: rows[5]!.balance!.plus("0.01") };
    expect(decideOwed(input(rows, { chosen: "money" })).signs).toEqual(["expense-rows-come-in"]);
    const newest = decideOwed(
      input([...rows].reverse(), { chosen: "money", dateColumns: [[rows.map((_, i) => day(9 - i))]] }),
    );
    expect(newest.signs).toEqual(["expense-rows-come-in"]);
  });

  it("ENG-05@engine FR 7: a minus that repeats the DR mark is read with the whole table", () => {
    const rows = turned()
      .slice(0, 8)
      .map((r) => {
        const value = r.cells[0]!.value;
        return { ...r, cells: [{ ...r.cells[0]!, word: value.isNegative() ? "DR" : "CR" }] };
      });
    expect(decideOwed(input(rows, { chosen: "money" })).signs).toEqual(["expense-rows-come-in"]);
    // By the ends alone the table turns, and the reader blanks the rows it now contradicts: they still came in.
    const marked = [row("-5"), row("-7")].map((r) => ({ ...r, cells: [{ ...r.cells[0]!, word: "DR" }] }));
    const ends = input(marked, { chosen: "money", opening: dec("10"), closing: dec("22") });
    expect(decideOwed(ends).signs).toEqual(["expense-rows-come-in"]);
  });

  it("ENG-05@engine FR 7: a mark beside a zero is no spending", () => {
    const changes = ["-10", "0", "0", "0", "-20", "30", "-40"];
    const rows = chained(changes, changes, "1000").map((r) => ({
      ...r,
      cells: [
        { ...r.cells[0]!, word: r.cells[0]!.value.isPositive() && !r.cells[0]!.value.isZero() ? "CR" : "DR" },
      ],
    }));
    expect(decideOwed(input(rows, { chosen: "money" })).signs).toEqual([]);
    // Nor does it count among the rows: three of them would outvote the three that came in.
    const spent = ["-5", "-10", "-20", "-30", "-40", "-50", "-0", "-0", "-0"];
    const both = chained(spent, ["5", "10", "20", "30", "-40", "-50", "0", "0", "0"]);
    expect(decideOwed(input(both, { chosen: "money" })).signs).toEqual(["expense-rows-come-in"]);
  });

  it("ENG-05@engine FR 7: the link between two pieces is read too", () => {
    const spent = ["-54.20", "-12.00", "-33.10", "-7.45", "-81.00"];
    const rows = chained(
      spent,
      spent.map((a) => a.slice(1)),
    );
    rows[1] = { ...rows[1]!, balance: rows[1]!.balance!.plus("0.01") };
    expect(decideOwed(input(rows, { chosen: "money" })).signs).toEqual(["expense-rows-come-in"]);
  });

  it("ENG-05@engine FR 7: without dates no order is assumed for the pieces", () => {
    const rows = [...money()].reverse();
    expect(decideOwed(input(rows, { chosen: "money", dateColumns: [] })).signs).toEqual([]);
  });

  it("ENG-05@engine FR 7: opening and closing balances alone speak for a longer file too", () => {
    const rows = [row("-5"), row("-7"), row("-2"), row("-3"), row("-1")];
    const owed = decideOwed(input(rows, { chosen: "money", opening: dec("10"), closing: dec("28") }));
    expect(owed.signs).toEqual(["expense-rows-come-in"]);
  });

  it("ENG-05@engine FR 7: opening and closing balances that turn the minus round", () => {
    const owed = decideOwed(
      input([row("-5"), row("-7")], { chosen: "money", opening: dec("10"), closing: dec("22") }),
    );
    expect(owed.signs).toEqual(["expense-rows-come-in"]);
    opened(owed);
  });

  it("ENG-05@engine FR 7: most rows with a purchase word come in", () => {
    const bought = ["54.20", "12.00", "33.10", "7.45", "81.00", "19.99", "5.00"];
    const rows = chained(bought, bought);
    for (const word of ["POS SHOP", "Card purchase 4", "Покупка ATB", "Kartenzahlung", "Achat CB"]) {
      const owed = decideOwed(input(rows, { chosen: "money", descriptions: bought.map(() => word) }));
      expect(owed.signs).toEqual(["purchase-rows-come-in"]);
      opened(owed);
    }
    const typed = rows.map((r) => ({ ...r, type: "Purchase" }));
    expect(decideOwed(input(typed, { chosen: "money" })).signs).toEqual(["purchase-rows-come-in"]);
  });

  it("ENG-05@engine FR 7: a row no balance link looks at does not outvote the linked ones", () => {
    // Amounts without a sign, both ways: only the first row is named a purchase besides one the chain reads.
    const moved = ["10", "20", "-30", "40", "-50", "60", "70", "-80"];
    const rows = chained(
      moved.map((a) => dec(a).abs().toFixed()),
      moved,
    );
    const names = moved.map((_, i) => (i < 2 ? "Purchase" : null));
    expect(decideOwed(input(rows, { chosen: "money", descriptions: names })).signs).toEqual([
      "purchase-rows-come-in",
    ]);
  });

  // A card printed above zero: purchases raise the balance, the payment of 200 lowers it.
  const CARD_SIZES = ["54.20", "12.00", "33.10", "7.45", "200.00", "81.00", "19.99", "5.00", "6.10"];
  const cardMoves = CARD_SIZES.map((a) => (a === "200.00" ? `-${a}` : a));
  const typedCard = (bought: string, paid: string, last = bought) =>
    chained(CARD_SIZES, cardMoves).map((r, i) => ({
      ...r,
      type: CARD_SIZES[i] === "200.00" ? paid : i === 8 ? last : bought,
    }));
  const ends = { opening: dec("300"), closing: dec("318.84") };

  it("ENG-05@engine FR 7: types proven by the opening and closing balances alone vote too", () => {
    const rows = typedCard("Purchase", "Repayment").map((r) => ({ ...r, balance: null }));
    const owed = decideOwed(input(rows, { chosen: "money", ...ends }));
    expect(owed.signs).toEqual(["purchase-rows-come-in"]);
    opened(owed);
  });

  it("ENG-05@engine FR 7: a type that names an expense votes beside types the dictionary lacks", () => {
    const rows = typedCard("Debit", "Credit", "Interest");
    for (const file of [
      input(rows, { chosen: "money" }),
      input(
        rows.map((r) => ({ ...r, balance: null })),
        { chosen: "money", ...ends },
      ),
    ]) {
      const owed = decideOwed(file);
      expect(owed.signs).toEqual(["expense-rows-come-in"]);
      opened(owed);
    }
  });

  it.each([
    [["Payments", "Purchases"], "purchase-rows-come-in"],
    [["Purchases", "Payments"], "purchase-rows-come-in"],
    [["Payments", "Charges"], "expense-rows-come-in"],
  ])("ENG-05@engine FR 7: a card with the columns %j opens the field", (headers, sign) => {
    const rows = chained(CARD_SIZES, cardMoves).map((r) => {
      const paid = r.cells[0]!.value.equals("200");
      return {
        ...r,
        cells: paid === (headers[0] === "Payments") ? [r.cells[0]!, null] : [null, r.cells[0]!],
      };
    });
    const owed = decideOwed(input(rows, { chosen: "money", headers }));
    expect(owed.signs).toEqual([sign]);
    opened(owed);
  });

  it("ENG-05@engine FR 7: purchases after the last printed balance vote, since the rule signs them", () => {
    const moved = ["10", "-20", "30", "-40", "50", "-60", "70", "11", "12", "13", "14"];
    const rows = chained(moved, moved).map((r, i) => (i > 7 ? { ...r, balance: null } : r));
    const descriptions = moved.map((_, i) => (i > 7 ? "Purchase" : "Transfer"));
    const owed = decideOwed(input(rows, { chosen: "money", descriptions }));
    expect(owed.signs).toEqual(["purchase-rows-come-in"]);
    opened(owed);
  });

  it("ENG-05@engine FR 7: a phrase printed without its accents, or as a column name, counts", () => {
    for (const line of ["LIMITE DE CREDITO 5000", "Zadluzenie", "Мінімальна сума платежу"])
      expect(decideOwed(input(money(), { chosen: "money", lines: [line] })).signs, line).toHaveLength(1);
    expect(decideOwed(input(money(), { chosen: "money", headers: ["Debt"] })).signs).toEqual(["debt-line"]);
  });

  it("ENG-05@engine FR 7: a few refunds named as purchases are no sign", () => {
    const names = SIGNED.map((a) => (a === "-10" || a === "30" || a === "-20" ? "Purchase" : "Transfer"));
    expect(decideOwed(input(money(), { chosen: "money", descriptions: names })).signs).toEqual([]);
    // Exactly half is not most.
    const half = SIGNED.map((a) => (a === "-20" || a === "30" ? "Purchase" : null));
    expect(decideOwed(input(money(), { chosen: "money", descriptions: half })).signs).toEqual([]);
  });
});

describe("money or debt: no balance, so it is not asked", () => {
  it("ENG-05@engine FR 7, edge case 4: a card file without balances asks the direction once", () => {
    const owed = decideOwed(
      input([row("54.20"), row("-200.00")], {
        chosen: "debt",
        descriptions: ["GROCERY MART", "CARD REFERENCE 1184"],
      }),
    );
    expect(owed.question).toBeNull();
    expect(owed.balanceMeans).toBeNull();
    expect(directionOpen(owed)).toBe(true);
    noAmounts(owed);
  });

  it("ENG-05@engine FR 7, edge case 5: all amounts positive: one question, then a review", () => {
    const owed = decideOwed(input([row("5"), row("7")], { chosen: "money" }));
    expect(owed.question).toBeNull();
    expect(owed.balanceMeans).toBeNull();
    expect(directionOpen(owed)).toBe(true);
    noAmounts(owed);
    const done = answerDirection(owed.direction, { field: "table", value: "reversed" });
    expect(done.review).toBe(true);
    expect(done.marks).toEqual(["one-direction"]);
  });

  it("ENG-05@engine FR 7, edge case 8: both signs: «minus is an expense» first, none chosen", () => {
    const owed = decideOwed(input([row("5"), row("-7")], { chosen: "money" }));
    expect(owed.question).toBeNull();
    expect(owed.direction.rule).toMatchObject({ basis: "open", alive: ["as-marked", "reversed"] });
    noAmounts(owed);
  });

  it("ENG-05@engine FR 7, edge case 13: a cash book with debit and credit totals", () => {
    const owed = decideOwed(
      input([row(["100.00", ""]), row(["", "40.00"])], {
        lines: ["Total debit 100,00", "Total credit 40,00"],
      }),
    );
    expect(owed.question).toBeNull();
    expect(owed.signs).toEqual([]);
    expect(directionOpen(owed)).toBe(true);
    noAmounts(owed);
  });
});

describe("money or debt: large files", () => {
  it("ENG-05@engine FR 7: 100 000 rows in linear time", () => {
    const count = 100_000;
    const amounts = Array.from({ length: count }, (_, i) => String((i % 7) + 1));
    const rows = chained(
      amounts,
      amounts.map((a) => `-${a}`),
      "1000000",
    );
    const descriptions = amounts.map((_, i) => `Card payment ${i}`);
    const started = performance.now();
    const owed = decideOwed(input(rows, { chosen: "money", descriptions }));
    expect(owed.balanceMeans!.value).toBe("money");
    expect(performance.now() - started).toBeLessThan(20_000);
  }, 60_000);
});
