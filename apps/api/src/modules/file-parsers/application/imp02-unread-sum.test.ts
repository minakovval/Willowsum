import { describe, expect, it } from "vitest";
import { detectEncoding } from "../domain/encoding.ts";
import { PARSE_ENGINE_VERSION } from "../adapters/isolation/run.ts";
import { parseHistory } from "./parse-history.ts";
import { parseStatement } from "./parse-statement.ts";

/**
 * IMP-02@PoC FR 9 (#2290, #2303): the rupee sign; a sum column that did not read gives its place to no other numbers; a
 * currency's numeric code is read only in a currency column; a header «CAD$» names the dollar. SYNTHETIC rows.
 */
const parse = (lines: readonly string[], currency?: string) =>
  parseStatement(
    new TextEncoder().encode(lines.join("\n") + "\n"),
    {},
    {
      rules: {},
      today: "2026-12-22",
      ...(currency ? { account: { currencies: [currency], multiCurrency: false } } : {}),
    },
  );
type Parsed = ReturnType<typeof parse>;
const roles = (p: Parsed) => p.analysis.columns.map((c) => c.role.chosen.value);
const amounts = (p: Parsed) => p.events.events.map((e) => e.legs[0]?.amount);
const currencies = (p: Parsed) => p.events.events.map((e) => e.legs[0]?.currency);
const flags = (p: Parsed) => p.events.events.map((e) => e.flags);
const fileFlags = (p: Parsed) => p.checks.flags.map((f) => f.code);
const unread = (p: Parsed) => {
  expect(amounts(p)).toEqual(p.events.events.map(() => undefined));
  for (const f of flags(p)) expect(f).toContain("amount-unreadable");
};

/** The PhonePe-like table: `amount(n)` gives the sum's cell, `last` the last column's name and cells. */
const upi = (amount: (n: number) => string, last: string | null = "UTR No", ids?: readonly string[]) => [
  `Date,Transaction Details,Type,Amount,Transaction ID${last === null ? "" : `,${last}`}`,
  ...[
    ["2026-07-10", "Paid to SAMPLE PHARMACY", "DEBIT", 450],
    ["2026-07-11", "Received from SAMPLE FRIEND", "CREDIT", 1200],
    ["2026-07-13", "Paid to SAMPLE AUTO", "DEBIT", 60],
  ].map(
    ([date, shop, type, sum], i) =>
      `${date},${shop},${type},${amount(Number(sum))},T10000000000${i}${last === null ? "" : `,${ids?.[i] ?? `50000000000${i}`}`}`,
  ),
];
const UPI = ["-450", "1200", "-60"];

describe("IMP-02@PoC FR 9: the rupee sign (#2290)", () => {
  it.each(["₹ ", "₹"])("IMP-02@PoC FR 9: «%s450» beside «UTR No» is 450 INR", (sign) => {
    for (const account of [undefined, "INR"]) {
      const p = parse(
        upi((n) => `${sign}${n}`),
        account,
      );
      expect(amounts(p)).toEqual(UPI);
      expect(currencies(p)).toEqual(["INR", "INR", "INR"]);
      expect(fileFlags(p)).not.toContain("checksum-mismatch");
    }
  });

  it("IMP-02@PoC FR 9: «-₹450.00» is -450 INR, and «₹» does not spoil the encoding", () => {
    const lines = ["Date,Description,Amount", "2026-07-10,SAMPLE,-₹450.00"];
    expect(amounts(parse(lines))).toEqual(["-450.00"]);
    expect(currencies(parse(lines))).toEqual(["INR"]);
    expect(detectEncoding(new TextEncoder().encode(lines.join("\n")))).toMatchObject({
      chosen: { encoding: "utf-8" },
    });
  });

  it("IMP-02@PoC FR 9: without «UTR No» or beside «Reference No» the sums are read", () => {
    for (const last of [null, "Reference No"])
      expect(amounts(parse(upi((n) => `₹ ${n}`, last)))).toEqual(UPI);
  });
});

