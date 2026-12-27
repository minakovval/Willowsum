// The direction of the operations of one table (ENG-03 FR 3, FR 5, FR 6). Synthetic rows only.
import { Decimal } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";

import { parseNumber, valueOf } from "../numbers/parse.ts";
import { chainDoubts, rowOrder, type ChainEvidence } from "./chain.ts";
import {
  answerDirection,
  decideDirection,
  DirectionError,
  MAX_TYPE_VALUES,
  MAX_TYPES_BY_ENDS,
  type Direction,
  type DirectionCell,
  type DirectionInput,
  type DirectionRow,
} from "./decide.ts";
import { allowsDirectionMark, sideOfHeader, sideOfWord } from "./words.ts";

const dec = (text: string) => new Decimal(text);

/** A cell as the engine reads it: «250,00 DR» gives the value, the sign and the word. */
function cell(text: string): DirectionCell | null {
  if (text === "") return null;
  const parsed = parseNumber(text, allowsDirectionMark)!;
  const value = valueOf(parsed, "comma")!;
  return { value, sign: parsed.sign, word: parsed.after || parsed.before || null };
}

const row = (amount: string | string[], balance: string | null = null, type: string | null = null) =>
  ({
    cells: (Array.isArray(amount) ? amount : [amount]).map(cell),
    type,
    balance: balance === null ? null : dec(balance),
  }) satisfies DirectionRow;

const day = (i: number) => `2026-03-${String(i + 1).padStart(2, "0")}`;

function input(rows: readonly DirectionRow[], more: Partial<DirectionInput> = {}): DirectionInput {
  return {
    rows,
    headers: rows[0]!.cells.length === 2 ? ["Debit", "Credit"] : ["Amount"],
    balanceMeans: "money",
    opening: null,
    closing: null,
    headerContradicts: false,
    dateColumns: [[rows.map((_, i) => day(i))]],
    others: [],
    ...more,
  };
}

/** Rows whose balances follow the signed changes given, from 1000. */
function chained(amounts: readonly (string | string[])[], changes: readonly string[]) {
  let balance = dec("1000");
  return amounts.map((amount, i) => {
    balance = balance.plus(changes[i]!);
    return row(amount, balance.toFixed());
  });
}

const amountsOf = (d: Direction) => d.rows.map((r) => r.amount?.toFixed() ?? null);
const marksOf = (d: Direction) => d.rows.map((r) => r.marks);
const CHANGES = ["-10", "-20", "30", "-40", "50", "-60", "-70", "-80"];
const PLAIN = ["10", "20", "30", "40", "50", "60", "70", "80"];
const SIGNED = CHANGES;

describe("direction words", () => {
  it("ENG-03@engine FR 5: the input needs columns as long as the rows", () => {
    const rows = [row("1,00"), row("2,00")];
    for (const more of [{ others: [[dec("1")]] }, { dateColumns: [[[day(0)]]] }]) {
      expect(() => decideDirection(input(rows, more))).toThrow(DirectionError);
    }
  });

  it("ENG-03@engine FR 3: a mark is a whole word of an exact list", () => {
    for (const [text, side] of [
      ["DR", "out"],
      ["cr", "in"],
      ["Soll", "out"],
      ["Haben", "in"],
      ["S", "out"],
      ["H", "in"],
      ["Débit", "out"],
      ["Crédit", "in"],
      ["Debet", "out"],
      ["Kredit", "in"],
      ["Neutral", "neutral"],
    ] as const)
      expect(sideOfWord(text)).toBe(side);
    for (const text of ["EUR.", "DR.", "D R", "CRX", "\u02d7", "\u207b", "\u2796", "EUR DR"]) {
      expect(sideOfWord(text)).toBeNull();
    }
  });

  it("ENG-03@engine FR 3: no other text is read away from a number", () => {
    for (const text of ["EUR.50", "\u02d750", "\u207b50", "\u279650", "50 \u2796", "DR.50", "50 income"]) {
      expect(parseNumber(text, allowsDirectionMark)).toBeNull();
    }
  });

  it("ENG-03@engine FR 5: a header suggests one side or none", () => {
    expect(sideOfHeader("Paid out (£)")).toBe("out");
    expect(sideOfHeader("Надходження")).toBe("in");
    expect(sideOfHeader("Débit")).toBe("out");
    expect(sideOfHeader("Amount in EUR")).toBeNull();
    expect(sideOfHeader("Debit / Credit")).toBeNull();
    expect(sideOfHeader("Neutral")).toBeNull();
  });
});

describe("the order of rows", () => {
  const up = ["2026-01-01", null, "2026-01-02"];
  const down = [...up].reverse();

  it("ENG-03@engine FR 5: only dates that all run one way prove it", () => {
    expect(rowOrder([[up]])).toBe("oldest-first");
    expect(rowOrder([[down]])).toBe("newest-first");
    expect(rowOrder([])).toBeNull();
    expect(rowOrder([[["2026-01-01", "2026-01-01"]]])).toBeNull();
    expect(rowOrder([[["2026-01-01", "2026-01-03", "2026-01-02"]]])).toBeNull();
    expect(rowOrder([[up], [down]])).toBeNull();
    expect(rowOrder([[up, down]])).toBeNull();
    expect(rowOrder([[up, up]])).toBe("oldest-first");
    expect(rowOrder([[["2026-01-02", "2026-01-01", "2026-01-03"]], [up]])).toBe("oldest-first");
  });
});

describe("thresholds of the chain", () => {
  const evidence = (more: Partial<ChainEvidence> = {}): ChainEvidence => ({
    links: 6,
    linkedAmounts: ["1", "-2", "3"].map(dec),
    balances: ["10", "11", "13", "16"].map(dec),
    amounts: ["1", "2", "3"].map(dec),
    others: [],
    headerContradicts: false,
    ...more,
  });

  it.each([
    ["too-few-links", { links: 5 }],
    ["too-few-amounts", { linkedAmounts: ["1", "-1", "2", "0"].map(dec) }],
    ["balance-is-counter", { balances: [dec("1"), null, dec("2"), dec("3")] }],
    ["amount-is-running-total", { amounts: ["1", "3", "6"].map(dec), others: [["9", "2", "3"].map(dec)] }],
    ["amount-is-running-total", { amounts: ["6", "3", "1"].map(dec), others: [["9", "-3", "-2"].map(dec)] }],
    ["header-contradicts", { headerContradicts: true }],
  ])("ENG-03@engine FR 5: «%s» leaves the chain only an order", (doubt, more) => {
    expect(chainDoubts(evidence(more))).toEqual([doubt]);
  });

  it("ENG-03@engine FR 5: none of them", () => {
    expect(chainDoubts(evidence())).toEqual([]);
    expect(chainDoubts(evidence({ balances: ["1", "2"].map(dec) }))).toEqual([]);
    // Not monotonic, or not the sum of the other column.
    expect(chainDoubts(evidence({ others: [["9", "2", "4"].map(dec)] }))).toEqual([]);
    const amounts = ["1", "3", "2"].map(dec);
    expect(chainDoubts(evidence({ amounts, others: [["9", "2", "-1"].map(dec)] }))).toEqual([]);
  });
});

