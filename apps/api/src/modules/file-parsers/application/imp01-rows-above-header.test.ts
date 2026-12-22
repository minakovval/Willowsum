import { describe, expect, it } from "vitest";
import { parseStatement } from "./parse-statement.ts";

/**
 * IMP-01@PoC FR 5 (defect #2293): rows with a date and an amount above the chosen header never vanish — they are read
 * or shown as unread. Invented rows of an Italian statement with a second table of operations not yet booked.
 */
const HEADER =
  "Data contabile;Data valuta;Descrizione;Accrediti;Addebiti;Descrizione estesa;Effettuata tramite:";
const POSTED = [
  "13.11.26;13.11.26;BONIFICO ESEMPIO;500.00;;TESTO ESEMPIO;",
  "16.11.26;16.11.26;PAGAMENTO ESEMPIO;;-31.40;TESTO ESEMPIO;",
  "19.11.26;19.11.26;BONIFICO ESEMPIO;120.00;;TESTO ESEMPIO;",
];
const PENDING = [
  ";;;;;;",
  ";;;Operazioni non contabilizzate;;;",
  ";;;;;;",
  ";Data;Descrizione;Accrediti;Addebiti;Descrizione estesa;",
  ";22.11.26;PRENOTAZIONE ESEMPIO;;-75.20;TESTO ESEMPIO;",
];
const read = (...lines: string[]) =>
  parseStatement(
    new TextEncoder().encode(lines.join("\n") + "\n"),
    {},
    {
      account: { currencies: ["EUR"], multiCurrency: false },
    },
  );
/** The rows of the file (1-based) that became events. */
const rowsOf = (out: ReturnType<typeof read>) => out.events.events.map((e) => e.row);

describe("IMP-01@PoC FR 5: rows above the chosen header are read or shown as unread (#2293)", () => {
  it("IMP-01@PoC FR 5: both tables — the posted operations do not vanish", () => {
    const out = read(HEADER, ...POSTED, ...PENDING);
    expect(out.analysis.table.headerRow).toBe(1);
    // The three posted operations and the pending one are events: read, or shown as unread — never gone.
    expect(rowsOf(out)).toEqual(expect.arrayContaining([2, 3, 4, 9]));
    expect(out.checks.card?.rows.inTable).toBeGreaterThanOrEqual(4);
  });

  it("IMP-01@PoC FR 5: only the first table — every row stays, read or unread", () => {
    const out = read(HEADER, ...POSTED);
    expect(rowsOf(out)).toEqual(expect.arrayContaining([2, 3, 4]));
  });

  it("IMP-01@PoC FR 5: a first table with no header at all — its rows stay when a second table has one", () => {
    const out = read(...POSTED, ...PENDING);
    expect(rowsOf(out)).toEqual(expect.arrayContaining([1, 2, 3, 8]));
  });

  it("IMP-01@PoC FR 5: an ordinary preamble (requisites, period, dated balances) does not become rows", () => {
    const out = read(
      "Intestatario:;ESEMPIO;;;",
      "Periodo;01.11.26;30.11.26;;",
      "Saldo iniziale;01.11.26;1000.00;;",
      "Saldo finale;30.11.26;1588.60;;",
      "Data contabile;Data valuta;Descrizione;Importo;Note",
      "13.11.26;13.11.26;BONIFICO ESEMPIO;500.00;uno",
      "16.11.26;16.11.26;PAGAMENTO ESEMPIO;-31.40;due",
      "19.11.26;19.11.26;BONIFICO ESEMPIO;120.00;tre",
    );
    expect(out.analysis.table.headerRow).toBe(5);
    expect(rowsOf(out)).toEqual([6, 7, 8]);
  });
});