describe("IMP-02@PoC FR 9: a sum column that did not read (#2290)", () => {
  it.each(["฿ ", "Rs ", "Rp "])(
    "IMP-02@PoC FR 9: «%s450» is not replaced by the operation's number",
    (mark) => {
      for (const last of ["UTR No", "Reference No", "Code", null]) {
        for (const account of [undefined, "INR"])
          unread(
            parse(
              upi((n) => `${mark}${n}`, last),
              account,
            ),
          );
      }
    },
  );

  it("IMP-02@PoC FR 9: nor by a short number: a card's last digits, an MCC, a phone or a branch code", () => {
    for (const [name, value] of [
      ["Card", "4321"],
      ["MCC", "5912"],
      ["Phone", "380501112233"],
      ["Branch Code", "117"],
      ["Total", "900.00"],
    ]) {
      const p = parse(upi((n) => `฿ ${n}`, name!, [value!, value!, value!]));
      unread(p);
      expect(roles(p)).not.toContain("balance");
    }
  });

  it("IMP-02@PoC FR 9: an exchange rate or a fee is not the amount either; a named balance stays", () => {
    const p = parse([
      "Date,Description,Amount,Rate,Comm.,Balance",
      "2026-07-10,SAMPLE A,฿ 450,36.50,1.00,1000.00",
      "2026-07-11,SAMPLE B,฿ 20,36.40,1.00,980.00",
    ]);
    unread(p);
    expect(roles(p)[5]).toBe("balance");
  });

  it("IMP-02@PoC FR 9: a minority of unread cells, or empty ones, keep the sum column", () => {
    const p = parse([
      "Date,Description,Amount,Ref",
      "2026-07-10,SAMPLE A,-450,7001",
      "2026-07-11,SAMPLE B,-20,7002",
      "2026-07-12,SAMPLE C,Rs 5,7003",
      "2026-07-13,SAMPLE D,-30,7004",
      "2026-07-14,SAMPLE E,-40,7005",
      "2026-07-15,SAMPLE F,-50,7006",
      "2026-07-16,SAMPLE G,,7007",
    ]);
    expect(amounts(p)).toEqual(["-450", "-20", undefined, "-30", "-40", "-50", undefined]);
  });

  it("IMP-02@PoC FR 9: debit and credit columns beside an unread «Amount» are read", () => {
    const p = parse([
      "Date,Description,Amount,Debit,Credit",
      "2026-07-10,SAMPLE A,฿ 450,450.00,",
      "2026-07-11,SAMPLE B,฿ 20,,20.00",
    ]);
    expect(amounts(p)).toEqual(["-450.00", "20.00"]);
  });

  it("IMP-02@PoC FR 9: a second column named as an amount is still the amount", () => {
    const p = parse([
      "Date,Description,Amount,Amount (INR)",
      "2026-07-10,SAMPLE A,฿ 450,-450.00",
      "2026-07-11,SAMPLE B,฿ 20,-20.00",
    ]);
    expect(amounts(p)).toEqual(["-450.00", "-20.00"]);
  });

  it("IMP-02@PoC FR 9: a column headed by a currency's code is still the amount, in that currency", () => {
    const p = parse([
      "Date,Description,Amount,UAH",
      "2026-07-10,SAMPLE A,US$ 20.00,-800.00",
      "2026-07-11,SAMPLE B,US$ 5.00,-200.00",
    ]);
    expect(amounts(p)).toEqual(["-800.00", "-200.00"]);
    expect(currencies(p)).toEqual(["UAH", "UAH"]);
  });

  it("IMP-02@PoC FR 9: a history file keeps its reading", () => {
    const lines = ["Date,Amount,Count", "2026-07-10,฿ 450,3", "2026-07-11,฿ 20,4"];
    const h = parseHistory(new TextEncoder().encode(lines.join("\n") + "\n"), {});
    expect(JSON.stringify(h)).toContain("amount");
  });

  it("IMP-02@PoC FR 9: under two headers of one file nothing is taken instead of the sums", () => {
    const p = parse([...upi((n) => `฿ ${n}`), ...upi((n) => `฿ ${n}`)]);
    for (const e of p.events.events) expect(e.legs).toEqual([]);
  });
});

describe("IMP-02@PoC FR 9: long numbers are no balance (#2290)", () => {
  it("IMP-02@PoC FR 9: «UTR No» gives no balance chain, so no false mismatch", () => {
    const p = parse(upi(String));
    expect(amounts(p)).toEqual(UPI);
    expect(roles(p)).not.toContain("balance");
    expect(fileFlags(p)).not.toContain("checksum-mismatch");
  });

  it("IMP-02@PoC FR 9: whole numbers of nine digits under an unknown name are no balance", () => {
    const p = parse(upi(String, "UTR"));
    expect(roles(p)).not.toContain("balance");
    expect(fileFlags(p)).not.toContain("checksum-mismatch");
  });

  it("IMP-02@PoC FR 9: a balance without a name that the sums add up to stays", () => {
    const p = parse([
      "Date,Description,Amount,X",
      "2026-07-10,SAMPLE A,-100,900000000",
      "2026-07-11,SAMPLE B,-200,899999800",
      "2026-07-12,SAMPLE C,500,900000300",
    ]);
    expect(roles(p)[3]).toBe("balance");
    expect(fileFlags(p)).not.toContain("checksum-mismatch");
  });

  it("IMP-02@PoC FR 9: Indian grouping reads (#2287), never the operation's number", () => {
    const p = parse(upi((n) => `"₹1,25,${String(n).padStart(3, "0").slice(-3)}.00"`));
    expect(amounts(p)).toEqual(["-125450.00", "125200.00", "-125060.00"]);
  });
});

const BANK =
  '"Account Type","Account Number","Transaction Date","Cheque Number","Description 1","Description 2"';
