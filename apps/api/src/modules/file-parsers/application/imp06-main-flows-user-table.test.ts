import { describe, expect, it } from "vitest";
import { parseHistory } from "./parse-history.ts";
import { parseStatement } from "./parse-statement.ts";
import { USER_TABLE_DMY_ROWS, USER_TABLE_DMY_VALID, userTableDmyBytes } from "./user-table-dmy.fixture.ts";

/**
 * IMP-06@main-flows FR 1 (the roles by headers AND by content), IMP-15@main-flows FR 1/2 (the accounts of a column),
 * BUD-21@PoC FR 27/29 (the date in three columns, the empty marks), IMP-08@main-flows FR 3 (the share of the rows
 * read) over a SYNTHETIC table of a person's own: 21 columns, the date in day/month/year columns and, in one more
 * column, a date, only a time or «N/A»; the operation's amount and currency, the converted sum, the source account.
 * No value of a real file.
 */
const parse = () => parseStatement(userTableDmyBytes(), {}, { rules: {} });
const role = (p: ReturnType<typeof parse>, header: string) =>
  p.analysis.columns.find((c) => c.header === header)?.role.chosen.value;

describe("IMP-06@main-flows FR 1: the roles of a table with the date in three columns", () => {
  it("IMP-06@main-flows FR 1: every row with a card amount, or an operation in its account's currency, is read with its date and its leg — rows with a time only or «N/A» in the date column take the date from the day, month and year", () => {
    const { events } = parse().events;
    expect(events).toHaveLength(USER_TABLE_DMY_ROWS);
    const read = events.filter((e) => e.date !== null && e.legs.length > 0);
    expect(read).toHaveLength(USER_TABLE_DMY_VALID);
    // The row 1 has the full date in its column, the row 27 a time only, the row 34 «N/A»: the date is the same kind of date.
    expect(events[0]!.date).toBe("2026-01-03");
    expect(events.find((e) => e.reference === "TX-0029")!.date).toBe("2026-01-20");
    expect(events.find((e) => e.reference === "TX-0034")!.date).toBe("2026-01-11");
    expect(events.every((e) => e.date !== null || e.legs.length === 0)).toBe(true);
  });

  it("IMP-06@main-flows FR 1: the day, the month and the year are never a fee, an amount or a balance — their role is «не використовувати» with the evidence «частина дати»", () => {
    const p = parse();
    for (const h of ["Day", "Month", "Year"]) {
      expect(role(p, h)).toBe("ignore");
      expect(p.analysis.columns.find((c) => c.header === h)!.role.evidence.map((e) => e.code)).toContain(
        "date-part",
      );
    }
    expect(p.events.events.filter((e) => e.fee !== null)).toHaveLength(0);
    expect(p.events.events.some((e) => e.flags.includes("date-unreadable"))).toBe(false);
  });

  it("IMP-06@main-flows FR 1: the card's amount is the amount and the operation's the original one; no account takes its currency from the operations; the sum converted to one currency is not an amount", () => {
    const p = parse();
    expect(role(p, "Сума в валюті картки")).toBe("amount");
    expect(role(p, "Operation amount")).toBe("original-amount");
    expect(role(p, "Валюта операції")).toBe("original-currency");
    expect(role(p, "SUM in EUR")).toBe("ignore");
    expect(p.events.currencies).toEqual(["UAH"]);
    // «Ira Testbank Black» has one equal row in USD, the cards without a card amount have none: unknown, asked.
    expect(p.checks.accounts!.accounts.map((a) => [a.name, a.currency])).toEqual([
      ["Ira Testbank", "UAH"],
      ["Ira Testbank Black", null],
      ["Ira Testbank EUR", null],
      ["Cash", null],
    ]);
    const by = (ref: string) => p.events.events.find((e) => e.reference === ref)!;
    expect(by("TX-0001").legs).toEqual([{ amount: "-480.00", currency: "UAH" }]);
    expect(by("TX-0007").legs).toEqual([{ amount: "-20.00", currency: null }]);
    expect(by("TX-0007").original).toEqual({ amount: "-20.00", currency: "USD" });
    expect(by("TX-0008").legs).toEqual([]);
    expect(by("TX-0008").original).toEqual({ amount: "-340.00", currency: "AED" });
  });

  it("IMP-06@main-flows FR 1: the transaction number is the reference, the merchant's text is the description — kinds and categories in columns of few repeated words are no part of it", () => {
    const p = parse();
    expect(role(p, "Transaction ID")).toBe("reference");
    expect(role(p, "Деталі операції")).toBe("description");
    const first = p.events.events[0]!;
    expect(first.reference).toBe("TX-0001");
    expect(first.description).toBe("Demo Market");
    expect(p.events.events.some((e) => (e.description ?? "").includes("Ira Testbank"))).toBe(false);
  });

  it("BUD-21@PoC FR 29: «—» and «N/A» are empty values — a row whose amounts are «—» is flagged unreadable, not read as a number or a fee", () => {
    const { events } = parse().events;
    const flagged = events.filter((e) => e.flags.includes("amount-unreadable"));
    // The two rows with no amount at all, and the 17 without a card amount on an account of unknown currency.
    expect(flagged).toHaveLength(USER_TABLE_DMY_ROWS - USER_TABLE_DMY_VALID);
    expect(flagged.map((e) => e.reference)).toEqual(expect.arrayContaining(["TX-0039", "TX-0040"]));
    expect(flagged.every((e) => e.legs.length === 0 && e.fee === null)).toBe(true);
  });
});

