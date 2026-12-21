import { describe, expect, it } from "vitest";
import { detectSheetAccounts } from "../domain/index.ts";
import { debitCreditBytes, type PairTable } from "./debit-credit.fixture.ts";
import { parseStatement } from "./parse-statement.ts";

/**
 * IMP-06@main-flows FR 1 (the roles by headers AND by content), IMP-08@main-flows FR 3 (the rows read), IMP-09@main-flows
 * FR 2 (the roles the rules editor shows): a debit and credit pair, under known names, under names no dictionary holds,
 * and a card column such as «Visa 4321» that is text. Synthetic tables only.
 */
const read = (bytes: Uint8Array) => parseStatement(bytes, {}, { rules: {} });
const csv = (lines: readonly string[]) => read(new TextEncoder().encode(lines.join("\n")));
const roles = (p: ReturnType<typeof read>) => p.analysis.columns.map((c) => c.role.chosen.value);

function expectPair(p: ReturnType<typeof read>): void {
  expect(roles(p).slice(0, 4)).toEqual(["date", "description", "debit", "credit"]);
  const { events } = p.events;
  expect(events).toHaveLength(100);
  const amounts = events.map((e) => e.legs[0]!.amount);
  expect(amounts.filter((a) => a.startsWith("-"))).toHaveLength(95);
  expect(amounts.filter((a) => !a.startsWith("-"))).toHaveLength(5);
  expect(events[0]!.description).toBe("Demo shop 0");
  expect(p.checks.accounts).toBeUndefined();
  expect(p.checks.card!.rows).toEqual({ parsed: 100, inTable: 100 });
}

describe("IMP-06@main-flows FR 1: a debit and a credit column named by the bank", () => {
  it.each([
    ["Paid out", "Paid in"],
    ["Withdrawals", "Deposits"],
    ["Debit", "Credit"],
    ["Витрати", "Доходи"],
    ["Видатки", "Надходження"],
    ["Soll", "Haben"],
    ["Obciążenia", "Uznania"],
    ["Wypłaty", "Wpłaty"],
    ["Cargo", "Abono"],
  ])("IMP-06@main-flows FR 1: «%s» and «%s» are the outflows and the inflows, not accounts", (out, into) => {
    expectPair(read(debitCreditBytes({ headers: ["Date", "Description", out, into] })));
    expectPair(read(debitCreditBytes({ headers: ["Дата", "Опис", out, into, "Баланс"] })));
  });

  it("IMP-06@main-flows FR 1: a lone «Витрати» column of a person's own table is still the amount", () => {
    const p = csv(["Дата;Опис;Витрати", "01.03.2026;Demo a;10,00", "02.03.2026;Demo b;20,00"]);
    expect(roles(p)).toEqual(["date", "description", "amount"]);
  });

  it("IMP-15@main-flows FR 6: a sheet with a column of each side is not the wide format", () => {
    const rows = [
      ["Дата", "Soll", "Haben"],
      ["01.03.2026", "10,00", ""],
      ["02.03.2026", "", "20,00"],
    ];
    expect(detectSheetAccounts(rows).source).toBeNull();
  });
});