describe("a table with a balance", () => {
  it("ENG-03@engine AC3: four notations of −250,00 are one direction, by the balance", () => {
    const notations = ["(250,00)", "250,00-", "−250,00", "250,00 DR"];
    const rest = ["(10,00)", "20,00-", "−30,00", "40,00 DR"];
    const rows = chained(
      [...notations, ...rest],
      ["-250", "-250", "-250", "-250", "-10", "-20", "-30", "-40"],
    );
    const found = decideDirection(input(rows));
    expect(amountsOf(found).slice(0, 4)).toEqual(["-250", "-250", "-250", "-250"]);
    expect(found.rule).toMatchObject({ field: "direction", basis: "proof", because: "balance-chain" });
    expect(found.unlinked).toEqual([0]);
  });

  it("ENG-03@engine AC6: «Надходження» and «Витрати» follow the balance with no question", () => {
    const amounts = CHANGES.map((c, i) => (c.startsWith("-") ? ["", PLAIN[i]!] : [PLAIN[i]!, ""]));
    const found = decideDirection(input(chained(amounts, CHANGES), { headers: ["Надходження", "Витрати"] }));
    expect(found.kind).toBe("columns");
    expect(found.rule).toMatchObject({ value: "as-marked", basis: "proof", because: "balance-chain" });
    expect(amountsOf(found)).toEqual(CHANGES);
    expect(marksOf(found).flat()).toEqual([]);
    expect(found.review).toBe(false);
  });

  it("ENG-03@engine FR 5: the balance overrules the column names and a debt inverts them", () => {
    const amounts = CHANGES.map((c, i) => (c.startsWith("-") ? [PLAIN[i]!, ""] : ["", PLAIN[i]!]));
    const rows = chained(
      amounts,
      CHANGES.map((c) => dec(c).negated().toFixed()),
    );
    const money = decideDirection(input(rows));
    expect(money.rule).toMatchObject({ value: "reversed", basis: "proof" });
    const debt = decideDirection(input(rows, { balanceMeans: "debt" }));
    expect(debt.rule).toMatchObject({ value: "as-marked", basis: "proof" });
    expect(amountsOf(debt)).toEqual(SIGNED);
  });

  it("ENG-03@engine FR 5, edge case 4: a meaning not known keeps the field open, ordered by the chain", () => {
    const amounts = CHANGES.map((c, i) => (c.startsWith("-") ? ["", PLAIN[i]!] : [PLAIN[i]!, ""]));
    const rows = chained(amounts, CHANGES);
    const found = decideDirection(input(rows, { headers: ["Дебет", "Кредит"], balanceMeans: null }));
    expect(found.rule).toMatchObject({ value: null, basis: "open", alive: ["reversed", "as-marked"] });
    expect(found.rows.every((r) => r.amount === null && r.marks.includes("direction-open"))).toBe(true);
  });

  it.each([
    ["fewer than 6 links", chained(SIGNED.slice(0, 6).map(comma), CHANGES.slice(0, 6)), {}],
    ["fewer than 3 amounts", chained(Array(8).fill("-5,00"), Array(8).fill("-5")), {}],
    ["contradicting words", chained(SIGNED.map(comma), CHANGES), { headerContradicts: true }],
    ["an unproven order", chained(SIGNED.map(comma), CHANGES), { dateColumns: [] }],
  ])("ENG-03@engine FR 5: %s proves nothing", (_, rows, more) => {
    expect(decideDirection(input(rows, more)).rule?.basis ?? "open").toBe("open");
    expect(decideDirection(input(rows, more)).rows.every((r) => r.rule.basis === "open")).toBe(true);
  });

  it("ENG-03@engine FR 5: the newest-first file and a balance before the operation read the same", () => {
    const rows = chained(SIGNED.map(comma), CHANGES);
    const newest = [...rows].reverse();
    const dates = [[newest.map((_, i) => day(20 - i))]];
    const found = decideDirection(input(newest, { dateColumns: dates }));
    expect(found.rule).toMatchObject({ value: "as-marked", basis: "proof" });
    expect(found.unlinked).toEqual([7]);
    const before = rows.map((r, i) => ({ ...r, balance: r.balance!.minus(CHANGES[i]!) }));
    expect(decideDirection(input(before)).rule).toMatchObject({ value: "as-marked", basis: "proof" });
  });

  it("ENG-03@engine FR 5: a chain that breaks overrides nothing and stops the ends", () => {
    const rows = chained(SIGNED.map(comma), CHANGES);
    rows[3] = { ...rows[3]!, balance: dec("1") };
    const found = decideDirection(input(rows, { opening: dec("0"), closing: dec("-200") }));
    expect(found.rule?.basis).toBe("open");
    expect(found.unlinked).toHaveLength(8);
  });

  it("ENG-03@engine FR 5: a row no rule can sign does not check its own link", () => {
    const amounts = SIGNED.map(comma);
    amounts[2] = "30,00 Neutral";
    const found = decideDirection(input(chained(amounts, CHANGES)));
    expect(found.rows[2]).toMatchObject({ amount: null, marks: ["check-side"] });
    expect(found.unlinked).toEqual([0, 2]);
    // Six links that test something are needed; the neutral row's link is none of them.
    const short = decideDirection(input(chained(amounts.slice(0, 7), CHANGES.slice(0, 7))));
    expect(short.rule?.basis).toBe("open");
    // Its amount must still be the balance's change.
    const wrong = chained(
      amounts,
      CHANGES.map((c, i) => (i === 2 ? "31" : c)),
    );
    expect(decideDirection(input(wrong)).rule?.basis).toBe("open");
  });

  it("ENG-03@engine FR 5: with one sign for all, a row the balance has not checked stays open", () => {
    // The oldest row is an expense, the linked ones are income: nothing printed tells them apart.
    const rows = chained(
      SIGNED.map((_, i) => comma(PLAIN[i]!)),
      ["-10", ...PLAIN.slice(1)],
    );
    const found = decideDirection(input(rows));
    expect(amountsOf(found)).toEqual([null, ...PLAIN.slice(1)]);
    expect(found.rows[0]!.marks).toEqual(["direction-open"]);
    expect(amountsOf(answerDirection(found, { field: "row", row: 0, value: "out" }))[0]).toBe("-10");
    // Opening and closing balances cover that row too.
    const truthful = chained(
      SIGNED.map((_, i) => comma(PLAIN[i]!)),
      PLAIN,
    );
    const ends = decideDirection(input(truthful, { opening: dec("1000"), closing: dec("1360") }));
    expect(amountsOf(ends)).toEqual(PLAIN);
  });

  it("ENG-03@engine FR 5: an unsigned column the balances move both ways is read row by row", () => {
    // ENG-06 edge case 6: newest first, the balance after each operation.
    const rows = [
      ["30,00", "880"],
      ["15,00", "910"],
      ["25,00", "925"],
      ["100,00", "950"],
      ["10,00", "850"],
      ["40,00", "860"],
      ["60,00", "900"],
      ["500,00", "960"],
    ].map(([amount, balance]) => row(amount!, balance!));
    const found = decideDirection(input(rows, { dateColumns: [[rows.map((_, i) => day(20 - i))]] }));
    expect(found.kind).toBe("balance");
    expect(amountsOf(found)).toEqual(["-30", "-15", "-25", "100", "-10", "-40", "-60", null]);
    expect(found.rows[0]!.rule).toMatchObject({ basis: "proof", because: "balance-chain" });
    expect(found.rows[7]!.marks).toEqual(["direction-open"]);
    expect(found.unlinked).toEqual([7]);
    const done = answerDirection(found, { field: "row", row: 7, value: "out" });
    expect(amountsOf(done)[7]).toBe("-500");
    expect(done.rows[7]!.rule.basis).toBe("person");
    expect(() => answerDirection(found, { field: "row", row: 0, value: "in" })).toThrow(DirectionError);
    expect(() => answerDirection(found, { field: "table", value: "reversed" })).toThrow(DirectionError);
    const weak = decideDirection(
      input(rows.slice(0, 5), { dateColumns: [[rows.slice(0, 5).map((_, i) => day(9 - i))]] }),
    );
    expect(weak.rows.every((r) => r.amount === null)).toBe(true);
    expect(weak.rows[3]!.rule.alive).toEqual(["in", "out"]);
  });
});

