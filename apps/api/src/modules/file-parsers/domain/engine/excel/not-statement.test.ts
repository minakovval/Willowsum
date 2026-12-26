import { describe, expect, it } from "vitest";

import { findTables } from "../table/find.ts";
import { notStatement } from "./not-statement.ts";

const reason = (...lines: string[]) => {
  const cells = lines.map((line) => line.split(";"));
  return notStatement(cells, findTables(cells));
};

describe("files that are no statements", () => {
  it("IMP-01@engine AC2: a broker report with quantities only and no money is refused", () => {
    expect(
      reason("Date;Ticker;Quantity", "2026-04-02;ABCD;10", "2026-04-03;EFGH;5", "2026-04-07;ABCD;-2"),
    ).toBe("investment-without-money");
  });

  it("IMP-01@engine FR 2: any money column or money sign keeps the file", () => {
    for (const [header, last] of [
      ["Date;Ticker;Quantity;Price", "10"],
      ["Date;Ticker;Quantity;Комісія", ""],
      ["Date;Ticker;Quantity;X", "17.5"],
      ["Date;Ticker;Quantity;X", "USD"],
      ["Date;Ticker;Shares value;X", ""],
    ] as const) {
      expect(reason(header, `2026-04-02;ABCD;10;${last}`, `2026-04-03;EFGH;5;${last}`)).toBeNull();
    }
    expect(reason("Date;Ticker;Units", "2026-04-02;ABCD $;10", "2026-04-03;EFGH;5")).toBeNull();
  });

  it("IMP-01@engine FR 2: cash rows beside the quantities and currency words keep the file", () => {
    const table = ["Date;Ticker;Quantity", "2026-04-02;ABCD;10", "2026-04-03;EFGH;5"];
    expect(reason(...table, ";;", "Dividend;12.50", "Closing cash balance;100.00")).toBeNull();
    expect(reason(...table, "", "Cash movements", "2026-04-07;Dividend ABCD;12.50")).toBeNull();
    expect(reason("Cash balance;100.00 EUR", "", ...table)).toBeNull();
    expect(
      reason("Date;Ticker;Quantity;Разом", "2026-04-02;ABCD;10;100,50 грн", "2026-04-03;EFGH;5;250 грн"),
    ).toBeNull();
  });

  it("IMP-01@engine AC2: the name of a security is no money word", () => {
    for (const name of ["Netflix", "Vanguard Total Market", "Consumer Fund"]) {
      expect(reason("Date;Security;Quantity", `2026-04-02;${name};10`, "2026-04-03;Boeing;5"), name).toBe(
        "investment-without-money",
      );
    }
    expect(
      reason("Date;Security;Quantity", "2026-04-02;Boeing;10", "2026-04-07;Dividend Boeing;12.50"),
    ).toBeNull();
  });

  it("IMP-01@engine FR 2: a formula without a value beside the quantities may be a sum", () => {
    const cells = ["Date;Ticker;Quantity;Разом", "2026-04-02;ABCD;10;=C2*D1", "2026-04-03;EFGH;5;=C3*D1"].map(
      (line) => line.split(";"),
    );
    expect(notStatement(cells, findTables(cells), (record, column) => record > 0 && column === 3)).toBeNull();
  });

  it("IMP-01@engine FR 2: a loan statement that names its operations is no schedule", () => {
    expect(
      reason(
        "Date;Operation;Amount;Principal;Interest;Remaining principal",
        "2026-04-01;Repayment;120.00;100.00;20.00;900.00",
        "2026-05-01;Repayment;118.00;100.00;18.00;800.00",
      ),
    ).toBeNull();
  });

  it("IMP-01@engine FR 2: a schedule of loan payments is refused, a loan statement is not", () => {
    const rows = ["2026-05-01;100.00;20.00;900.00", "2026-06-01;100.00;18.00;800.00"];
    expect(reason("Date;Principal;Interest;Remaining principal", ...rows)).toBe("loan-schedule");
    expect(reason("Дата;Тіло кредиту;Відсотки;Залишок боргу", ...rows)).toBe("loan-schedule");
    expect(
      reason("Date;Principal;Interest;Remaining principal;Description", ...rows.map((r) => `${r};Paid`)),
    ).toBeNull();
    expect(reason("Date;Principal;Interest;Balance", ...rows)).toBeNull();
  });

  it("IMP-01@engine FR 2: a file of words or bare headings has no transactions", () => {
    expect(reason("Dear customer", "Your documents are ready")).toBe("no-transactions");
    expect(reason("Date;Description;Amount")).toBe("no-transactions");
    expect(reason()).toBe("no-transactions");
  });

  it("IMP-01@engine FR 2: rows of formulas without a value are not «no transactions»", () => {
    const cells = [
      ["Date", "Amount"],
      ["=Q", "=R"],
    ];
    expect(notStatement(cells, [])).toBe("no-transactions");
    expect(notStatement(cells, [], (record) => record === 1)).toBeNull();
  });

  it("IMP-01@engine FR 2: a doubt refuses nothing", () => {
    for (const line of [
      "3 квітня 2026;Кава;-50",
      "Closing balance;100.00",
      "Closing balance 100.00",
      "Залишок на кінець періоду: 100,00 грн",
      "04.03.2026 Coffee -5.00",
    ]) {
      expect(reason(line)).toBeNull();
    }
  });
});
