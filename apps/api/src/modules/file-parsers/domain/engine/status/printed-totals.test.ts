// The printed totals of a statement (ENG-07 FR 3, FR 4): the count of all operations, a balance on a date, several
// figures in a line and labels above their numbers. Invented data.
import { describe, expect, it } from "vitest";

import { zlibUnzip } from "../../../adapters/excel/unzip.ts";
import { readEngineFile } from "../../../application/engine/read-engine-file.ts";
import type { EngineInput } from "../../../application/engine/types.ts";
import { statusOf } from "./book.test-helper.ts";
import { lines, search } from "../search/fixtures.test-helper.ts";
import type { GroupStatus } from "./decide.ts";
import { daysOf, figureLines, kindOfLabel, printedFigures } from "./figures.ts";

const input: EngineInput = {
  uploadedOn: "2026-12-01",
  account: { id: "a", currency: "EUR", holds: "money" },
};
const AMOUNTS = ["-10.00", "-5.00", "100.00", "-20.00", "-7.50", "-3.00", "40.00", "-8.00"];
/** 13.05 – 20.05.2026; from 1000.00 the rows end at 1086.50; 140.00 in, 53.50 out. */
const ROWS = AMOUNTS.map((amount, i) => `${13 + i}.05.2026;Shop ${"ABCDEFGH"[i]};${amount}`);
const HEADER = "Date;Description;Amount";
const OPENING = "Opening balance;;1000.00";
const CLOSING = "Closing balance;;1086.50";
/** The same rows with the balance after each: the chain proves the amounts. */
const CHAINED = AMOUNTS.map((amount, i) => {
  const balance = AMOUNTS.slice(0, i + 1).reduce((all, one) => all + Math.round(Number(one) * 100), 100_000);
  return `${13 + i}.05.2026;Shop ${"ABCDEFGH"[i]};${amount};${(balance / 100).toFixed(2)}`;
});
const chained = (above: readonly string[]) => read([...above, `${HEADER};Balance`, ...CHAINED]);
const PERIOD = "Statement period: 01.05.2026 - 31.05.2026";

const read = (lines: readonly string[], own: EngineInput = input) =>
  readEngineFile(new TextEncoder().encode(lines.join("\n")), own, {}, zlibUnzip);
const file = (above: readonly string[], below: readonly string[] = [], rows: readonly string[] = ROWS) =>
  read([...above, HEADER, ...rows, ...(below.length > 0 ? ["", ...below] : [])]);
const statusOfFile = (...args: Parameters<typeof file>) => file(...args).status.status;
const kindsOf = (...rows: string[]) =>
  figureLines(
    rows.map((row) => row.split(";")),
    rows.keys(),
  ).map((line) => line.kind);

describe("labels", () => {
  it.each([
    ["Кількість операцій", "countAll"],
    ["Загальна кількість операцій", "countAll"],
    ["Number of transactions", "countAll"],
    ["Total number of transactions", "countAll"],
    ["Transaction count", "countAll"],
    ["Anzahl Transaktionen", "countAll"],
    ["Número de operaciones", "countAll"],
    ["Number of credit transactions", "countIn"],
    ["Кількість операцій за дебетом", "countOut"],
    ["Money in", "turnoverIn"],
    ["Paid out", "turnoverOut"],
    ["Total credits", "turnoverIn"],
    ["Total money out", "turnoverOut"],
    ["Оборот за дебетом", "turnoverOut"],
    ["Всього зараховано", "turnoverIn"],
    ["Залишок на", "balanceOn"],
    ["Обліковий залишок", "balanceOn"],
    ["Ledger balance as at", "balanceOn"],
  ])("ENG-07@engine FR 4: «%s» is %s", (label, kind) => {
    expect(kindOfLabel(label)).toBe(kind);
  });

  it.each([
    "Number",
    "Count",
    "Total count",
    "Transaction number",
    "Номер операції",
    "Number of pending transactions",
    "Available balance",
    "Доступний залишок",
    "Credit limit",
    "Кредитний ліміт",
    "Minimum payment",
    "Page total",
    "Разом на сторінці",
    "Total fees",
    "Total interest",
    "Total charges",
    "Balance in",
    "Total balance",
    "Credits",
    "Сума кредиту",
  ])("ENG-07@engine FR 4: «%s» names no figure", (label) => {
    expect(kindOfLabel(label)).toBeNull();
  });
});