const bank = (cheques: readonly string[], cad = "CAD$", usd = "USD$", sides = "cccc") => [
  `${BANK},"${cad}","${usd}"`,
  ...[
    ["10/14/2026", "MISC PAYMENT", "NORTHWIND HOSTING", "-89.90"],
    ["10/15/2026", "DEPOSIT", "INVOICE 118", "500.00"],
    ["10/19/2026", "WITHDRAWAL", "ATM 22", "-150.00"],
  ].map(
    ([date, a, b, sum], i) =>
      `Chequing,00000-0000001,${date},${cheques[i] ?? ""},"${a}","${b}",${sides[i] === "c" ? `${sum},` : `,${sum}`}`,
  ),
];
const CAD = ["-89.90", "500.00", "-150.00"];

describe("IMP-02@PoC FR 9: a number is a currency only in a currency column (#2303)", () => {
  it.each([
    ["one 203 among empty cells", ["", "203", ""]],
    ["203 in every cell", ["203", "203", "203"]],
    ["filled cheque numbers", ["102", "103", "104"]],
    ["no cheque numbers", []],
  ])("IMP-02@PoC FR 9: %s — the sums are CAD", (_, cheques) => {
    for (const [cad, usd] of [
      ["CAD$", "USD$"],
      ["CAD", "USD"],
    ]) {
      for (const account of [undefined, "CAD"]) {
        const p = parse(bank(cheques, cad, usd), account);
        expect(amounts(p)).toEqual(CAD);
        expect(currencies(p)).toEqual(["CAD", "CAD", "CAD"]);
        expect(fileFlags(p)).not.toContain("foreign-account");
        expect(fileFlags(p)).not.toContain("checksum-mismatch");
      }
    }
  });

  it.each(["MCC", "Card Number", "Operation Code", "Account", "Reference", "Branch", "Phone", "Чек №"])(
    "IMP-02@PoC FR 9: «%s» full of 203 names no currency",
    (name) => {
      const p = parse(["Date,Amount," + name, "2026-10-14,-89.90,203", "2026-10-15,-1.00,203"]);
      expect(roles(p)).not.toContain("currency");
      expect(roles(p)).not.toContain("balance");
      expect(flags(p)[0]).toContain("currency-missing");
    },
  );

  it("IMP-02@PoC FR 9: an unknown or absent name gives a currency only when full of codes", () => {
    const rows = (header: string, second: string) => [
      header,
      "2026-10-14,-89.90,980",
      `2026-10-15,500.00,${second}`,
    ];
    for (const header of ["Date,Amount,X", "Date,Amount,"]) {
      expect(currencies(parse(rows(header, "980")))).toEqual(["UAH", "UAH"]);
      expect(flags(parse(rows(header, "")))[0]).toContain("currency-missing");
    }
  });

  it.each(["", "ISO", "Код"])(
    "IMP-02@PoC FR 9: a column «%s» of codes with an empty cell keeps the rows out of an account in another currency",
    (name) => {
      const rows = [
        `Date,Amount,${name}`,
        "2026-10-14,-89.90,840",
        "2026-10-15,500.00,",
        "2026-10-16,-1.00,840",
      ];
      expect(currencies(parse(rows))).toEqual(["USD", "USD", "USD"]);
      const p = parse(rows, "UAH");
      expect(currencies(p)).toEqual(["USD", "USD", "USD"]);
      expect(fileFlags(p)).toContain("foreign-account");
      for (const f of flags(p)) expect(f).toContain("currency-not-in-account");
    },
  );

  it("IMP-02@PoC FR 9: codes under «Currency» and «Код валюти», and letter codes, are read as before", () => {
    for (const name of ["Currency", "Код валюти"]) {
      const p = parse([`Date,Amount,${name}`, "2026-10-14,-89.90,980", "2026-10-15,500.00,"]);
      expect(currencies(p)[0]).toBe("UAH");
    }
    expect(currencies(parse(["Date,Amount,Note", "2026-10-14,-89.90,UAH", "2026-10-15,5.00,"]))[0]).toBe(
      "UAH",
    );
  });

  it("IMP-02@PoC FR 9: rows that fill only «USD$» are asked about, never booked in CAD", () => {
    for (const account of [undefined, "CAD"]) {
      const p = parse(bank(["102", "103", "104"], "CAD$", "USD$", "ccu"), account);
      expect(amounts(p)).toEqual(["-89.90", "500.00", undefined]);
      expect(flags(p)[2]).toContain("amount-unreadable");
      expect(fileFlags(p)).not.toContain("checksum-mismatch");
    }
  });

  it("IMP-02@PoC FR 9: a filled «USD$» alone is the amount, in USD", () => {
    const p = parse(bank(["102", "103", "104"], "CAD$", "USD$", "uuu"));
    expect(amounts(p)).toEqual(CAD);
    expect(currencies(p)).toEqual(["USD", "USD", "USD"]);
  });

  it("IMP-02@PoC FR 9: the parser's version tells the files read this way", () => {
    expect(Number(PARSE_ENGINE_VERSION)).toBeGreaterThanOrEqual(11);
  });
});
