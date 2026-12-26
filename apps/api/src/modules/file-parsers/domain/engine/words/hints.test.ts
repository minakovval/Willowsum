// What the header dictionaries may tell the search (ENG-06@engine FR 2).
import { describe, expect, it } from "vitest";

import { addedWords, dateRole, wordHint } from "./hints.ts";

const roles = (header: string) =>
  Object.entries(wordHint(header))
    .filter(([, value]) => value === true)
    .map(([name]) => name);

describe("wordHint", () => {
  it("ENG-06@engine FR 2: every role any language gives a header is told", () => {
    expect(roles("Montant (EUR)")).toEqual(["amount"]);
    expect(roles("Kontostand")).toEqual(["balance"]);
    expect(roles("Gebühren")).toEqual(["fee"]);
    expect(roles("Referenz")).toEqual(["other"]);
    expect(roles("Qa")).toEqual([]);
    expect(wordHint("Soll").side).toBe("out");
    expect(wordHint("Haben").side).toBe("in");
  });

  it("ENG-06@engine FR 2: a sign in brackets gives the side, both signs none", () => {
    for (const sign of ["-", "−", "–", "－", "‐"]) {
      expect({ sign, ...wordHint(`Amount (${sign})`) }).toMatchObject({ sign, amount: true, side: "out" });
    }
    expect(wordHint("Betrag (+)")).toMatchObject({ amount: true, side: "in" });
    expect(wordHint("Сума (−)")).toMatchObject({ amount: true, side: "out" });
    expect(wordHint("Amount [ + ]").side).toBe("in");
    for (const header of ["Amount (+/-)", "Amount (±)", "Amount (-) (+)", "Amount (-EUR)", "Amount -"]) {
      expect({ header, side: wordHint(header).side }).toEqual({ header, side: null });
    }
    // Two columns of one header text name two sides.
    expect(wordHint("Haben (-)").side).toBeNull();
    expect(wordHint("Balance (-)").side).toBeNull();
  });

  it("ENG-06@engine FR 2: a text too long for a header tells nothing, however it is made", () => {
    for (const text of ["( ".repeat(16_000), "(-".repeat(16_000), `Amount${" ".repeat(32_000)}(-)`]) {
      expect(wordHint(text)).toMatchObject({ amount: false, other: false, side: null });
    }
  });

  it("ENG-06@engine FR 2: a date or a booking date orders before the others, a value date does not", () => {
    expect(dateRole("Transaction Date")).toEqual({ role: "operation" });
    expect(dateRole("Buchungstag")).toEqual({ role: "posting" });
    expect(dateRole("Valuta")).toEqual({});
    expect(dateRole("Qa")).toEqual({});
  });

  it("ENG-06@engine FR 2: an added word that is also a name or an ordinary word is not read", () => {
    const added = [addedWords("total"), addedWords("in"), addedWords("out")].flat();
    for (const word of ["sum", "σύνολο", "σύνολα", "otto", "pano"]) expect(added).not.toContain(word);
    expect(added).toContain("delsum");
  });
});