describe("shapes of figure lines", () => {
  it("ENG-07@engine FR 4: a row of label and number pairs gives each figure", () => {
    expect(kindsOf("Opening balance;100.00;Closing balance;200.00")).toEqual(["opening", "closing"]);
    expect(kindsOf("Opening balance: 100.00;Closing balance: 200.00")).toEqual(["opening", "closing"]);
    expect(kindsOf("Credit count;3;Credit turnover;500.00")).toEqual(["countIn", "turnoverIn"]);
  });

  it("ENG-07@engine FR 4: one label with two numbers and an unknown label among pairs stay as one line", () => {
    const [line] = figureLines([["Total credits", "3", "500.00"]], [0]);
    expect(line).toMatchObject({ kind: "turnoverIn", number: null, column: null });
    expect(kindsOf("Opening balance;100.00;Card limit;200.00")).toEqual([]);
    expect(kindsOf("Opening balance;100.00;200.00;Closing balance")).toEqual([]);
  });

  it("ENG-07@engine FR 4: labels in one row, numbers right under them", () => {
    const rows = [
      ["Opening balance", "", "Money in", "Money out"],
      ["100.00", "", "50.00", "30.00"],
    ];
    expect(figureLines(rows, [0, 1])).toMatchObject([
      { record: 1, above: 0, kind: "opening", column: 0 },
      { record: 1, above: 0, kind: "turnoverIn", column: 2 },
      { record: 1, above: 0, kind: "turnoverOut", column: 3 },
    ]);
  });

  it.each([
    ["an unknown label", "Opening balance;Card limit", "100.00;500.00"],
    ["other columns", "Opening balance;Closing balance;", ";100.00;200.00"],
    ["a number missing", "Opening balance;Closing balance", "100.00"],
    ["a date for a number", "Opening balance;Closing balance", "01.05.2026;100.00"],
    ["a label with a number", "Opening balance 1;Closing balance", "100.00;200.00"],
    ["one label", "Money in", "100.00"],
  ])("ENG-07@engine FR 4: %s under labels gives nothing", (_, labels, numbers) => {
    expect(figureLines([labels.split(";"), numbers.split(";")], [0, 1]).filter((l) => l.number)).toEqual([]);
  });

  it("ENG-07@engine FR 4: a balance on a date needs one day, read in one way, and one number", () => {
    const on = (row: string) => figureLines([row.split(";")], [0])[0]?.on;
    expect(on("Balance on 30.04.2026;1000.00")).toBe("2026-04-30");
    expect(on("Balance on 30 April 2026: 1000.00")).toBe("2026-04-30");
    expect(on("Ledger balance;30.04.2026;1000.00")).toBe("2026-04-30");
    expect(on("Залишок на 2026-04-30;1000.00")).toBe("2026-04-30");
    for (const row of [
      "Balance;1000.00",
      "Balance on 03/04/2026;1000.00",
      "Balance on 30.04.26;1000.00",
      "Balance on 30 April;1000.00",
      "Balance 01.04.2026 - 30.04.2026;1000.00",
      "Balance;01.04.2026;30.04.2026;1000.00",
      "Balance on 30.04.2026;1000.00;2000.00",
      "30.04.2026;Balance;1000.00",
      "Available balance on 30.04.2026;1000.00",
    ]) {
      expect(on(row), row).toBeUndefined();
    }
  });

  it("ENG-07@engine FR 4: a sum shaped like a date is a number", () => {
    const [line] = figureLines([["Closing balance", "5.00"]], [0]);
    expect(line).toMatchObject({ kind: "closing", column: 1 });
    expect(line!.number).not.toBeNull();
  });

  it("ENG-07@engine FR 4: «paid in» beside a date may be an operation and is no total", () => {
    expect(kindsOf("13.05.2026;Paid in;50.00")).toEqual([]);
    expect(kindsOf("Paid in;50.00")).toEqual(["turnoverIn"]);
  });

  it("ENG-07@engine FR 4: a large hostile file is read in bounded time", () => {
    const long = `Balance ${"1 April 2026 ".repeat(2_000)}`;
    const wide = Array.from({ length: 500 }, (_, i) => (i % 2 ? "1.00" : "Opening balance"));
    const rows = Array.from({ length: 600 }, (_, i) =>
      i % 3 === 0 ? [long] : i % 3 === 1 ? wide : ["a-1 ".repeat(3_000), "1".repeat(3_000)],
    );
    const started = performance.now();
    figureLines(rows, rows.keys());
    expect(performance.now() - started).toBeLessThan(10_000);
  });
});