function comma(value: string): string {
  return `${value},00`;
}

describe("a table longer than the rows tried first", () => {
  const LONG = 120;
  const changes = Array.from({ length: LONG }, (_, i) => `${i % 3 === 0 ? "" : "-"}${((i * 37) % 97) + 1}`);
  const dates = changes.map((_, i) => new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10));
  const opposite = (text: string) => dec(text).negated().toFixed();

  /** The amounts as printed, with the balance after or before each operation and a fee taken beside each. */
  function table(printed = changes, place: "after" | "before" = "after", fee: string | null = null) {
    let balance = dec("10000");
    return printed.map((amount, i): DirectionRow => {
      const before = balance;
      balance = balance.plus(changes[i]!).minus(fee ?? "0");
      const made = row(amount, (place === "after" ? balance : before).toFixed());
      return fee === null ? made : { ...made, fee: dec(fee) };
    });
  }

  const decide = (rows: readonly DirectionRow[], days = dates) =>
    decideDirection(input(rows, { dateColumns: [[days]] }));
  const proven = (
    found: Direction,
    value: "as-marked" | "reversed",
    amounts: readonly string[] = changes,
  ) => {
    expect(found.rule).toMatchObject({ value, basis: "proof", because: "balance-chain" });
    expect(amountsOf(found)).toEqual(amounts);
  };

  it("ENG-03@engine FR 5: the signs are proven as printed, or all reversed", () => {
    proven(decide(table()), "as-marked");
    proven(decide(table(changes.map(opposite))), "reversed");
  });

  it("ENG-03@engine FR 5: newest first, a balance before the operation and fees prove the same", () => {
    proven(decide([...table()].reverse(), [...dates].reverse()), "as-marked", [...changes].reverse());
    proven(decide(table(changes, "before")), "as-marked");
    proven(decide(table(changes, "after", "1")), "as-marked");
    proven(decide(table(changes.map(opposite), "before", "1")), "reversed");
  });

  it("ENG-03@engine FR 5: a short part before a long one is chained by itself", () => {
    const balances = new Map([
      ["EUR", dec("500")],
      ["USD", dec("90000")],
    ]);
    const rows = changes.map((change, i): DirectionRow => {
      const part = i % 12 === 0 ? "EUR" : "USD";
      balances.set(part, balances.get(part)!.plus(change));
      return { ...row(change, balances.get(part)!.toFixed()), part };
    });
    proven(decide(rows), "as-marked");
  });

  it("ENG-03@engine FR 5: a row without a side among the first ones leaves the rest to prove", () => {
    const rows = table().map((made, i) => (i === 2 ? { ...made, type: "Neutral" } : made));
    const asked = changes.map((change, i) => (i === 2 ? null : change));
    const found = decide(rows);
    expect(found.rule).toMatchObject({ value: "as-marked", basis: "proof", because: "balance-chain" });
    expect(amountsOf(found)).toEqual(asked);
  });

  it("ENG-03@engine FR 5: first rows that print no balance leave the rest to prove", () => {
    const rows = table().map((made, i) => (i < 64 ? { ...made, balance: null } : made));
    proven(decide(rows), "as-marked");
  });

  it.each([
    ["only after the rows tried first", 80],
    ["only among the rows tried first", 3],
  ])("ENG-03@engine FR 5: a chain that breaks %s proves nothing", (_, at) => {
    const rows = table().map((made, i) => (i < at ? made : { ...made, balance: made.balance!.plus(1) }));
    const found = decide(rows);
    expect(found.rule).toMatchObject({ value: null, basis: "open" });
    expect(amountsOf(found)).toEqual(changes.map(() => null));
  });
});

