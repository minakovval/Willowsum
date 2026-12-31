/**
 * #2528: a pair of amount columns whose names write different money, read by the new engine — the row's currency is
 * checked by the name of the column its sum is taken from. Synthetic data only.
 */
import { describe, expect, it } from "vitest";
import { zlibUnzip } from "../../adapters/excel/unzip.ts";
import { headerCurrencies } from "../../domain/debited.ts";
import { readEngineFile } from "./read-engine-file.ts";

const ROLES = {
  roles: { amount: { out: 2, in: 3 }, balance: null },
  direction: [{ field: "table", value: "as-marked" }],
} as const;

function read(rows: string[], currency: string, table: object = ROLES) {
  const reading = readEngineFile(
    new TextEncoder().encode(rows.join("\n")),
    { uploadedOn: "2026-07-01", account: { id: "a", currency, holds: "money" } },
    { accounts: { owners: { "0": "a" } }, tables: { "1": table } },
    zlibUnzip,
  );
  const asked = reading.open.find(({ field }) => field === "currency")?.variants[0]?.answers.tables?.["1"];
  return { reading, asked: asked?.currency };
}

/** The reading once the person has taken the account's currency, where the file asks it. */
function answered(rows: string[], currency = "UAH") {
  const { reading, asked } = read(rows, currency);
  const { tables } = asked ? read(rows, currency, { ...ROLES, currency: asked }).reading : reading;
  return tables[0]!.operations.map((o) => [o.amount?.toString(), o.currency, o.columnCurrency?.named]);
}

const PAIR = [
  "Date,Description,Debit (UAH),Credit (USD)",
  "2026-05-01,shop,5.00,",
  "2026-05-02,pay,,7.00",
  "2026-05-03,cafe,3.00,",
];

describe("IMP-02@PoC FR 9: the side of a pair names the row's currency", () => {
  it("IMP-02@PoC FR 9: a sum under «Credit (USD)» is never written in the account's UAH", () => {
    expect(answered(PAIR)).toEqual([
      ["-5", "UAH", undefined],
      ["7", null, "USD"],
      ["-3", "UAH", undefined],
    ]);
  });

  it("IMP-02@PoC FR 9: a zero printed on the other side is not the side the money moved on", () => {
    const zeros = (header: string) => [
      `Date,Description,${header}`,
      "2026-05-01,shop,5.00,0.00",
      "2026-05-02,pay,0.00,7.00",
      "2026-05-03,cafe,3.00,0.00",
    ];
    expect(answered(zeros("Debit (UAH),Credit (USD)"))).toEqual([
      ["-5", "UAH", undefined],
      ["7", null, "USD"],
      ["-3", "UAH", undefined],
    ]);
    expect(answered(zeros("Debit (USD),Credit (UAH)"))).toEqual([
      ["-5", null, "USD"],
      ["7", "UAH", undefined],
      ["-3", null, "USD"],
    ]);
  });

  it("IMP-02@PoC FR 9: nor where the currency column prints the account's UAH beside it", () => {
    const rows = [`${PAIR[0]},Currency`, ...PAIR.slice(1).map((row) => `${row},UAH`)];
    expect(answered(rows)[1]).toEqual(["7", null, "USD"]);
  });

  it("IMP-02@PoC FR 9: a side named by a sign or a withdrawn code is never written in UAH either", () => {
    for (const side of ["Credit (€)", "Credit ($)", "Credit (BGN)", "CREDIT USD"]) {
      const rows = [`Date,Description,Debit (UAH),${side}`, ...PAIR.slice(1)];
      expect([side, answered(rows)[1]?.[1]]).toEqual([side, null]);
    }
  });

  it("IMP-02@PoC FR 9: a pair that names one money, or none, stays as it was", () => {
    for (const header of ["Debit (UAH),Credit (UAH)", "Debit,Credit"])
      expect(answered([`Date,Description,${header}`, ...PAIR.slice(1)]).map(([, , named]) => named)).toEqual([
        undefined,
        undefined,
        undefined,
      ]);
  });
});

describe("IMP-02@PoC FR 5: a fee named in capitals", () => {
  it("IMP-02@PoC FR 5: «FEE EUR» is not taken off a sum in UAH, and the row says the fee is unchecked", () => {
    const rows = ["Date,Description,Amount,FEE EUR", "2026-05-01,shop,-50.00,1.00", "2026-05-02,pay,70.00,"];
    const table = { roles: { amount: 2, balance: null }, direction: ROLES.direction };
    const { reading, asked } = read(rows, "UAH", table);
    const [shop] = (asked ? read(rows, "UAH", { ...table, currency: asked }).reading : reading).tables[0]!
      .operations;
    expect([shop!.amount?.toString(), shop!.fee, shop!.marks]).toEqual(["-50", null, ["fee-unchecked"]]);
  });

  it("IMP-02@PoC FR 5: a fee's name ending with a code names it in any case, a word does not", () => {
    for (const header of ["FEE EUR", "BANK FEES EUR", "КОМІСІЯ EUR", "FEE_EUR"])
      expect(headerCurrencies(header, true)).toEqual(["EUR"]);
    for (const header of ["FEE ALL", "FEE VAT", "FEE NOW"]) expect(headerCurrencies(header, true)).toBeNull();
  });
});