describe("the count of all operations", () => {
  const rows = [["-10.00"], ["0.00"], ["5.00"]] as const;

  it("ENG-07@engine FR 4: it is compared with every operation, zeros too", () => {
    const group = statusOf({ rows, figures: { countAll: "3" } });
    expect(group.checks.find((c) => c.kind === "count-all")).toMatchObject({ state: "passed" });
  });

  it("ENG-07@engine AC21: a row missing from the table is a mismatch of the count", () => {
    const read = Array.from({ length: 19 }, () => ["-1.00"] as const);
    const group = statusOf({ rows: read, figures: { countAll: "20" } });
    expect(group).toMatchObject({ status: "mismatch", difference: { kind: "count-all", value: "1" } });
  });

  it("ENG-07@engine edge case 4: a count that agrees verifies nothing", () => {
    const group = statusOf({ rows, figures: { countAll: "3" } });
    expect(group).toMatchObject({ status: "unverified", reason: "not-covered" });
  });

  it("ENG-07@engine FR 4: an unknown amount leaves the count untold", () => {
    const group = statusOf({ rows: [["-10.00"], [null]], figures: { countAll: "2" } });
    expect(group.checks.find((c) => c.kind === "count-all")).toMatchObject({ state: "impossible" });
  });

  it("ENG-07@engine FR 4: from the file, a printed count catches a missing row", () => {
    expect(chained([OPENING, "Number of transactions;;8"]).status.status).toBe("verified");
    const short = chained([OPENING, "Number of transactions;;9"]).status;
    expect(short.status).toBe("mismatch");
    expect(short.groups[0]!.difference).toEqual({ kind: "count-all", value: "1" });
    expect(chained(["Number of transactions;;8"]).status.status).toBe("unverified");
    expect(chained([OPENING, "Number: 12345", "Count;9"]).status.status).toBe("verified");
  });
});