describe("opening and closing balances", () => {
  const rows = [row("-10,00"), row("30,00"), row("-5,00")];

  it("ENG-03@engine FR 3, FR 5: prove the direction when one reading adds up", () => {
    const found = decideDirection(input(rows, { opening: dec("100"), closing: dec("115") }));
    expect(found.rule).toMatchObject({
      value: "as-marked",
      basis: "proof",
      because: "opening-closing-balance",
    });
    const debt = decideDirection(
      input(rows, { opening: dec("100"), closing: dec("115"), balanceMeans: "debt" }),
    );
    expect(debt.rule).toMatchObject({ value: "reversed", basis: "proof" });
    expect(amountsOf(debt)).toEqual(["10", "-30", "5"]);
  });

  it.each([
    ["no meaning", { balanceMeans: null }],
    ["contradicting words", { headerContradicts: true }],
    ["neither reading", { closing: dec("999") }],
    ["a closing too long to be exact", { closing: dec("1e30") }],
  ])("ENG-03@engine FR 5: with %s they prove nothing", (_, more) => {
    const found = decideDirection(input(rows, { opening: dec("100"), closing: dec("115"), ...more }));
    expect(found.rule?.basis).toBe("open");
  });

  it("ENG-03@engine FR 5: both readings or a row without a side or an amount prove nothing", () => {
    const even = [row("-10,00"), row("10,00")];
    const ends = { opening: dec("100"), closing: dec("100") };
    expect(decideDirection(input(even, ends)).rule?.basis).toBe("open");
    const unsided = [...rows, row("7,00 Neutral")];
    expect(decideDirection(input(unsided, { opening: dec("100"), closing: dec("115") })).rule?.basis).toBe(
      "open",
    );
    const missing = [...rows, row("")];
    expect(decideDirection(input(missing, { opening: dec("100"), closing: dec("115") })).rule?.basis).toBe(
      "open",
    );
  });
});

describe("without a balance", () => {
  it("ENG-03@engine AC7: «Soll» and «Haben» only order the variants", () => {
    const found = decideDirection(input([row("120,00 Soll"), row("80,00 Haben")]));
    expect(found.kind).toBe("mark");
    expect(found.rule).toMatchObject({ value: null, basis: "open", alive: ["as-marked", "reversed"] });
    expect(amountsOf(found)).toEqual([null, null]);
    expect(found.rows.map((r) => r.side)).toEqual(["out", "in"]);
    expect(found.rows[0]!.magnitude!.toFixed()).toBe("120");
    expect(found.marks).toEqual([]);
  });

  it("ENG-03@engine AC8: one answer for «Débit» and «Crédit»", () => {
    const rows = [row(["12,00", ""]), row(["", "30,00"]), row(["5,00", "0,00"])];
    for (const headers of [
      ["Débit", "Crédit"],
      ["Crédit", "Débit"],
    ]) {
      const found = decideDirection(input(rows, { headers }));
      expect(found.rule?.basis).toBe("open");
      const done = answerDirection(found, { field: "table", value: "as-marked" });
      const first = headers[0] === "Débit" ? -1 : 1;
      expect(amountsOf(done)).toEqual([12 * first, -30 * first, 5 * first].map(String));
      expect(done.rule).toMatchObject({ basis: "person", because: "person-answer" });
      expect(done.review).toBe(false);
    }
  });

  it("ENG-03@engine FR 5: columns with unknown names suggest the first as money out", () => {
    const found = decideDirection(input([row(["1,00", ""])], { headers: ["A", "B"] }));
    expect(found.rows[0]!.side).toBe("out");
    const second = decideDirection(input([row(["1,00", ""])], { headers: ["A", "Debit"] }));
    expect(second.rows[0]!.side).toBe("in");
  });

  it("ENG-03@engine FR 5: two filled columns, none, or a stray minus or word are never guessed", () => {
    const found = decideDirection(
      input([
        row(["1,00", "2,00"]),
        row(["", ""]),
        row(["", "-3,00"]),
        row(["4,00", ""]),
        row(["-5,00", ""]),
        row(["6,00 CR", ""]),
        row(["0,00", ""]),
      ]),
    );
    const done = answerDirection(found, { field: "table", value: "as-marked" });
    expect(amountsOf(done)).toEqual([null, null, null, "-4", null, null, "0"]);
    expect(marksOf(done)).toEqual([
      ["two-values"],
      ["direction-not-stated"],
      ["negative-in-column", "check-side"],
      [],
      ["negative-in-column", "check-side"],
      ["check-side"],
      [],
    ]);
    expect(done.review).toBe(true);
    expect(() => answerDirection(done, { field: "row", row: 0, value: "in" })).toThrow(DirectionError);
    expect(() => answerDirection(done, { field: "row", row: 3, value: "in" })).toThrow(DirectionError);
    expect(amountsOf(answerDirection(done, { field: "row", row: 2, value: "in" }))[2]).toBe("3");
  });

  it("ENG-03@engine FR 5: a debit column printed all with minuses repeats itself, marked", () => {
    const found = decideDirection(input([row(["-3,00", ""]), row(["-4,00", ""]), row(["", "5,00"])]));
    const done = answerDirection(found, { field: "table", value: "as-marked" });
    expect(amountsOf(done)).toEqual(["-3", "-4", "5"]);
    expect(marksOf(done)).toEqual([["negative-in-column"], ["negative-in-column"], []]);
  });

  it("ENG-03@engine FR 6, edge case 1: a minus against «CR» asks «витрата чи дохід»", () => {
    const found = decideDirection(input([row("-50,00 CR"), row("20,00 CR"), row("+7,00 DR")]));
    expect(marksOf(found)).toEqual([["check-side"], ["direction-open"], ["check-side"]]);
    const done = answerDirection(found, { field: "table", value: "as-marked" });
    expect(amountsOf(done)).toEqual([null, "20", null]);
    expect(done.review).toBe(true);
  });

  it("ENG-03@engine FR 6, edge case 1: a minus only on some «DR» rows may reverse them", () => {
    const found = decideDirection(input([row("-5,00 DR"), row("6,00 DR"), row("7,00 CR")]));
    expect(marksOf(found)[0]).toEqual(["check-side"]);
    expect(found.rows[1]!.side).toBe("out");
    const all = decideDirection(input([row("-5,00 DR"), row("-6,00 DR"), row("7,00 CR")]));
    expect(all.rows.map((r) => r.side)).toEqual(["out", "out", "in"]);
  });

  it("ENG-03@engine FR 6, edge case 1: a minus that agrees with «DR» does not survive a reversed answer", () => {
    const found = decideDirection(input([row("-5,00 DR"), row("7,00 CR")]));
    const done = answerDirection(found, { field: "table", value: "reversed" });
    expect(amountsOf(done)).toEqual([null, "-7"]);
    expect(done.rows[0]!.marks).toEqual(["check-side"]);
    expect(amountsOf(answerDirection(done, { field: "row", row: 0, value: "out" }))[0]).toBe("-5");
  });

  it("ENG-03@engine FR 3, edge case 6: a mark on some values gives the rest the other direction", () => {
    const found = decideDirection(input([row("54,20"), row("200,00 CR"), row("60,00")]));
    expect(found.rows.map((r) => r.side)).toEqual(["out", "in", "out"]);
    expect(found.rule?.basis).toBe("open");
    const done = answerDirection(found, { field: "table", value: "as-marked" });
    expect(amountsOf(done)).toEqual(["-54.2", "200", "-60"]);
    const debit = decideDirection(input([row("54,20"), row("200,00 DR")]));
    expect(debit.rows.map((r) => r.side)).toEqual(["in", "out"]);
  });

  it("ENG-03@engine FR 6, edge case 7: a neutral row asks «витрата чи дохід»", () => {
    for (const rows of [
      [row("5,00 Neutral"), row("200,00 CR")],
      [row("5,00", null, "Neutral"), row("-20,00")],
    ]) {
      const found = decideDirection(input(rows));
      expect(found.rows[0]!.marks).toEqual(["check-side"]);
      expect(found.review).toBe(true);
    }
  });

  it("ENG-03@engine FR 3, edge case 11: both marks and a value without one: «напрям не вказано»", () => {
    const found = decideDirection(input([row("10,00 CR"), row("20,00 DR"), row("30,00")]));
    expect(found.rows[2]).toMatchObject({ amount: null, side: null, marks: ["direction-not-stated"] });
    expect(found.review).toBe(true);
    const done = answerDirection(found, { field: "table", value: "as-marked" });
    expect(amountsOf(done)).toEqual(["10", "-20", null]);
    // A minus is a mark too: with «CR» beside it, a plain value has no side.
    const minus = decideDirection(input([row("10,00 CR"), row("-20,00"), row("30,00")]));
    expect(minus.rows[2]!.marks).toEqual(["direction-not-stated"]);
  });

  it("ENG-03@engine FR 3: a word of no dictionary, or two words, give no side", () => {
    const odd: DirectionRow = {
      cells: [{ value: dec("1"), sign: null, word: "XX" }],
      type: null,
      balance: null,
    };
    const two = { ...row("2,00 CR"), type: "Soll" };
    const found = decideDirection(input([odd, two, row("3,00", null, "Haben")]));
    expect(marksOf(found).slice(0, 2)).toEqual([["unknown-word"], ["unknown-word"]]);
  });

  it("ENG-03@engine FR 5, edge case 12: one sign for all: the answer marks the file", () => {
    const found = decideDirection(input([row("2500,00"), row("1200,00"), row("12,50")]));
    expect(found.kind).toBe("sign");
    expect(found.rule).toMatchObject({ basis: "open", alive: ["as-marked", "reversed"] });
    expect(found.marks).toEqual([]);
    const done = answerDirection(found, { field: "table", value: "reversed" });
    expect(amountsOf(done)).toEqual(["-2500", "-1200", "-12.5"]);
    expect(done.marks).toEqual(["one-direction"]);
    expect(done.review).toBe(true);
    for (const rows of [
      [row("1,00"), row("-2,00")],
      [row("1,00", "5"), row("2,00")],
      [row("1,00 CR"), row("2,00 CR")],
    ]) {
      const other = answerDirection(decideDirection(input(rows)), { field: "table", value: "as-marked" });
      expect(other.marks).toEqual([]);
    }
  });

  it("ENG-03@engine FR 5: a minus alone proves nothing", () => {
    const found = decideDirection(input([row("-10,00"), row("20,00")]));
    expect(found.rule).toMatchObject({ value: null, basis: "open" });
    expect(amountsOf(found)).toEqual([null, null]);
  });
});

