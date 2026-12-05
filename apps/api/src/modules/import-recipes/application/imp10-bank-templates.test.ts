import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { isolatedStatementParser } from "../../file-parsers/index.ts";
import type { LibraryFile } from "../domain/index.ts";
import { checkLibrarySource, readSample, regressSample } from "./index.ts";
import { workbook } from "../../../../test/xlsx.test-helper.ts";
import { readTemplateSources, sampleFor } from "../../../../scripts/lib/import-library.ts";

/**
 * IMP-10@PoC FR 11 (and FR 3, its auto-apply part): before the release the library holds published templates of the
 * statements of every bank of the family — monobank, Revolut, BBVA and Raiffeisen Україна — one per CSV or Excel format
 * the bank gives, auto-apply on, valid on the release day; each has a synthetic sample (tools/synthetic family.ts) in the
 * CI regression that reads with 0 silent critical errors. The files are the repository's own; no database.
 */
const RELEASE_DAY = "2026-12-03";
const FAMILY_BANKS = ["monobank", "Revolut", "BBVA", "Raiffeisen Bank Ukraine"] as const;

const templates: LibraryFile[] = readTemplateSources().map((source) => {
  const checked = checkLibrarySource(source);
  if (!checked.ok) throw new Error(`${source.file} is invalid`);
  return checked.checked.file;
});
const ofBank = (bank: string) => templates.filter((t) => t.institution === bank);
const parser = isolatedStatementParser();

describe("IMP-10@PoC FR 11: the family's banks in the library", () => {
  it("IMP-10@PoC FR 11: each of monobank, Revolut, BBVA and Raiffeisen Україна has a published template valid on the release day, with auto-apply on", () => {
    for (const bank of FAMILY_BANKS) {
      const live = ofBank(bank).filter(
        (t) =>
          t.status === "published" &&
          !t.withdrawn &&
          t.validFrom <= RELEASE_DAY &&
          (t.validTo === null || t.validTo >= RELEASE_DAY),
      );
      expect(live.length, bank).toBeGreaterThan(0);
      // FR 3 (owner's decision 2026-11-20): auto-apply is on for these four banks' templates.
      for (const t of live) expect(t.autoApply, t.key).toBe(true);
    }
  });

  it("IMP-10@PoC FR 11: one template per format a bank gives — monobank CSV, Revolut CSV, BBVA Excel (account and loan), Raiffeisen CSV — each a format of its own", () => {
    const formats = (bank: string) =>
      ofBank(bank)
        .map((t) => t.key.split(".").pop())
        .sort();
    expect(formats("monobank")).toEqual(["csv"]);
    expect(formats("Revolut")).toEqual(["csv"]);
    expect(formats("BBVA")).toEqual(["xlsx", "xlsx"]);
    expect(formats("Raiffeisen Bank Ukraine")).toEqual(["csv"]);
    const fingerprints = FAMILY_BANKS.flatMap((bank) => ofBank(bank).map((t) => t.fingerprint));
    expect(new Set(fingerprints).size).toBe(fingerprints.length);
  });

  it("IMP-10@PoC AC10: the CI regression holds a synthetic sample of each bank's template, and each reads with 0 silent critical errors", async () => {
    for (const bank of FAMILY_BANKS) {
      for (const t of ofBank(bank)) {
        const sample = sampleFor(t.key);
        expect(sample?.expected?.rows.length, t.key).toBeGreaterThan(0);
        const result = await regressSample(
          parser,
          t,
          new Uint8Array(readFileSync(sample!.path)),
          sample!.expected!,
        );
        expect(result, t.key).toEqual({ problems: [], silent: 0 });
      }
    }
  }, 60_000);
});

const template = (key: string): LibraryFile => templates.find((t) => t.key === key)!;
const read = (key: string, bytes: Uint8Array) => readSample(parser, template(key), bytes);

/**
 * IMP-01@PoC FR 16, owner decision 2026-12-04 (answer 7б): the Revolut template leaves out no row for its state — PENDING
 * has the mark «В обробці», REVERTED, DECLINED and FAILED the mark «Невдала»; COMPLETED has none. Synthetic rows only.
 */
describe("IMP-10@PoC FR 11, IMP-01@PoC FR 16: Revolut — every state is read, with its mark", () => {
  const HEADER = "Type,Product,Started Date,Completed Date,Description,Amount,Fee,Currency,State,Balance";
  const csv = (state: string) =>
    [
      HEADER,
      "CARD_PAYMENT,Current,2025-03-05 12:14:07,2025-03-06 08:00:11,Fake Coffee Co,-4.50,0.00,EUR,COMPLETED,1250.30",
      `CARD_PAYMENT,Current,2025-03-08 09:00:00,,Example Shop,-9.00,0.00,EUR,${state},`,
      "TOPUP,Current,2025-03-11 09:00:00,2025-03-11 09:00:02,Example Top-up,50.00,0.00,EUR,COMPLETED,1300.30",
    ].join("\n");
  const STATES = [
    ["PENDING", "processing"],
    ["REVERTED", "failed"],
    ["DECLINED", "failed"],
    ["FAILED", "failed"],
  ] as const;

  it("IMP-01@PoC FR 16: the Revolut template has no status filter — no state is skipped by the recipe", () => {
    expect(template("revolut.account.csv").recipe).not.toHaveProperty("filters.skipStatuses");
  });

  it.each(STATES)(
    "IMP-01@PoC FR 16: a %s row is read by the template, not left out, and has the mark %s",
    async (state, mark) => {
      const report = await read("revolut.account.csv", new TextEncoder().encode(csv(state)));
      expect(report.rowStates).toEqual({ ok: 3, flagged: 0, filtered: 0 });
      expect(report.events.map((e) => [e.legs[0]!.amount, e.bankStatus ?? null])).toEqual([
        ["-4.50", null],
        ["-9.00", mark],
        ["50.00", null],
      ]);
    },
  );
});