describe("a balance on a date", () => {
  const on = (date: string, value: string) => `Balance on ${date};;${value}`;
  const closingOn = (date: string, value = "1086.50", above: string[] = [PERIOD]) =>
    chained([...above, OPENING, on(date, value)]).status.status;

  it("ENG-07@engine AC22: without a printed closing balance, the one at the end of the period verifies", () => {
    expect(closingOn("31.05.2026")).toBe("verified");
    expect(closingOn("31.05.2026", "1087.50")).toBe("mismatch");
  });

  it.each([
    ["the last operation", "20.05.2026", "mismatch"],
    ["the end of the period", "31.05.2026", "mismatch"],
    ["the day after the period", "2026-06-01", "verified"],
    ["a day before the last operation", "19.05.2026", "verified"],
  ])("ENG-07@engine FR 4: as a closing balance, on %s: %s", (_, date, status) => {
    expect(closingOn(date, "1087.50")).toBe(status);
  });

  it.each([
    ["the day before the period", "2026-04-30", "mismatch"],
    ["the start of the period", "2026-05-01", "mismatch"],
    ["the day before the first operation", "2026-05-12", "mismatch"],
    ["the first operation", "2026-05-13", "unverified"],
    ["two days before the period", "2026-04-29", "unverified"],
  ])("ENG-07@engine FR 4: as an opening balance, on %s: %s", (_, date, status) => {
    const told = (value: string) => chained([PERIOD, on(date, value), CLOSING]).status.status;
    expect(told("999.00")).toBe(status);
    expect(told("1000.00")).toBe(status === "mismatch" ? "verified" : "unverified");
  });

  it("ENG-07@engine FR 4: a date that reads two ways is not used", () => {
    expect(chained([PERIOD, on("01.05.2026", "999.00"), CLOSING]).status.status).toBe("unverified");
  });

  it("ENG-07@engine FR 4: without a period it closes only on the date of the last operation", () => {
    expect(closingOn("20.05.2026", "1086.50", [])).toBe("verified");
    expect(closingOn("21.05.2026", "1087.50", [])).toBe("verified");
    expect(chained([on("2026-05-12", "999.00"), CLOSING]).status.status).toBe("unverified");
  });

  it("ENG-07@engine FR 4: the printed closing balance wins", () => {
    expect(chained([PERIOD, OPENING, on("31.05.2026", "1.00"), CLOSING]).status.status).toBe("verified");
    expect(
      chained([PERIOD, OPENING, on("31.05.2026", "1086.50"), "Closing balance;;1.00"]).status.status,
    ).toBe("mismatch");
  });

  it("ENG-07@engine FR 4: two balances on dates that differ are unreadable", () => {
    const told = chained([PERIOD, on("31.05.2026", "1086.50"), on("30.05.2026", "5.00")]);
    expect(told.status.status).toBe("unverified");
    expect(told.status.groups[0]!.reason).toBe("figure-unreadable");
  });

  it("ENG-07@engine edge case 12: the available balance and the credit limit are compared with nothing", () => {
    for (const line of ["Available balance;;7000.00", "Credit limit;;5000.00"]) {
      const told = chained([PERIOD, line]).status;
      expect(told.status, line).toBe("unverified");
      expect(
        (told.groups[0] as GroupStatus).checks.every(
          (c) => c.kind === "balance-chain" || c.state !== "passed",
        ),
      ).toBe(true);
      expect((told.groups[0] as GroupStatus).checks.every((c) => c.state !== "failed")).toBe(true);
    }
  });

  it("ENG-07@engine FR 4: on a debt account the balances on dates count the debt", () => {
    const debt: EngineInput = { ...input, account: { id: "a", currency: "EUR", holds: "debt" } };
    const rows = AMOUNTS.map((amount, i) => {
      const owed = AMOUNTS.slice(0, i + 1).reduce((all, one) => all - Math.round(Number(one) * 100), 100_000);
      return `${13 + i}.05.2026;Shop ${"ABCDEFGH"[i]};${amount};${(owed / 100).toFixed(2)}`;
    });
    const told = (value: string) =>
      readEngineFile(
        new TextEncoder().encode(
          [PERIOD, on("2026-04-30", "1000.00"), on("31.05.2026", value), `${HEADER};Balance`, ...rows].join(
            "\n",
          ),
        ),
        debt,
        { tables: { "4": { moneyOrDebt: "debt" } } },
        zlibUnzip,
      ).status.status;
    expect(told("913.50")).toBe("verified");
    expect(told("914.50")).toBe("mismatch");
  });

  it("ENG-07@engine FR 2: with two currencies a balance belongs only when its line names one", () => {
    const lines = figureLines(
      [
        ["Balance on 31.05.2026", "1.00", ""],
        ["Balance on 30.04.2026", "1000.00", "EUR"],
      ],
      [0, 1],
    );
    const scope = { mark: "dot", operations: new Set([5]), currency: "EUR", several: true } as const;
    const days = {
      first: "2026-05-13",
      last: "2026-05-20",
      period: { from: "2026-05-01", to: "2026-05-31" },
    };
    const figures = printedFigures(lines, scope, days);
    expect(figures.opening).toMatchObject({ record: 1 });
    expect(figures.closing).toBeUndefined();
  });
});

describe("totals in other shapes, from the file", () => {
  it("ENG-07@engine FR 4: pairs in one line verify", () => {
    expect(statusOfFile(["Opening balance;1000.00;Closing balance;1086.50"])).toBe("verified");
    expect(chained(["Money in;140.00;Money out;53.50"]).status.status).toBe("verified");
    expect(chained(["Money in;141.00;Money out;53.50"]).status.status).toBe("mismatch");
  });

  it("ENG-07@engine FR 4: labels above their numbers verify", () => {
    const block = ["Opening balance;Closing balance", "1000.00;1086.50"];
    expect(statusOfFile(block)).toBe("verified");
    expect(chained(["Total credits;Total debits", "140.00;53.50"]).status.status).toBe("verified");
  });

  it("ENG-07@engine FR 4: rows set aside by their state leave a count of all operations untold", () => {
    const header = `${HEADER};Balance;Status`;
    const rows = [...CHAINED.map((row) => `${row};Completed`), "21.05.2026;Shop J;-2.00;1086.50;Declined"];
    const answered = readEngineFile(
      new TextEncoder().encode([OPENING, "Number of transactions;;9", header, ...rows].join("\n")),
      input,
      { tables: { "1": { states: [{ value: "Declined", meaning: "void" }] } } },
      zlibUnzip,
    );
    expect(answered.status.status).toBe("unverified");
    expect(answered.status.groups[0]!.reason).toBe("state-figure");
  });
});