describe("a column of types", () => {
  const types = ["Sale", "Return", "Payment"];
  const rows = [
    row("10,00", null, "Sale"),
    row("2,00", null, "Return"),
    row("7,00", null, "Payment"),
    row("3,00", null, "Sale"),
  ];

  it("ENG-03@engine FR 5, edge case 13: three values are three fields, each with its row", () => {
    const found = decideDirection(input(rows));
    expect(found.kind).toBe("type");
    expect(found.rule).toBeNull();
    expect(found.types.map((t) => [t.value, t.example, t.rule.basis])).toEqual(
      types.map((t, i) => [t, i, "open"]),
    );
    const done = answerDirection(found, { field: "type", type: "Sale", value: "in" });
    expect(amountsOf(done)).toEqual(["10", null, null, "3"]);
    expect(done.types[0]!.rule.basis).toBe("person");
    const again = answerDirection(done, { field: "type", type: "Sale", value: "out" });
    expect(amountsOf(again)).toEqual(["-10", null, null, "-3"]);
    expect(() => answerDirection(found, { field: "type", type: "Fee", value: "in" })).toThrow(DirectionError);
    expect(() => answerDirection(found, { field: "row", row: 0, value: "in" })).toThrow(DirectionError);
  });

  it("ENG-03@engine FR 5: a row without a type has no direction", () => {
    const found = decideDirection(input([...rows, row("1,00")]));
    expect(found.rows[4]).toMatchObject({ amount: null, marks: ["direction-not-stated"] });
    const done = answerDirection(found, { field: "row", row: 4, value: "out" });
    expect(amountsOf(done)[4]).toBe("-1");
  });

  it("ENG-03@engine FR 5: the chain proves each type it links, and the answer cannot contradict it", () => {
    const names = ["Fee", "Sale", "Fee", "Return", "Sale", "Fee", "Sale", "Return"];
    const changes = ["-1", "20", "-3", "-4", "50", "-6", "70", "-8"];
    const made = chained(
      changes.map((c) => comma(c.replace("-", ""))),
      changes,
    ).map((r, i) => ({
      ...r,
      type: names[i]!,
    }));
    const found = decideDirection(input(made));
    expect(found.types.map((t) => [t.value, t.rule.value, t.rule.basis])).toEqual([
      ["Fee", "out", "proof"],
      ["Sale", "in", "proof"],
      ["Return", "out", "proof"],
    ]);
    // No link checks the first row, so its type does not prove it.
    expect(amountsOf(found)).toEqual([null, ...changes.slice(1)]);
    expect(() => answerDirection(found, { field: "type", type: "Fee", value: "in" })).toThrow(DirectionError);
    expect(answerDirection(found, { field: "type", type: "Fee", value: "out" })).toEqual(found);
    const debt = decideDirection(input(made, { balanceMeans: "debt" }));
    expect(debt.types[0]!.rule.value).toBe("in");
    const unknown = decideDirection(input(made, { balanceMeans: null }));
    expect(unknown.types.every((t) => t.rule.basis === "open")).toBe(true);

    // Two signs for one type, a wrong difference or a link of two rows that names an unseen type: nothing is proven.
    const flipped = chained(
      changes.map((c) => comma(c.replace("-", ""))),
      changes.with(2, "3"),
    );
    const broken = decideDirection(input(flipped.map((r, i) => ({ ...r, type: names[i]! }))));
    expect(broken.types.every((t) => t.rule.basis === "open")).toBe(true);
    const off = made.with(3, { ...made[3]!, balance: dec("5") });
    expect(decideDirection(input(off)).types.every((t) => t.rule.basis === "open")).toBe(true);
    const sparse = made.with(6, { ...made[6]!, balance: null as never, type: "Gift" });
    expect(decideDirection(input(sparse)).types.every((t) => t.rule.basis === "open")).toBe(true);
  });

  it("ENG-03@engine FR 5: opening and closing prove the types every fitting choice agrees on", () => {
    const ends = { opening: dec("100"), closing: dec("104") };
    // 13 − 2 − 7 = 4 is the only choice.
    const found = decideDirection(input(rows, ends));
    expect(found.types.map((t) => [t.rule.value, t.rule.because])).toEqual(
      ["in", "out", "out"].map((v) => [v, "opening-closing-balance"]),
    );
    // Two equal types may swap: only the third is proven.
    const equal = [row("5,00", null, "A"), row("5,00", null, "B"), row("2,00", null, "C")];
    const two = decideDirection(input(equal, { opening: dec("0"), closing: dec("2") }));
    expect(two.types.map((t) => t.rule.value)).toEqual([null, null, "in"]);
    const none = decideDirection(input(rows, { ...ends, closing: dec("999") }));
    expect(none.types.every((t) => t.rule.basis === "open")).toBe(true);
    const gap = decideDirection(input([...rows, row("1,00")], ends));
    expect(gap.types.every((t) => t.rule.basis === "open")).toBe(true);
  });

  it("ENG-03@engine FR 5: the ends prove no type that may hold both sides", () => {
    // +100 − 50 − 100 adds up to −50 too, though −100 − 50 + 100 is the only reading by whole types.
    const made = [
      row("100,00", null, "Transfer"),
      row("50,00", null, "Transfer"),
      row("100,00", null, "Fee"),
    ];
    const found = decideDirection(input(made, { opening: dec("0"), closing: dec("-50") }));
    expect(found.types.map((t) => t.rule.basis)).toEqual(["open", "open"]);
    expect(found.types.map((t) => t.rule.value)).toEqual([null, null]);
    expect(amountsOf(found)).toEqual([null, null, null]);
  });

  it("ENG-03@engine FR 5: above twelve rows the ends prove types only when all rows run one way", () => {
    const made = Array.from({ length: MAX_TYPES_BY_ENDS + 1 }, () => row("1,00", null, "A"));
    const basis = (closing: string) =>
      decideDirection(input(made, { opening: dec("0"), closing: dec(closing) })).types[0]!.rule.basis;
    expect(basis("-13")).toBe("proof");
    expect(basis("13")).toBe("proof");
    expect(basis("11")).toBe("open");
  });

  it("ENG-03@engine FR 5: a row no link has checked gets no direction from its type", () => {
    const changes = ["-10", "20", "-30", "40", "50", "-60", "70", "80"];
    const made = chained(PLAIN.map(comma), changes).map((r, i) => ({
      ...r,
      type: i === 2 || i === 5 ? "Fee" : "Transfer",
    }));
    const found = decideDirection(input(made));
    expect(found.rows[0]).toMatchObject({ amount: null, marks: ["direction-open"] });
    expect(found.rows[0]!.rule.basis).toBe("open");
    expect(amountsOf(found).slice(1)).toEqual(changes.slice(1));
    expect(amountsOf(answerDirection(found, { field: "row", row: 0, value: "out" }))[0]).toBe("-10");
  });

  it("ENG-03@engine FR 5: a sum of several rows does not check the side of each", () => {
    // Rows 1 and 2 share a link that moves by 0: +3 −3 and −3 +3 add up alike, and both types are proven elsewhere.
    const names = ["Fee", "Sale", "Fee", "Sale", "Fee", "Sale", "Fee", "Sale", "Fee"];
    const changes = ["-1", "3", "-3", "20", "-4", "50", "-6", "70", "-8"];
    const made = chained(
      changes.map((c) => comma(c.replace("-", ""))),
      changes,
    ).map((r, i) => ({ ...r, type: names[i]! }));
    made[1] = { ...made[1]!, balance: null as never };
    const found = decideDirection(input(made));
    expect(found.types.map((t) => t.rule.basis)).toEqual(["proof", "proof"]);
    expect(amountsOf(found).slice(1, 4)).toEqual([null, null, "20"]);
    expect(found.unlinked).toEqual([0, 1, 2]);
  });

  it.each([
    [
      "a column of too many values",
      Array.from({ length: MAX_TYPE_VALUES + 1 }, (_, i) => `Shop ${i}`),
      "1,00",
    ],
    ["a type column beside minuses", ["Sale", "Return"], "-1,00"],
  ])("ENG-03@engine FR 5, edge case 12: one sign is marked beside %s", (_, types, amount) => {
    const found = decideDirection(input(types.map((type) => row(amount, null, type))));
    const done = answerDirection(found, { field: "table", value: "as-marked" });
    expect(done.marks).toEqual(["one-direction"]);
    expect(done.review).toBe(true);
  });

  it("ENG-03@engine FR 5: the bounds of the types", () => {
    const many = (n: number) => Array.from({ length: n }, (_, i) => row("1,00", null, `T${i}`));
    expect(decideDirection(input(many(MAX_TYPE_VALUES))).kind).toBe("type");
    expect(decideDirection(input(many(MAX_TYPE_VALUES + 1))).kind).toBe("sign");
    const sum = (n: number) =>
      decideDirection(input(many(n), { opening: dec("0"), closing: dec(String(n)) })).types[0]!.rule.basis;
    expect(sum(MAX_TYPES_BY_ENDS)).toBe("proof");
    expect(sum(MAX_TYPES_BY_ENDS + 1)).toBe("open");
  });

  it("ENG-03@engine FR 5: signed amounts or words leave the type column aside", () => {
    expect(decideDirection(input([row("-1,00", null, "Sale"), row("2,00", null, "Fee")])).kind).toBe("sign");
    expect(decideDirection(input([row("1,00", null, "Soll"), row("2,00", null, "Haben")])).kind).toBe("mark");
    expect(decideDirection(input([row("1,00 CR", null, "Sale"), row("2,00", null, "Fee")])).kind).toBe(
      "mark",
    );
  });
});

