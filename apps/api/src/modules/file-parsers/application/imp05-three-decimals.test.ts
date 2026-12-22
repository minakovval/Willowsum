import { describe, expect, it } from "vitest";
import { deflateRawSync } from "node:zlib";
import type { StatementOptions } from "../domain/index.ts";
import { parseStatement } from "./parse-statement.ts";
const crc = (data: Buffer): number => {
  let c = ~0;
  for (const b of data) {
    c ^= b;
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return ~c >>> 0;
};

function zip(parts: readonly { name: string; xml: string; deflate?: boolean }[]): Buffer {
  const locals: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const p of parts) {
    const raw = Buffer.from(p.xml, "utf8");
    const data = p.deflate ? deflateRawSync(raw) : raw;
    const name = Buffer.from(p.name, "utf8");
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50, 0);
    head.writeUInt16LE(20, 4);
    head.writeUInt16LE(p.deflate ? 8 : 0, 8);
    head.writeUInt32LE(crc(raw), 14);
    head.writeUInt32LE(data.length, 18);
    head.writeUInt32LE(raw.length, 22);
    head.writeUInt16LE(name.length, 26);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(20, 4);
    entry.writeUInt16LE(20, 6);
    entry.writeUInt16LE(p.deflate ? 8 : 0, 10);
    entry.writeUInt32LE(crc(raw), 16);
    entry.writeUInt32LE(data.length, 20);
    entry.writeUInt32LE(raw.length, 24);
    entry.writeUInt16LE(name.length, 28);
    entry.writeUInt32LE(offset, 42);
    locals.push(head, name, data);
    central.push(entry, name);
    offset += head.length + name.length + data.length;
  }
  const dir = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(parts.length, 8);
  end.writeUInt16LE(parts.length, 10);
  end.writeUInt32LE(dir.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, dir, end]);
}

/**
 * IMP-05@poc FR 7, IMP-02@import FR 13 (#2278): in a three-decimal currency «-1,234» is one and a quarter or a
 * thousand. When only the balance column proves the dot as the decimal mark, the balances settle the amounts; where
 * they cannot, the amount is asked about. Synthetic statements only.
 */
const enc = (s: string) => new TextEncoder().encode(s);
const parse = (lines: readonly string[], statement: StatementOptions = {}) =>
  parseStatement(enc(lines.join("\n")), {}, statement);
type Parsed = ReturnType<typeof parseStatement>;
const amounts = (p: Parsed) => p.events.events.map((e) => e.legs[0]?.amount);
const questions = (p: Parsed) => p.checks.clarifications.filter((c) => c.kind === "amount");
const status = (p: Parsed, kind: string) => p.checks.controls.find((c) => c.kind === kind)!.status;
const both = (dot: string, comma: string) => [
  { decimal: ",", value: comma },
  { decimal: ".", value: dot },
];

const TND: StatementOptions = { account: { currencies: ["TND"], multiCurrency: false, kind: "current" } };
const HEADER = "Date;Description;Amount;Balance";
const ROWS = [
  "2026-11-13;Synthetic 0;-1,234;5598.766",
  "2026-11-14;Synthetic 1;-203,343;5395.423",
  "2026-11-15;Synthetic 2;633,942;6029.365",
  "2026-11-16;Synthetic 3;-98,495;5930.870",
  "2026-11-17;Synthetic 4;-1,500;5929.370",
];
const READ = ["-1.234", "-203.343", "633.942", "-98.495", "-1.500"];
const TODAY = ["-1234", "-203343", "633942", "-98495", "-1500"];