describe("statement labels by language", () => {
  const KINDS = ["opening", "closing", "turnoverIn", "turnoverOut", "countAll"] as const;
  // Opening, closing, total credits, total debits, number of operations; null where no sure phrase is known.
  it.each<[string, ...(string | null)[]]>([
    [
      "uk",
      "Вхідний залишок",
      "Вихідний залишок",
      "Всього надходжень",
      "Оборот за дебетом",
      "Кількість операцій",
    ],
    ["en", "Opening balance", "Closing balance", "Total credits", "Total debits", "Number of transactions"],
    ["es", "Saldo inicial", "Saldo final", "Total de abonos", "Total de cargos", "Número de movimientos"],
    ["it", "Saldo iniziale", "Saldo finale", "Totale accrediti", "Totale addebiti", "Numero di operazioni"],
    ["fr", "Solde initial", "Solde final", "Total des crédits", "Total des débits", "Nombre d'opérations"],
    ["de", "Alter Saldo", "Neuer Saldo", "Summe Gutschriften", "Summe Belastungen", "Anzahl der Umsätze"],
    ["pl", "Saldo początkowe", "Saldo końcowe", "Suma uznań", "Suma obciążeń", "Liczba transakcji"],
    ["pt", "Saldo inicial", "Saldo final", "Total de créditos", "Total de débitos", "Número de transações"],
    ["nl", "Beginsaldo", "Eindsaldo", "Totaal bijgeschreven", "Totaal afgeschreven", "Aantal transacties"],
    ["cs", "Počáteční zůstatek", "Konečný zůstatek", "Celkem příjmy", "Celkem výdaje", "Počet transakcí"],
    ["sk", "Počiatočný zostatok", "Konečný zostatok", "Celkom príjmy", "Celkom výdavky", "Počet transakcií"],
    ["ro", "Sold inițial", "Sold final", "Total încasări", "Total plăți", "Număr de tranzacții"],
    ["hu", "Nyitó egyenleg", "Záró egyenleg", "Összes jóváírás", "Terhelések összesen", "Tranzakciók száma"],
    ["id", "Saldo Awal :", "Saldo Akhir :", "Mutasi Kredit :", "Mutasi Debet :", null],
  ])("ENG-07@engine FR 4: the labels of «%s»", (_, ...labels) => {
    labels.forEach((label, i) => {
      if (label) expect(kindOfLabel(label), label).toBe(KINDS[i]);
    });
  });

  it.each([
    ["Saldo contabile iniziale in Euro", "opening"],
    ["Saldo contabile finale in Euro", "closing"],
    ["Saldo contabile iniziale al:", "opening"],
    ["Saldo contabile finale al:", "closing"],
    ["Ledger opening balance", "opening"],
    ["Closing book balance in EUR", "closing"],
    ["Solde comptable final", "closing"],
    ["Saldo contable al", "balanceOn"],
  ])("ENG-07@engine FR 4: a booked balance, «%s» is %s", (label, kind) => {
    expect(kindOfLabel(label)).toBe(kind);
  });

  it.each([
    "Saldo disponibile al (escluso Fido):",
    "Saldo disponibile finale",
    "Saldo disponibile in Euro",
    "Available opening balance",
    "Available book balance",
    "Importo Fido:",
    "Balance in",
    "Opening balance in cash",
    "Contabile",
    "Ledger",
    "Saldo contabile disponibile",
    "Jumlah",
    "Jumlah Transaksi",
    "Numero transazione",
    "Número de movimiento",
    "Tranzakció száma",
    "Aantal",
    "I movimenti selezionati sono:",
    "Controvalore in:",
  ])("ENG-07@engine edge case 12: «%s» names no figure", (label) => {
    expect(kindOfLabel(label)).toBeNull();
  });
});

describe("«in» before a currency", () => {
  it.each([
    "Total in EUR",
    "Total transactions in EUR",
    "Totale movimenti in EUR",
    "Summe Umsätze in EUR",
    "Anzahl Transaktionen in EUR",
    "Number of transactions in EUR",
  ])("ENG-07@engine FR 4: «%s» is no figure of the money that came in", (label) => {
    expect(["turnoverIn", "countIn"]).not.toContain(kindOfLabel(label));
    expect(chained([OPENING, `${label};;8`]).status.status).toBe("verified");
  });

  it("ENG-07@engine FR 4: the side words around it keep their meaning", () => {
    expect(kindOfLabel("Number of transactions in EUR")).toBe("countAll");
    expect(kindOfLabel("Total debits in EUR")).toBe("turnoverOut");
    expect(kindOfLabel("Money in EUR")).toBe("turnoverIn");
  });
});