describe("doubts that stop a proof", () => {
  it("ENG-06@engine FR 4: links of zero amounts do not count towards the six", () => {
    const changes = ["-10", "20", "-30", "0", "0", "0", "-5"];
    const found = decideDirection(input(chained(changes.map(comma), changes)));
    expect(found.rule?.basis).toBe("open");
  });

  it("ENG-03@engine FR 3, FR 5: a proven table of marks asks nothing about its first row", () => {
    const marked = CHANGES.map((c) => `${comma(c.replace("-", ""))} ${c.startsWith("-") ? "DR" : "CR"}`);
    const found = decideDirection(input(chained(marked, CHANGES)));
    expect(found.rule?.basis).toBe("proof");
    expect(amountsOf(found)).toEqual(CHANGES);
  });

  const signed = SIGNED.map(comma);
  const good = () => chained(signed, CHANGES);
  const basis = (rows: readonly DirectionRow[], more: Partial<DirectionInput> = {}) =>
    decideDirection(input(rows, more)).rule?.basis;

  it("ENG-03@engine FR 5: a row whose amount is not known, at any place of the chain", () => {
    expect(basis(good())).toBe("proof");
    for (const at of [0, 4]) {
      const changes = CHANGES.with(at, "0");
      expect(basis(chained(signed.with(at, ""), changes))).toBe("open");
    }
  });

  it("ENG-03@engine FR 5: a figure too long to be added exactly", () => {
    const long = dec("0.0000000000000000001");
    const rows = good().map((r, i) =>
      i === 4 ? { ...r, cells: [{ value: long, sign: null, word: null }] } : r,
    );
    expect(basis(rows)).toBe("open");
    const ends = { opening: dec("100").plus(long), closing: dec("115").plus(long) };
    expect(basis([row("-10,00"), row("30,00"), row("-5,00")], ends)).toBe("open");
  });

  it("ENG-03@engine FR 5: an amount that is a running total of another column", () => {
    const changes = ["1", "2", "3", "4", "5", "6", "7", "8"].map((_, i) => String(-(i + 1) * 10));
    const rows = chained(changes.map(comma), changes);
    expect(basis(rows)).toBe("proof");
    for (const step of ["-10", "10"]) {
      const others = [changes.map(() => dec(step))];
      expect(basis(rows, { others })).toBe("open");
    }
  });

  it("ENG-03@engine FR 5: a proven chain against closing balances that do not fit", () => {
    expect(basis(good(), { opening: dec("0"), closing: dec("999") })).toBe("open");
    const names = ["A", "B", "A", "B", "A", "B", "A", "B"];
    const changes = ["-1", "20", "-3", "40", "-5", "60", "-7", "80"];
    const made = chained(
      changes.map((c) => comma(c.replace("-", ""))),
      changes,
    ).map((r, i) => ({
      ...r,
      type: names[i]!,
    }));
    // 200 in B and 16 in A: the closing balance may say what the chain says, the opposite for A, or nothing.
    const proofs = (closing: string) =>
      decideDirection(input(made, { opening: dec("0"), closing: dec(closing) })).types.map(
        (t) => t.rule.value,
      );
    expect(proofs("184")).toEqual(["out", "in"]);
    expect(proofs("216")).toEqual([null, "in"]);
    expect(proofs("999")).toEqual([null, null]);
  });

  it("ENG-03@engine FR 5: an unsigned column in an unproven order", () => {
    const rows = chained(PLAIN.map(comma), ["10", "-20", "30", "-40", "50", "-60", "70", "-80"]);
    const found = decideDirection(input(rows, { dateColumns: [] }));
    expect(found.kind).toBe("balance");
    expect(found.rows.every((r) => r.amount === null)).toBe(true);
  });

  it("ENG-03@engine FR 6: a neutral row stays asked among balances and among types", () => {
    const changes = ["10", "-20", "30", "-40", "50", "-60", "70", "-80"];
    const rows = chained(PLAIN.map(comma).with(3, "40,00 Neutral"), changes);
    const found = decideDirection(input(rows));
    expect(found.kind).toBe("balance");
    expect(found.rows[3]).toMatchObject({ amount: null, marks: ["check-side"] });
    const typed = decideDirection(input([row("5,00 Neutral", null, "Sale"), row("2,00", null, "Fee")]));
    const done = answerDirection(typed, { field: "type", type: "Sale", value: "in" });
    expect(done.rows[0]).toMatchObject({ amount: null, marks: ["check-side"] });
  });

  it("ENG-03@engine FR 3, edge case 6: a neutral or unknown row's minus does not count as a mark", () => {
    const found = decideDirection(input([row("-5,00 Neutral"), row("3,00 CR"), row("4,00")]));
    expect(found.rows[2]!.side).toBe("out");
  });

  it("ENG-03@engine FR 6, edge case 1: a minus on every «CR» row still contradicts it", () => {
    const found = decideDirection(input([row("-5,00 CR"), row("-6,00 CR")]));
    expect(marksOf(found)).toEqual([["check-side"], ["check-side"]]);
  });

  it("ENG-03@engine FR 5: minuses in the column of money in are never a repetition", () => {
    const found = decideDirection(input([row(["", "-3,00"]), row(["", "-4,00"])]));
    expect(marksOf(found)).toEqual(Array(2).fill(["negative-in-column", "check-side"]));
  });

  it("ENG-03@engine FR 5: marks of one sign stay a table of marks whatever the balances do", () => {
    const rows = chained(
      PLAIN.map((v) => `${v},00 DR`),
      ["10", "-20", "30", "-40", "50", "-60", "70", "-80"],
    );
    expect(decideDirection(input(rows)).kind).toBe("mark");
  });

  it("ENG-03@engine FR 5, edge case 12: a row's answer does not mark the file", () => {
    const found = decideDirection(input([row("1,00"), row("2,00 Neutral")]));
    expect(answerDirection(found, { field: "row", row: 1, value: "out" }).marks).toEqual([]);
  });

  it("ENG-03@engine FR 5: an answer is one of the field's own variants", () => {
    const found = decideDirection(input([row("1,00"), row("-2,00")]));
    expect(() => answerDirection(found, { field: "table", value: "in" as "reversed" })).toThrow(
      DirectionError,
    );
  });
});