describe("IMP-15@main-flows FR 1, FR 2: the column «Source» names the account of a row", () => {
  it("IMP-15@main-flows FR 1: the column with a few repeated names is the account role, and its four names are the file's accounts with their rows", () => {
    const p = parse();
    expect(role(p, "Source")).toBe("account");
    const accounts = p.checks.accounts!;
    expect(accounts.source).toBe("column");
    expect(accounts.accounts.map((a) => a.name).sort()).toEqual([
      "Cash",
      "Ira Testbank",
      "Ira Testbank Black",
      "Ira Testbank EUR",
    ]);
    expect(accounts.accounts.reduce((n, a) => n + a.rowCount, 0)).toBe(USER_TABLE_DMY_ROWS);
  });

  it("IMP-15@main-flows FR 2: every event carries the account of its row, and the column of the card's currency («Валюта картки») is never taken for the account", () => {
    const p = parse();
    expect(role(p, "Валюта картки")).not.toBe("account");
    const keys = new Set(p.events.events.map((e) => e.account));
    expect(keys.size).toBe(4);
    expect(keys.has(undefined)).toBe(false);
  });
});

describe("IMP-08@main-flows FR 3: the card's share of the rows read", () => {
  it("IMP-08@main-flows FR 3: the share counts the rows without a card amount on an account of unknown currency as unread", () => {
    const { rows } = parse().checks.card!;
    expect(rows).toEqual({ parsed: USER_TABLE_DMY_VALID, inTable: USER_TABLE_DMY_ROWS });
  });

  it("IMP-08@main-flows FR 3: a table whose date and amount cannot be read in most rows shows a low share (the web step then asks for «Правила розбору»)", () => {
    const text = new TextDecoder().decode(userTableDmyBytes());
    // The date column of every row and its three parts are no dates; the amount column is words.
    const broken = text
      .split("\r\n")
      .map((l, i) => (i === 0 || l === "" ? l : l.replace(/^(TX-\d+),\d+,\d+,\d+,[^,]*,/, "$1,a,b,c,x,")))
      .join("\r\n");
    const { rows } = parseStatement(new TextEncoder().encode(broken), {}, { rules: {} }).checks.card!;
    expect(rows.inTable).toBeGreaterThan(0);
    expect(rows.parsed / rows.inTable).toBeLessThan(0.9);
  });
});

describe("BUD-21@PoC FR 27: the same table in the history review", () => {
  it("BUD-21@PoC FR 27: the date of the history review is the day, the month and the year, each row read", () => {
    const h = parseHistory(userTableDmyBytes(), {}, {});
    expect(h.dateSource!.chosen).toEqual([2, 3, 4]);
  });

  it("IMP-06@main-flows FR 1 (owner decision 2026-12-21): the history review reads the operation's own amount — «SUM in EUR» is no amount, no variant and no currency of the file", () => {
    const h = parseHistory(userTableDmyBytes(), {}, {});
    expect(h.amountColumn!.chosen).toBe(16);
    expect(h.amountColumn!.variants.map((v) => v.header)).not.toContain("SUM in EUR");
    expect(h.columns.find((c) => c.header === "SUM in EUR")!.role.chosen.value).not.toBe("amount");
  });
});