describe("marks and booked balances, from the file", () => {
  const debt: EngineInput = { ...input, account: { id: "a", currency: "EUR", holds: "debt" } };
  const marked = [`Saldo Awal : ;1000.00 CR`, `Saldo Akhir : ;1086.50 CR`];
  const booked = ["Saldo contabile iniziale in Euro;;1000.00", "Saldo contabile finale in Euro;;1086.50"];
  const dated = [
    "Saldo contabile iniziale al:;01.05.2026;1000.00",
    "Saldo contabile finale al:;31.05.2026;1086.50",
  ];

  it.each([
    ["marked", marked],
    ["booked", booked],
    ["booked with a date", dated],
  ])("ENG-07@engine FR 4: %s ends verify, and a missing row is told", (_, ends) => {
    const told = (rows: readonly string[]) => file([], ends, rows).status.status;
    expect(told(ROWS)).toBe("verified");
    expect(told(ROWS.slice(1))).toBe("mismatch");
  });

  it("ENG-07@engine FR 4: «DR» of money is below zero", () => {
    const told = (closing: string) => chained([OPENING, `Closing balance;;${closing}`]).status.status;
    expect(told("1086.50 CR")).toBe("verified");
    expect(told("1086.50 DR")).toBe("mismatch");
    const rows = [["Saldo Akhir", "5.00 DR"]];
    const figures = printedFigures(figureLines(rows, [0]), {
      mark: "dot",
      means: "money",
      operations: new Set(),
      currency: "EUR",
      several: false,
    });
    expect(figures.closing).toMatchObject({ value: expect.anything() });
    expect((figures.closing as { value: { toString(): string } }).value.toString()).toBe("-5");
  });

  it("ENG-07@engine FR 4: a mark that nothing proves leaves the balance unread", () => {
    const lines = figureLines([["Saldo Akhir", "5.00 CR"]], [0]);
    for (const means of ["debt", null] as const) {
      const scope = {
        mark: "dot",
        means,
        operations: new Set<number>(),
        currency: "EUR",
        several: false,
      } as const;
      expect(printedFigures(lines, scope).closing).toEqual({ unavailable: "figure-unreadable" });
    }
    expect(file([], marked, ROWS.slice(1)).status.status).toBe("mismatch");
    expect(
      readEngineFile(
        new TextEncoder().encode([HEADER, ...ROWS, "", ...marked].join("\n")),
        debt,
        { tables: { "0": { moneyOrDebt: "debt" } } },
        zlibUnzip,
      ).status.status,
    ).not.toBe("mismatch");
  });

  it("ENG-07@engine FR 4: a marked number is no turnover and no count", () => {
    expect(kindsOf("Total debits;53.50 DR")).toEqual([]);
    expect(kindsOf("Number of transactions;8 CR")).toEqual([]);
  });
});