describe("IMP-06@main-flows FR 1: a debit and a credit column known by their cells", () => {
  const unknown = (extra: Partial<PairTable>, balance?: string): PairTable => ({
    headers:
      balance === undefined
        ? ["Date", "Description", "Aus", "Ein"]
        : ["Date", "Description", "Aus", "Ein", balance],
    ...extra,
  });

  it.each([false, true])(
    "IMP-06@main-flows FR 1: the balance chain says which is the outflow (newest first: %s)",
    (newestFirst) => {
      const p = read(debitCreditBytes(unknown({ newestFirst }, "Stand")));
      expect(roles(p)).toEqual(["date", "description", "debit", "credit", "balance"]);
      expect(p.events.events.filter((e) => e.legs[0]!.amount.startsWith("-"))).toHaveLength(95);
      expect(p.checks.accounts).toBeUndefined();
    },
  );

  it("IMP-06@main-flows FR 1: the chain wins over the order of the columns — inflows first", () => {
    const bytes = debitCreditBytes(unknown({}, "Stand"));
    const swapped = new TextDecoder()
      .decode(bytes)
      .split("\n")
      .map((l) => {
        const c = l.split(";");
        return [c[0], c[1], c[3], c[2], c[4]].join(";");
      })
      .join("\n");
    const p = read(new TextEncoder().encode(swapped));
    expect(roles(p)).toEqual(["date", "description", "credit", "debit", "balance"]);
  });

  it("IMP-09@main-flows FR 2: a pair the chain proves is a role the rules editor shows and the person can swap", () => {
    const bytes = debitCreditBytes(unknown({}, "Stand"));
    const p = read(bytes);
    expect(p.analysis.columns[2]!.role.evidence.map((e) => e.code)).toContain("debit-credit-columns");
    const swapped = parseStatement(
      bytes,
      {},
      {
        rules: {
          columns: [
            { column: 3, role: "credit" },
            { column: 4, role: "debit" },
          ],
        },
      },
    );
    expect(swapped.events.events[0]!.legs[0]!.amount).toBe("10.00");
  });

  it("IMP-15@main-flows FR 6: without a balance chain, unsigned columns filled by turns are not guessed to be a pair", () => {
    const p = read(debitCreditBytes(unknown({})));
    expect(roles(p)).not.toContain("debit");
    expect(roles(p)).not.toContain("credit");
  });

  it("IMP-15@main-flows FR 6: two accounts' columns with unsigned amounts filled by turns stay the wide format", () => {
    const lines = Array.from(
      { length: 20 },
      (_, i) => `${String(i + 1).padStart(2, "0")}.03.2026;${i % 2 ? "" : "10,00"};${i % 2 ? "5,00" : ""}`,
    );
    const p = csv(["Дата;Моно чорна;Приват", ...lines]);
    expect(p.checks.accounts?.source).toBe("wide");
    expect(p.checks.accounts!.accounts.map((a) => a.name)).toEqual(["Моно чорна", "Приват"]);
  });

  it("IMP-15@main-flows FR 6: two accounts' columns with signed amounts stay the wide format", () => {
    const lines = Array.from(
      { length: 20 },
      (_, i) => `${String(i + 1).padStart(2, "0")}.03.2026;${i % 2 ? "" : "-10,00"};${i % 2 ? "-5,00" : ""}`,
    );
    expect(csv(["Дата;Моно чорна;Приват", ...lines]).checks.accounts?.source).toBe("wide");
  });
});

describe("IMP-06@main-flows FR 1: «Visa 4321» is text", () => {
  const card = (header: string, values: readonly string[]) => [
    header,
    ...Array.from(
      { length: 40 },
      (_, i) =>
        `${String((i % 28) + 1).padStart(2, "0")}.03.2026;${values[i % values.length]};Demo shop ${i};-${i + 1},50`,
    ),
  ];

  it.each([
    ["Дата;Картка;Опис;Сума", ["Visa 4321", "Visa 5168"]],
    ["Data;Karta;Opis;Kwota", ["Visa 4321", "Visa 5168"]],
    ["Дата;Account;Опис;Сума", ["Acc 1", "Acc 2", "Acc 3", "Acc 4", "Acc 5"]],
  ])(
    "IMP-15@main-flows FR 1: in «%s» the card column names the accounts and is no figure",
    (header, values) => {
      const p = csv(card(header, values));
      expect(roles(p)[1]).toBe("account");
      expect(roles(p)[3]).toBe("amount");
      expect(p.events.events).toHaveLength(40);
      expect(p.checks.accounts!.accounts.map((a) => a.name).sort()).toEqual([...values].sort());
    },
  );
});