describe("IMP-10@PoC FR 11: BBVA account — variants of the export", () => {
  const preamble = [
    ["Últimos movimientos"],
    ["Cuenta", "ES00 0000 0000 0000 0000 0001"],
    ["Periodo", "x"],
    [],
  ];
  const HEADER = [
    "F.Valor",
    "Fecha",
    "Concepto",
    "Movimiento",
    "Importe",
    "Divisa",
    "Disponible",
    "Divisa",
    "Observaciones",
  ];
  const VARIANT = [
    "F. VALOR",
    "F. CONTABLE",
    "Concepto",
    "Movimiento",
    "Importe",
    "Divisa",
    "Disponible",
    "Divisa",
    "Observaciones",
  ];
  const sheet = (header: string[], left: number, notes: [string, string] = ["Tarjeta 0001", ""]) => {
    const pad = Array<string>(left).fill("");
    return new Uint8Array(
      workbook([
        ...preamble.map((r) => (r.length ? [...pad, ...r] : r)),
        [...pad, ...header],
        [
          ...pad,
          "06/03/2025",
          "05/03/2025",
          "MERCADO FICTICIO",
          "Pago con tarjeta",
          "-23.45",
          "EUR",
          "1520.10",
          "EUR",
          notes[0],
        ],
        [
          ...pad,
          "01/03/2025",
          "01/03/2025",
          "NOMINA EJEMPLO",
          "Transferencia recibida",
          "1800.00",
          "EUR",
          "1543.55",
          "EUR",
          notes[1],
        ],
      ]),
    );
  };
  const shown = (r: Awaited<ReturnType<typeof read>>) => r.tables[0]!.rows.map((x) => [x.date, x.amount]);
  const READ = [
    ["2025-03-05", "-23.45"],
    ["2025-03-01", "1800.00"],
  ];

  it("IMP-10@PoC FR 11: the header F. VALOR / F. CONTABLE is read like F.Valor / Fecha", async () => {
    const report = await read("bbva.account.xlsx", sheet(VARIANT, 0));
    expect(report.rowStates).toEqual({ ok: 2, flagged: 0, filtered: 0 });
    expect(shown(report)).toEqual(READ);
  });

  it("IMP-10@PoC FR 11: a table that starts in column C is read like one that starts in column A", async () => {
    for (const header of [HEADER, VARIANT]) {
      const report = await read("bbva.account.xlsx", sheet(header, 2));
      expect(report.rowStates).toEqual({ ok: 2, flagged: 0, filtered: 0 });
      expect(shown(report)).toEqual(READ);
      expect(report.warnings).not.toContainEqual({ code: "column-out-of-range", path: expect.any(String) });
    }
  });

  it("IMP-10@PoC FR 11: Observaciones joins the description after Concepto (the sources read it as the bank's note on the operation)", async () => {
    const report = await read("bbva.account.xlsx", sheet(HEADER, 0));
    expect(report.events.map((e) => e.description)).toEqual([
      "MERCADO FICTICIO · Tarjeta 0001",
      "NOMINA EJEMPLO",
    ]);
  });
});

describe("IMP-10@PoC FR 11: monobank — the Latin «i» and the Cyrillic «і» in «Дата i час операції»", () => {
  const rows = (first: string) =>
    [
      `"${first}","Деталі операції","MCC","Сума в валюті картки (UAH)","Сума в валюті операції","Валюта","Курс","Сума комісій (UAH)","Сума кешбеку (UAH)","Залишок після операції"`,
      `"05.03.2025 12:14:07","Вигадана кав'ярня","5814","-120.50","-120.50","UAH","—","0.00","1.20","8420.10"`,
    ].join("\n");

  it("IMP-10@PoC FR 11: the Latin «i» header reads the row with no warning; the Cyrillic «і» reads it too (the header text only warns)", async () => {
    const latin = await read("monobank.card.csv", new TextEncoder().encode(rows("Дата i час операції")));
    expect(latin.rowStates).toEqual({ ok: 1, flagged: 0, filtered: 0 });
    expect(latin.warnings).toEqual([]);
    const cyrillic = await read("monobank.card.csv", new TextEncoder().encode(rows("Дата і час операції")));
    expect(cyrillic.rowStates).toEqual({ ok: 1, flagged: 0, filtered: 0 });
    expect(cyrillic.warnings).toEqual([{ code: "header-mismatch", path: "columns[0].header" }]);
  });

  it("IMP-10@PoC FR 11: BBVA loan and Raiffeisen Україна are marked as unverified formats (confidence low)", () => {
    for (const key of ["bbva.loan.xlsx", "raiffeisen-ua.account.csv"])
      expect(template(key).note, key).toContain("Format unverified (confidence low)");
  });
});