describe("a column of too many values to be types", () => {
  it("ENG-03@engine FR 5: a column of types is a column of direction, so no file mark", () => {
    const found = decideDirection(input([row("1,00", null, "Sale"), row("2,00", null, "Fee")]));
    expect(found.oneSign).toBe(false);
  });

  it("ENG-03@engine FR 5: a row the chain has not checked is not signed by its neighbours", () => {
    const made = Array.from({ length: MAX_TYPE_VALUES + 2 }, (_, i) => ({
      amount: comma(String(i + 1)),
      change: String(-(i + 1)),
    }));
    const rows = chained(
      made.map((m) => m.amount),
      made.map((m) => m.change),
    ).map((r, i) => ({ ...r, type: `Shop ${i}` }));
    const found = decideDirection(input(rows));
    expect(found.rule?.basis).toBe("proof");
    expect(found.rows[0]!.amount).toBeNull();
    expect(found.rows[1]!.amount?.toFixed()).toBe("-2");
    expect(found.oneSign).toBe(false);
  });
});

describe("the contract", () => {
  it("ENG-03@engine FR 5: rows that do not match the headers are refused by record", () => {
    for (const bad of [
      { ...input([row("1,00")]), headers: [] },
      { ...input([row("1,00")]), headers: ["a", "b"] },
      { ...input([row(["1,00", "", ""])]), headers: ["a", "b", "c"] },
    ]) {
      expect(() => decideDirection(bad)).toThrow(DirectionError);
    }
  });

  it("ENG-03@engine FR 5: rules and rows are frozen", () => {
    const found = decideDirection(input([row("1,00 CR")]));
    expect(Object.isFrozen(found)).toBe(true);
    expect(Object.isFrozen(found.rows)).toBe(true);
    expect(Object.isFrozen(found.rows[0])).toBe(true);
    expect(Object.isFrozen(found.rows[0]!.marks)).toBe(true);
    expect(Object.isFrozen(found.rule)).toBe(true);
  });

  it("ENG-03@engine FR 5: 100 000 rows stay linear", { timeout: 60_000 }, () => {
    const rows: DirectionRow[] = [];
    let balance = dec("0");
    for (let i = 0; i < 100_000; i++) {
      const value = dec(String((i % 7) + 1)).times(i % 3 === 0 ? -1 : 1);
      balance = balance.plus(value);
      rows.push({
        cells: [{ value, sign: value.isNegative() ? "minus" : null, word: null }],
        type: null,
        balance,
      });
    }
    const dates = [[rows.map((_, i) => (i < 50_000 ? "2026-01-01" : "2026-01-02"))]];
    const started = Date.now();
    const found = decideDirection(input(rows, { dateColumns: dates }));
    expect(found.rule?.basis).toBe("proof");
    expect(Date.now() - started).toBeLessThan(20_000);
  });
});

