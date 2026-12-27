// Joined names of a fee (ENG-06 FR 2): the stem at the end of a word, and the words that only look like one.
import { describe, expect, it } from "vitest";

import { hasCompoundFee, isCompoundFee } from "./fee.ts";
import { wordHint } from "./hints.ts";

describe("a joined name of a fee", () => {
  it.each([
    "Bankgebühr",
    "Kontoführungsgebühr",
    "Transaktionsgebühren",
    "Buchungsgebuehr",
    "Bankspesen",
    "Kontoentgelt",
    "transactiekosten",
    "Bankkosten",
    "bankavgift",
    "Uttagsavgifter",
    "Bankgebyr",
    "pankkikulut",
    "Palvelumaksut",
    "bankdíj",
    "Bankköltség",
    "Bankfee",
    "Bankgebühr (EUR)",
    "Bankgebühr in EUR",
    "Entgelt",
    "Entgelte",
    "Spesen",
    "Provision (EUR)",
    "Kontoführungsentgelt",
    "Überweisungsentgelt",
    "Bearbeitungsentgelt",
    "Fremdwährungsentgelt",
    "Auslandseinsatzentgelt",
    "Kontoführungskosten",
    "Bankprovision",
    "Bankkostnad",
    "Pankkipalvelumaksu",
  ])("ENG-06@engine FR 2: «%s» names a fee", (header) => {
    expect(isCompoundFee(header)).toBe(true);
    expect(wordHint(header).fee).toBe(true);
  });

  it.each([
    "Kostenstelle",
    "Kostenart",
    "Kostenträger",
    "Gesamtkosten",
    "Reisekosten",
    "Mietkosten",
    "Steuer",
    "Kapitalertragsteuer",
    "MwSt",
    "Gebührenstelle",
    "Ruokakulut",
    "Kulutus",
    "Maksupäivä",
    "Maksu",
    "Ösztöndíj",
    "Coffee",
    "Toffee",
    "Cost centre",
    "Tax",
    "Arbeitsentgelt",
    "Nettoentgelt",
    "Entgeltart",
    "Reisespesen",
    "Verkaufsprovision",
    "Provisionsgutschrift",
    "Kostnad",
    "Palkka",
  ])("ENG-06@engine FR 2: «%s» names no fee", (header) => {
    expect(hasCompoundFee(header)).toBe(false);
    expect(wordHint(header).fee).toBe(false);
  });

  it("ENG-06@engine FR 2: beside other words the name may be a sum with the fee: it is not the fee column", () => {
    expect(hasCompoundFee("Betrag inkl. Transaktionsgebühren")).toBe(true);
    expect(isCompoundFee("Betrag inkl. Transaktionsgebühren")).toBe(false);
  });

  it("ENG-06@engine FR 2: a longer cell is no header", () => {
    expect(hasCompoundFee(`${"x".repeat(5_000)} Bankgebühr`)).toBe(false);
  });
});
