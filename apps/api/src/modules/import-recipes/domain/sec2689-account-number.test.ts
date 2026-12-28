import { describe, expect, it } from "vitest";
import { alignName, contentOf } from "./account-format.ts";

/** Security review of #2689: account and card numbers in a file's words (ENG-09@engine FR 14). Synthetic values. */
const look = { type: null, dateOrder: null, decimalMark: null, signNotation: null };
const digits = "1234567890".repeat(2).slice(0, 16);
const groups = digits.match(/.{4}/g)!;
const states = (value: string) =>
  contentOf({
    table: { headed: true, columns: [{ header: "a", look }] },
    fields: { states: { ground: "person", value: [{ value, meaning: "void" }], columns: [1] } },
  }).fields.states;

describe("ENG-09 account numbers", () => {
  it("account memory, ENG-09 requirement FR-14: a run of digits without letters is masked in a name and drops a word", () => {
    expect(alignName(`Картка ${groups.join(" ")}`)).toBe("картка #");
    expect(states(groups.join(" "))).toBeUndefined();
  });

  it("account memory, ENG-09 requirement FR-14: an IBAN with letters is masked whole, with its country and bank", () => {
    expect(alignName(["Konto GB00", "TEST", ...groups].join(" "))).toBe("konto #");
  });

  it("account memory, ENG-09 requirement FR-14: a number grouped by other spaces or full-width digits drops a word", () => {
    const wide = digits.replace(/\d/g, (d) => String.fromCodePoint(0xff10 + Number(d)));
    for (const word of [groups.join("\u00a0"), groups.join("\u202f"), groups.join("  "), wide])
      expect.soft(states(word)).toBeUndefined();
  });
});