describe("a person's answer about one row (ENG-03)", () => {
  const unsigned = () => decideDirection(input([row("100,00"), row("20,00"), row("5,00")]));
  const table = (value: "as-marked" | "reversed") => ({ field: "table", value }) as const;
  const at = (index: number, value: "in" | "out") => ({ field: "row", row: index, value }) as const;

  it("ENG-03@engine edge case 12: one row turns after the table's answer, only that row", () => {
    const all = answerDirection(unsigned(), table("reversed"));
    const value = all.rows[0]!.amount!.isNegative() ? "reversed" : "as-marked";
    const out = answerDirection(unsigned(), table(value));
    expect(amountsOf(out)).toEqual(["-100", "-20", "-5"]);
    expect(out.marks).toEqual(["one-direction"]);
    const turned = answerDirection(out, at(0, "in"));
    expect(amountsOf(turned)).toEqual(["100", "-20", "-5"]);
    expect(turned.rows[0]!.rule.basis).toBe("person");
    expect(turned.marks).toEqual([]);
    const back = answerDirection(turned, at(0, "out"));
    expect(amountsOf(back)).toEqual(["-100", "-20", "-5"]);
    expect(back.marks).toEqual(["one-direction"]);
  });

  it("ENG-03@engine FR 5: the review stays required after one row of the answered table is turned", () => {
    const all = answerDirection(unsigned(), table("reversed"));
    expect(all.review).toBe(true);
    const value = all.rows[0]!.amount!.isNegative() ? "in" : "out";
    expect(answerDirection(all, at(0, value)).review).toBe(true);
  });

  it("ENG-03@engine FR 5: a later answer about the table leaves the row answered on its own", () => {
    for (const [first, then] of [
      ["as-marked", "reversed"],
      ["reversed", "as-marked"],
    ] as const) {
      const turned = answerDirection(answerDirection(unsigned(), table(first)), at(0, "in"));
      const again = answerDirection(turned, table(then));
      expect(amountsOf(again)[0]).toBe("100");
      expect(new Set(again.rows.slice(1).map((r) => r.amount!.isNegative())).size).toBe(1);
      expect(amountsOf(again)[1]).not.toBe(amountsOf(turned)[1]);
    }
  });

  it("ENG-03@engine FR 5: a row under a still open table has no field of its own", () => {
    expect(() => answerDirection(unsigned(), at(0, "in"))).toThrow(
      expect.objectContaining({ code: "DIRECTION_NO_FIELD" }),
    );
  });

  it("ENG-03@engine FR 5: a row the chain proved is not turned", () => {
    const rows = chained(
      SIGNED.map((change) => change.replace(".", ",")),
      CHANGES,
    );
    const found = decideDirection(input(rows));
    expect(found.rule?.basis).toBe("proof");
    expect(() => answerDirection(found, at(0, "in"))).toThrow(
      expect.objectContaining({ code: "DIRECTION_PROVEN" }),
    );
  });

  it("ENG-03@engine edge case 13: one row of an answered type turns, the others of the type stay", () => {
    const found = decideDirection(
      input([row("10,00", null, "Sale"), row("20,00", null, "Sale"), row("5,00", null, "Fee")]),
    );
    const sale = answerDirection(found, { field: "type", type: "Sale", value: "in" });
    const turned = answerDirection(sale, at(1, "out"));
    expect(amountsOf(turned)).toEqual(["10", "-20", null]);
    const again = answerDirection(turned, { field: "type", type: "Sale", value: "out" });
    expect(amountsOf(again)).toEqual(["-10", "-20", null]);
  });
});
