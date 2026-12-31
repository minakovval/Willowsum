// CMP-02@ds FR 17: a card number is never taken for an IBAN. Published or computed test numbers only.
import { describe, expect, it } from "vitest";
import { ibanValid, luhnValid } from "./newAccount.ts";
import { findAccountNumberInPaste } from "./numberPaste.ts";

describe("CMP-02@ds FR 17: a card number is no IBAN", () => {
  it.each(["VISA", "VI", "Card No"])("a card after «%s» that passes the IBAN check by chance", (printed) => {
    const letters = printed.slice(-2).toUpperCase();
    let tried = 0;
    for (let n = 0; tried < 3; n++) {
      const card = `55555555${String(n).padStart(8, "0")}`;
      const read = letters === "NO" ? card.slice(0, 13) : card;
      if (!luhnValid(card) || !ibanValid(letters + read)) continue;
      tried++;
      expect(findAccountNumberInPaste(printed + card)).toEqual({ kind: "card", last4: card.slice(-4) });
    }
  });

  it("a spaced Polish account number without «PL» is not cut to four digits from its middle", () => {
    let tried = 0;
    for (let n = 0; tried < 200; n++) {
      const tail = `10901014${String(n * 7919).padStart(16, "0")}`;
      const check = ["0", "1", "2", "3", "4", "5", "6", "7", "8", "9"]
        .flatMap((a) => [...Array(10).keys()].map((b) => `${a}${b}`))
        .find((c) => ibanValid(`PL${c}${tail}`));
      if (check === undefined) continue;
      tried++;
      expect(findAccountNumberInPaste(`${check} ${tail.match(/.{4}/g)!.join(" ")}`)).toBeNull();
    }
  });
});

describe("CMP-02@ds FR 17: a dash with spaces does not hide a card", () => {
  it.each(["4111 - 1111 - 1111 - 1111", "4111 – 1111 – 1111 – 1111"])("«%s»", (text) => {
    expect(findAccountNumberInPaste(text)).toEqual({ kind: "card", last4: "1111" });
  });
});