describe("security review of #2743", () => {
  it.each(["Sold;21.05.2026;50.00", "Sold on 21.05.2026: 50.00", "Sold EUR;21.05.2026;50.00"])(
    "ENG-07@engine FR 2: a sale that is not read as an operation keeps the file from «verified»: %s",
    (sale) => {
      const rows = CHAINED.map((row) => {
        const [date, text, amount, balance] = row.split(";");
        return [text, date, amount, balance].join(";");
      });
      const told = (tail: readonly string[]) =>
        read(["Opening balance;;;1000.00", "Description;Date;Amount;Balance", ...rows, ...tail]).status
          .status;
      expect(told([])).toBe("verified");
      expect(told(["", sale])).toBe("unverified");
    },
  );

  it("ENG-07@engine FR 4: a Romanian balance on a date is still read", () => {
    expect(kindOfLabel("Sold")).toBeNull();
    for (const label of ["Sold la", "Sold la data de", "Sold contabil", "Sold contabil la"]) {
      expect(kindOfLabel(label), label).toBe("balanceOn");
    }
  });

  it("ENG-07@engine FR 4: a row of hundreds of figures gives none, a usual summary row gives each", () => {
    const pairs = (count: number) => Array.from({ length: count }, () => ["Paid in", "1"]).flat();
    expect(figureLines([pairs(16)], [0])).toHaveLength(16);
    expect(figureLines([pairs(17)], [0])).toEqual([]);
    const stacked = (count: number) => [Array<string>(count).fill("Paid in"), Array<string>(count).fill("1")];
    expect(figureLines(stacked(16), [0, 1])).toHaveLength(16);
    expect(figureLines(stacked(17), [0, 1])).toEqual([]);
  });

  const scope = {
    mark: "dot",
    operations: new Set<number>([5, 6]),
    currency: "EUR",
    several: false,
  } as const;
  const days = { first: "2026-05-13", last: "2026-05-20", period: { from: "2026-05-01", to: "2026-05-31" } };

  it("ENG-07@engine FR 4: a mark says nothing without a known meaning or beside a sign of its own", () => {
    const closing = (cell: string, means: "money" | "debt" | null) =>
      printedFigures(figureLines([["Closing balance", cell]], [0]), { ...scope, means }).closing;
    expect(closing("5.00 DR", null)).toEqual({ unavailable: "figure-unreadable" });
    expect(closing("-5.00 DR", "money")).toEqual({ unavailable: "figure-unreadable" });
    expect(closing("-5.00 DR", "debt")).toEqual({ unavailable: "figure-unreadable" });
  });

  it("ENG-07@engine FR 4: an operation of an unknown date places no balance on a date", () => {
    expect(daysOf(["2026-05-13", null, "2026-05-20"], days.period)).toBeNull();
    const lines = figureLines([["Balance on 31.05.2026", "5.00"]], [0]);
    expect(printedFigures(lines, scope, null).closing).toBeUndefined();
  });

  it("ENG-07@engine FR 4: figures under a row that is an operation are none", () => {
    const rows = [
      ["Opening balance", "Closing balance"],
      ["1.00", "2.00"],
    ];
    const lines = figureLines(rows, [0, 1]);
    expect(printedFigures(lines, { ...scope, operations: new Set([0]) })).toEqual({});
    expect(Object.keys(printedFigures(lines, scope))).toEqual(["opening", "closing"]);
  });

  it("ENG-07@engine FR 4: a balance on a date among the operations is no figure", () => {
    const rows = [["x"], ["Balance on 31.05.2026", "5.00"], ["x"], ["Balance on 31.05.2026", "7.00"]];
    const figures = printedFigures(
      figureLines(rows, rows.keys()),
      { ...scope, operations: new Set([0, 2]) },
      days,
    );
    expect(figures.closing).toMatchObject({ record: 3 });
  });
});

