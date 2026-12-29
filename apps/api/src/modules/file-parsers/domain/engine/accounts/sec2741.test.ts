// Security review of PR 2741 (ENG-05@engine FR 6): the exits a whole card number still left by. Synthetic only.
import { describe, expect, it } from "vitest";

import { book } from "./book.fixture.ts";
import { decideAccounts } from "./decide.ts";
import { accountOf, shownText, unreadAccountLine } from "./identity.ts";

const digits = (text: string | null | undefined) => (text ?? "").replace(/\D/g, "");
const CARDS = [
  ["4111", "1111", "1111", "1111"],
  ["3782", "822463", "10005"],
  ["555555", "5555554444"],
];
const BETWEEN = ["x", "xx", " x ", "а", "№", " and ", " _ _ ", "     x"];
const BEFORE = ["", "Card ", "VI", "Wallet 1234567 "];
const AFTER = ["", " Savings", " 999", " exp 12/27 cvv 999", " 12/27"];
const forms = CARDS.flatMap((groups) =>
  BETWEEN.flatMap((by) =>
    BEFORE.flatMap((before) =>
      AFTER.map((after) => ({ card: groups.join(""), text: before + groups.join(by) + after })),
    ),
  ),
);
const kept = (shown: (text: string) => string | null | undefined) =>
  forms.filter(({ card, text }) => digits(shown(text)).includes(card)).map(({ text }) => text);

describe("ENG-05@engine FR 6: a text that is shown holds no whole card number", () => {
  it("in any grouping", () => {
    expect(kept(shownText)).toEqual([]);
    expect(shownText("Card 4111x1111x1111x1111 Savings")).toBe("Card …1111 Savings");
  });

  it("two of them neither", () => {
    expect(shownText("4111x1111x1111x1111 and 5555x5555x5555x4444")).toBe("…1111 and …4444");
  });

  it("as the name of a skipped sheet", () => {
    const names = kept((name) => {
      const sheets = [
        { name, rows: [["Notes"]] },
        {
          rows: [
            ["Date", "Amount"],
            ["2026-03-01", "-5"],
          ],
        },
      ];
      return decideAccounts(book(sheets)).skipped[0]!.name;
    });
    expect(names).toEqual([]);
  });

  it("after an account's IBAN in a line", () => {
    const line = (text: string) => unreadAccountLine([`My account is DE89 3704 0044 0532 0130 00 ${text}`]);
    expect(line("4111x1111x1111x1111")!.number).toBe("DE89370400440532013000");
    expect(kept((text) => line(text)?.name)).toEqual([]);
  });

  it("while ordinary names stay as they are", () => {
    const names = ["Savings 2026", "Q1 2026 and Q2 2026", "1 Jan 2026 to 31 Mar 2026", "Main x 1234"];
    expect(names.map(shownText)).toEqual(names);
  });
});

describe("ENG-05@engine FR 6: a card number that passes the check of an IBAN by chance", () => {
  /** The first card numbers that pass it after these letters. */
  const chance = (letters: string): string[] => {
    const rest = (text: string) =>
      [...text.slice(4), ...text.slice(0, 4)].reduce((sum, char) => {
        const value = parseInt(char, 36);
        return (sum * (value > 9 ? 100 : 10) + value) % 97;
      }, 0);
    const luhn = (text: string) =>
      [...text].reverse().reduce((sum, char, i) => {
        const twice = Number(char) * (i % 2 === 0 ? 1 : 2);
        return sum + (twice > 9 ? twice - 9 : twice);
      }, 0) % 10;
    const found: string[] = [];
    for (let n = 0; found.length < 3; n++) {
      const card = `55555555${String(n).padStart(8, "0")}`;
      if (luhn(card) === 0 && rest(letters + card) === 1) found.push(card);
    }
    return found;
  };

  it.each([
    ["VI", "VI"],
    ["MC", "MC"],
    ["№", "NO"],
  ])("leaves only its last 4 digits after «%s»", (printed, letters) => {
    for (const card of chance(letters))
      for (const by of ["", " ", "x"]) {
        const found = accountOf(printed + card.match(/\d{4}/g)!.join(by))!;
        expect([found.number, found.last4, found.name]).toEqual([null, card.slice(-4), null]);
      }
  });

  it("while an IBAN of each length stays whole", () => {
    const ibans = [
      "NO9386011117947",
      "BE68539007547034",
      "DK5000400440116243",
      "AT611904300234573201",
      "PL61109010140000071219812874",
      "UA213223130000026007233566001",
      "MT84MALT011000012345MTLCAST001S",
    ];
    expect(ibans.map((iban) => accountOf(`${iban} Savings`)!.number)).toEqual(ibans);
  });
});

describe("ENG-05@engine FR 6: digits glued to a card number in a column of cards", () => {
  it.each(["****1234 4111x1111x1111x111112/27", "DE124111а1111а1111а1111", "****1234 9111а1111а1111а1111"])(
    "%s leaves without a name and a number",
    (cell) => {
      const found = accountOf(cell, true)!;
      expect([found.number, found.name]).toEqual([null, null]);
    },
  );
});

describe("ENG-05@engine FR 6: each guard has its own case", () => {
  it.each([
    ["19 digits in two groups beside a counter", "Savings 12 621234x5678901234569", false, "4569"],
    ["an odd grouping beside a counter", "12 411111 and 1111111 and 111", false, "1111"],
    ["a column of cards, any digits", "9111x1111x1111x1112", true, "1112"],
    ["a column of cards, any digits after two letters", "VI9111x1111x1111x1112", true, "1112"],
  ])("%s", (_, cell, card, last4) => {
    const found = accountOf(cell, card)!;
    expect([found.number, found.last4, found.name, found.card]).toEqual([null, last4, null, card]);
  });
});