const xlsx = (rows: readonly (readonly (string | number)[])[]): Buffer => {
  const ns = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"';
  const sheet = rows
    .map(
      (r, i) =>
        `<row r="${i + 1}">${r
          .map((v, k) => {
            const ref = `${"ABCDEF"[k]}${i + 1}`;
            return typeof v === "number"
              ? `<c r="${ref}"><v>${v}</v></c>`
              : `<c r="${ref}" t="inlineStr"><is><t>${v}</t></is></c>`;
          })
          .join("")}</row>`,
    )
    .join("");
  return zip([
    {
      name: "xl/workbook.xml",
      xml: `<workbook ${ns} xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="S" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    },
    {
      name: "xl/_rels/workbook.xml.rels",
      xml: `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>`,
    },
    { name: "xl/worksheets/sheet1.xml", xml: `<worksheet ${ns}><sheetData>${sheet}</sheetData></worksheet>` },
  ]);
};

describe("IMP-05@poc FR 7, IMP-02@import FR 13: three decimals proved by the balances alone (#2278)", () => {
  for (const code of ["TND", "KWD"]) {
    it(`IMP-05@poc FR 7: ${code} with a «Currency;${code}» line (not read as the rows' currency) — the amounts the balances agree with are read, with no question`, () => {
      const p = parse([`Currency;${code}`, HEADER, ...ROWS]);
      expect(amounts(p)).toEqual(READ);
      expect(status(p, "balance-chain")).toBe("verified");
      expect(questions(p)).toEqual([]);
    });
  }

  it("IMP-05@poc FR 7: the currency of a row's own column and of the bound account", () => {
    const column = parse(["Date;Description;Amount;Balance;Currency", ...ROWS.map((r) => `${r};TND`)]);
    expect(amounts(column)).toEqual(READ);
    const account = parse([HEADER, ...ROWS], {
      account: { currencies: ["KWD"], multiCurrency: false, kind: "current" },
    });
    expect(amounts(account)).toEqual(READ);
    expect(questions(account)).toEqual([]);
  });

  it("IMP-02@import FR 13: an Excel sheet with amounts as text and balances as numbers", () => {
    const sheet = xlsx([
      ["Date", "Description", "Amount", "Balance", "Currency"],
      ...ROWS.map((r) => {
        const [date, text, amount, balance] = r.split(";") as [string, string, string, string];
        return [date, text, amount, Number(balance), "TND"];
      }),
    ]);
    const p = parseStatement(sheet);
    expect(amounts(p)).toEqual(READ);
    expect(status(p, "balance-chain")).toBe("verified");
    expect(questions(p)).toEqual([]);
  });

  it("IMP-05@poc FR 7: a debit/credit pair with its totals and a fee of the same form", () => {
    const p = parse(
      [
        "Opening balance;5000.000",
        "Date;Description;Debit;Credit;Fee;Balance",
        "2026-11-13;Synthetic 0;1,250;;0,500;4998.250",
        "2026-11-14;Synthetic 1;;12,125;;5010.375",
        "Total;;1,750;12,125;;",
        "Closing balance;5010.375",
      ],
      TND,
    );
    expect(amounts(p)).toEqual(["-1.250", "12.125"]);
    expect(p.events.events[0]!.fee).toEqual({ amount: "0.500", currency: "TND" });
    expect(status(p, "balance-equation")).toBe("verified");
    expect(status(p, "debit-total")).toBe("verified");
    expect(status(p, "credit-total")).toBe("verified");
    expect(questions(p)).toEqual([]);
  });

  it("IMP-05@poc FR 7: a file that also prints «12,5» and «1.234,500» is read whole", () => {
    const p = parse([
      "Currency;TND",
      HEADER,
      "2026-11-13;Synthetic 0;-1,234;5598.766",
      "2026-11-14;Synthetic 1;12,5;5611.266",
      "2026-11-15;Synthetic 2;1.234,500;6845.766",
    ]);
    expect(amounts(p)).toEqual(["-1.234", "12.5", "1234.500"]);
    expect(status(p, "balance-chain")).toBe("verified");
  });

  it("IMP-05@poc FR 7: balances that agree with the thousands keep them, with no question", () => {
    const lines = [
      HEADER,
      "2026-11-13;Synthetic 0;-1,234;5598.000",
      "2026-11-14;Synthetic 1;-2,000;3598.000",
      "2026-11-15;Synthetic 2;1,500;5098.000",
    ];
    for (const currency of ["TND", "EUR"]) {
      const p = parse([`Currency;${currency}`, ...lines]);
      expect(amounts(p)).toEqual(["-1234", "-2000", "1500"]);
      expect(questions(p)).toEqual([]);
    }
  });

  it("IMP-02@import FR 13: a two-decimal currency is read as before — no amount of it has three decimals", () => {
    const eur = parse([HEADER, ...ROWS], {
      account: { currencies: ["EUR"], multiCurrency: false, kind: "current" },
    });
    expect(amounts(eur)).toEqual(TODAY);
    expect(questions(eur)).toEqual([]);
    expect(eur.analysis.numbers!.flags).toEqual([]);
  });

  it("IMP-05@poc FR 7: balances that agree with neither reading — each amount is asked about, with both readings", () => {
    const p = parse([
      "Currency;TND",
      HEADER,
      "2026-11-13;Synthetic 0;-1,234;5000.000",
      "2026-11-14;Synthetic 1;-2,500;1000.000",
    ]);
    expect(questions(p).map((q) => (q.kind === "amount" ? [q.row, q.readings] : null))).toEqual([
      [3, both("-1234", "-1.234")],
      [4, both("-2500", "-2.500")],
    ]);
  });

  it("IMP-05@poc FR 7: no balance and the dot proved by another column — asked; a fee of the same form is not taken", () => {
    const p = parse(
      [
        "Date;Description;Amount;Fee;Exchange rate",
        "2026-11-13;Synthetic 0;-1,234;1,500;3.3750",
        "2026-11-14;Synthetic 1;-2,500;;3.3750",
      ],
      TND,
    );
    expect(questions(p).map((q) => (q.kind === "amount" ? q.readings : null))).toEqual([
      both("-1234", "-1.234"),
      both("-2500", "-2.500"),
    ]);
    expect(p.events.events[0]!.fee).toBeNull();
    expect(p.events.events[0]!.flags).toContain("fee-unreadable");
  });

  it("IMP-05@poc FR 7, AC6: a fee of «0,000» is no fee under either reading — its row stays writable in an unproven file", () => {
    const lines = [
      "Date;Description;Amount;Fee;Exchange rate",
      "2026-11-13;Synthetic 0;-1,234;0,000;3.3750",
      "2026-11-14;Synthetic 1;-2,500;0,000;3.3750",
    ];
    const p = parse(lines, TND);
    expect(questions(p)).toHaveLength(2);
    expect(p.events.events.map((e) => [e.fee, e.flags.includes("fee-unreadable")])).toEqual([
      [null, false],
      [null, false],
    ]);
  });

  it("IMP-05@poc FR 7: comma in amounts and balances, and comma with no balance, read as before", () => {
    const comma = parse([
      "Currency;TND",
      HEADER,
      "2026-11-13;Synthetic 0;-1,234;5598,766",
      "2026-11-14;Synthetic 1;-203,343;5395,423",
    ]);
    expect(amounts(comma)).toEqual(["-1.234", "-203.343"]);
    expect(questions(comma)).toEqual([]);
    const bare = parse(
      ["Date;Description;Amount", "2026-11-13;Synthetic 0;-1,234", "2026-11-14;Synthetic 1;-2,500"],
      TND,
    );
    expect(amounts(bare)).toEqual(["-1.234", "-2.500"]);
    expect(questions(bare)).toHaveLength(2);
  });

  const MIXED: StatementOptions = {
    account: { currencies: ["TND", "KWD", "EUR"], multiCurrency: true, kind: "current" },
  };
  it("IMP-05@poc FR 7: beside three-decimal rows a two-decimal currency keeps its thousands (#2278)", () => {
    const p = parse(
      [
        "Date;Description;Amount;Currency;Balance",
        "2026-11-13;Synthetic 0;-1,234;TND;5598.766",
        "2026-11-14;Synthetic 1;-203,343;TND;5395.423",
        "2026-11-13;Synthetic 2;-1,200;EUR;8000.00",
        "2026-11-14;Synthetic 3;-2,000;EUR;6000.00",
      ],
      MIXED,
    );
    expect(amounts(p)).toEqual(["-1.234", "-203.343", "-1200", "-2000"]);
    expect(questions(p)).toEqual([]);
  });

  it("IMP-05@poc FR 7: one currency's balances agree with the second reading, another's with neither — asked, not read (#2278)", () => {
    const p = parse(
      [
        "Date;Description;Amount;Currency;Balance",
        "2026-11-13;Synthetic 0;-1,234;TND;5598.766",
        "2026-11-14;Synthetic 1;-203,343;TND;5395.423",
        "2026-11-13;Synthetic 2;-1,200;KWD;8000.000",
        "2026-11-14;Synthetic 3;-2,000;KWD;7000.000",
      ],
      MIXED,
    );
    expect(p.analysis.amountDecimal).toBeUndefined();
    expect(questions(p)).toHaveLength(4);
  });

  it("IMP-05@poc FR 7: balances that agree with both readings — the one amount no link reaches is asked about (#2278)", () => {
    const p = parse(
      [HEADER, "2026-11-13;Synthetic 0;2,729;12,390.544", "2026-11-14;Synthetic 1;-828;11,562.544"],
      TND,
    );
    expect(amounts(p)).toEqual(["2729", "-828"]);
    expect(questions(p).map((q) => (q.kind === "amount" ? [q.row, q.readings] : null))).toEqual([
      [2, both("2729", "2.729")],
    ]);
  });

  it("IMP-05@poc FR 7: amounts that prove their own mark are not asked about where the balances break (#2278)", () => {
    for (const proof of ["1,203,343", "-1.500"]) {
      const p = parse(
        [HEADER, "2026-11-13;Synthetic 0;-1,234;5598.766", `2026-11-14;Synthetic 1;${proof};1000.000`],
        TND,
      );
      expect(amounts(p)[0]).toBe("-1234");
      expect(questions(p)).toEqual([]);
    }
  });

  it("IMP-02@poc FR 5: in an unproven file the fee of a two-decimal currency is still taken (#2278)", () => {
    const p = parse(
      [
        "Date;Description;Amount;Fee;Currency;Exchange rate",
        "2026-11-13;Synthetic 0;-1,234;1,500;TND;3.3750",
        "2026-11-14;Synthetic 1;-2,500;1,500;EUR;3.3750",
      ],
      MIXED,
    );
    expect(p.events.events.map((e) => e.fee?.amount ?? null)).toEqual([null, "1500"]);
  });

  it("IMP-05@poc FR 7: a crypto amount is read by the balances as a three-decimal currency is (#2278)", () => {
    const p = parse(
      [HEADER, "2026-11-13;Synthetic 0;-1,234;58.766", "2026-11-14;Synthetic 1;-2,343;56.423"],
      { account: { currencies: ["BTC"], multiCurrency: false, kind: "current" } },
    );
    expect(amounts(p)).toEqual(["-1.234", "-2.343"]);
  });

  it("IMP-05@poc FR 7: a single operation, whose balance is only derived, is asked about, not divided (#2278)", () => {
    const p = parse([HEADER, "2026-11-13;Synthetic 0;-1,234;5598.766"], TND);
    expect(amounts(p)).toEqual(["-1234"]);
    expect(questions(p)).toHaveLength(1);
  });

  it("IMP-05@poc FR 1: declared totals are read with the amounts' own mark (#2278)", () => {
    const p = parse([HEADER, ...ROWS.slice(0, 2), "Total debits;;-204,577;"], TND);
    expect(amounts(p)).toEqual(["-1.234", "-203.343"]);
    expect(p.checks.controls.find((c) => c.kind === "debit-total")).toMatchObject({ status: "verified" });
  });

  it("IMP-05@poc FR 1: a declared total with both marks keeps the file's own decimal mark (#2278)", () => {
    const p = parse(
      [
        HEADER,
        "2026-11-13;Synthetic 0;-901,234;5598.766",
        "2026-11-14;Synthetic 1;-303,343;5295.423",
        "Total debits;;-1,204.577;",
      ],
      TND,
    );
    expect(amounts(p)).toEqual(["-901.234", "-303.343"]);
    expect(status(p, "debit-total")).toBe("verified");
  });

  it("IMP-05@poc FR 7: a debit printed with two decimals beside three-decimal ones is still a debit (#2278)", () => {
    const p = parse(
      [
        "Date;Description;Debit;Credit;Balance",
        "2026-11-13;Synthetic 0;1,234;;5598.766",
        "2026-11-14;Synthetic 1;203,343;;5395.423",
        "2026-11-15;Synthetic 2;1,50;;5393.923",
        "2026-11-16;Synthetic 3;;2,500;5396.423",
      ],
      TND,
    );
    expect(amounts(p)).toEqual(["-1.234", "-203.343", "-1.50", "2.500"]);
  });
});

describe("IMP-02@main-flows FR 1, IMP-05@poc FR 7: a three-decimal card amount beside a card currency column", () => {
  const cardRows = (currency: string) =>
    parse(
      [
        "Date;Description;Card amount;Card currency;Original amount;Original currency;Balance",
        ...ROWS.map((r) => {
          const [date, what, amount, balance] = r.split(";");
          return `${date};${what};${amount};${currency};-7.00;EUR;${balance}`;
        }),
      ],
      TND,
    );

  it("IMP-05@poc FR 7: the balances settle the card amounts, and they keep the printed currency", () => {
    const p = cardRows("TND");
    expect(amounts(p)).toEqual(READ);
    expect(p.events.events.map((e) => e.currency)).toEqual(ROWS.map(() => "TND"));
    expect(questions(p)).toEqual([]);
  });
});