/** ENG-07 FR 2, FR 4: a dated line that is compared with nothing and that nothing explains may be a lost operation. */
describe("a dated balance line that nothing explains", () => {
  const dated = (date: string, value: string) => `Balance;${date};${value}`;
  const table = (tail: readonly string[], above: readonly string[] = [OPENING], rows = CHAINED) =>
    read([...above, `${HEADER};Balance`, ...rows, ...tail]).status;
  const doubted = (told: { status: string; groups: readonly { reason: string }[] }) => {
    expect(told.status).toBe("unverified");
    expect(told.groups[0]!.reason).toBe("amount-unknown");
  };

  it.each([
    ["at neither end", [dated("21.05.2026", "-50.00")]],
    ["at neither end, after a blank line", ["", dated("21.05.2026", "-50.00")]],
    ["at neither end, beside a closing line", [dated("21.05.2026", "-50.00"), CLOSING]],
    ["at the closing date, where a named closing line wins", [dated("20.05.2026", "-50.00"), CLOSING]],
    ["naming a currency of no group", ["Balance USD;20.05.2026;-50.00"]],
    ["whose number has a sign and a mark, so no value", [dated("21.05.2026", "-5.00 DR"), CLOSING]],
    ["with the balance of another day", [dated("21.05.2026", "1065.00")]],
  ])("ENG-07@engine FR 2: a line %s keeps the file from «verified»", (_, tail) => {
    doubted(table(tail));
  });

  // Among the rows the search proves nothing by itself; the person's answer on the direction does.
  it("ENG-07@engine FR 2: a line among the operations keeps the file from «verified»", () => {
    const rows = lines(
      "13.01.2026; Shop A; 3,00; DR",
      "14.01.2026; Shop B; 7,00; DR",
      "15.01.2026; Shop C; 2,00; CR",
      "16.01.2026; Shop D; 4,00; CR",
    );
    const told = (among: string[]) =>
      search(
        [
          ...lines("Opening balance; 1 000,00", "Closing balance; 996,00"),
          ...rows.slice(0, 2),
          ...lines(...among),
          ...rows.slice(2),
        ],
        {
          around: [0, 1],
          answers: {
            table: 2,
            roles: { amount: 2, balance: null },
            direction: [{ field: "table", value: "as-marked" }],
          },
        },
      ).status!;
    expect(told([]).status).toBe("verified");
    doubted(told(["Balance; 14.01.2026; -50,00"]));
  });

  it("ENG-07@engine FR 2: a mismatch stays a mismatch", () => {
    const told = table([dated("21.05.2026", "-50.00"), "Closing balance;;1.00"]);
    expect(told.status).toBe("mismatch");
    expect(told.groups[0]!.reason).toBe("check-failed");
  });

  it.each([
    ["the closing balance on a later date", [dated("21.05.2026", "1086.50"), CLOSING]],
    ["the opening balance on the first day", [dated("13.05.2026", "1000.00")]],
    ["the closing balance on the last day", [dated("20.05.2026", "1086.50")]],
    ["the balance after a row of its day", [dated("16.05.2026", "1065.00"), CLOSING]],
  ])("ENG-07@engine FR 4: a line that repeats %s leaves the file «verified»", (_, tail) => {
    expect(table(tail).status).toBe("verified");
  });

  it("ENG-07@engine FR 4: a balance printed before its row gives the balance after it", () => {
    const rows = AMOUNTS.map((amount, i) => {
      const before = AMOUNTS.slice(0, i).reduce((all, one) => all + Math.round(Number(one) * 100), 100_000);
      return `${13 + i}.05.2026;Shop ${"ABCDEFGH"[i]};${amount};${(before / 100).toFixed(2)}`;
    });
    expect(table([dated("16.05.2026", "1065.00")], [OPENING, CLOSING], rows).status).toBe("verified");
    doubted(table([dated("16.05.2026", "1085.00")], [OPENING, CLOSING], rows));
  });

  it("ENG-07@engine FR 4: a dated opening balance of the period below the table stays «verified»", () => {
    expect(table([dated("30.04.2026", "1000.00")], [PERIOD]).status).toBe("verified");
  });

  it("ENG-07@engine FR 2: a line of one currency leaves the other one «verified»", () => {
    const top = ["EUR", "CHF"].flatMap((code, i) => [
      `Total debits; ${i ? 7 : 3},00 ${code}`,
      `Total credits; ${i ? 4 : 2},00 ${code}`,
    ]);
    const rows = lines(
      "13.01.2026; Shop A; 3,00; DR; EUR",
      "14.01.2026; Shop B; 7,00; DR; CHF",
      "15.01.2026; Shop C; 2,00; CR; EUR",
      "16.01.2026; Shop D; 4,00; CR; CHF",
    );
    const told = (tail: string[]) =>
      search([...lines(...top), ...rows, ...lines(...tail)], {
        around: top.map((_, i) => i),
        answers: {
          table: top.length,
          roles: { amount: 2, balance: null },
          currency: { kind: "by-row", rest: null },
          direction: [{ field: "table", value: "as-marked" }],
        },
      }).status!.groups.map((group) => [group.currency, group.status]);
    const both = [
      ["EUR", "verified"],
      ["CHF", "verified"],
    ];
    expect(told([])).toEqual(both);
    expect(told(["Balance CHF; 20.01.2026; -50,00"])).toEqual([both[0], ["CHF", "unverified"]]);
    expect(told(["Balance; 20.01.2026; -50,00"])).toEqual([
      ["EUR", "unverified"],
      ["CHF", "unverified"],
    ]);
  });

  it("ENG-07@engine FR 4: balances below zero printed without a sign are read so on a dated balance", () => {
    let balance = -1000;
    const rows = [-10, -5, 100, -20, -7, 15, -3, -8].map((amount, i) => {
      balance += amount;
      const mark = amount < 0 ? "D" : "C";
      return `${13 + i}.05.2026; Shop ${"ABCDEFGH"[i]}; ${Math.abs(amount)},00; ${mark}; ${Math.abs(balance)},00`;
    });
    const told = (tail: string[]) =>
      search(
        [
          ...lines("Opening balance; 1 000,00", "Balance; 20.05.2026; 938,00"),
          ...lines("Date; Text; Amount; Dr/Cr; Balance", ...rows, ...tail),
        ],
        { around: [0, 1], answers: { table: 3, direction: [{ field: "table", value: "as-marked" }] } },
      ).status!;
    const whole = told([]);
    expect(whole.status).toBe("verified");
    expect(whole.groups[0]!.closing).toBe("-938");
    expect(whole.groups[0]!.checks.find((check) => check.kind === "closing-balance")!.state).toBe("passed");
    // Below the table, the same size is the balance after the row of its day.
    expect(told(["Balance; 16.05.2026; 935,00"]).status).toBe("verified");
    doubted(told(["Balance; 17.05.2026; 935,00"]));
  });
});
