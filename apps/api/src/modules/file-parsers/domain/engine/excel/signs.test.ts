import { Decimal } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";

import { sideOfWord } from "../direction/words.ts";
import { signedAmount, signedColumn } from "./signs.ts";
import { CELL_KINDS } from "./values.ts";

const shown = (code: string, stored: string) => {
  const found = signedAmount(code, new Decimal(stored));
  return found && [found.value.toFixed(2), found.sign, found.word];
};
const column = (codes: (string | null)[], values: string[]) =>
  signedColumn(
    values.map((text, style) => ({ text, kind: CELL_KINDS.number, style })),
    codes.map((code) => ({ code, shows: null })),
  );

const ACCOUNTING = '_(* #,##0.00_);_(* \\(#,##0.00\\);_(* "-"??_);_(@_)';

describe("signs in number formats", () => {
  it("ENG-13@engine AC4: 50 shown as «(0.00)» is −50.00 and the column is marked", () => {
    const found = column(["(0.00)"], ["50"]);
    if (found.state !== "read") throw new Error(found.state);
    expect(found.marked).toBe(true);
    expect(found.cells[0]!.value.toFixed(2)).toBe("-50.00");
    expect(found.cells[0]!.sign).toBe("parentheses");
  });

  it.each([
    ["General", "50", "50.00", null, null],
    ["#,##0.00", "50", "50.00", null, null],
    [ACCOUNTING, "50", "50.00", null, null],
    [ACCOUNTING, "-50", "-50.00", "minus", null],
    ['_("$"* #,##0.00_);_("$"* \\(#,##0.00\\);_("$"* "-"??_);_(@_)', "50", "50.00", null, null],
    ["-0.00;0.00", "50", "-50.00", "minus", null],
    ['"-"#,##0.00', "50", "-50.00", "minus", null],
    ["0.00-", "50", "-50.00", "minus", null],
    ["\\-0.00", "50", "-50.00", "minus", null],
    ["+0.00;-0.00", "50", "50.00", "plus-sign", null],
    ["0.00;0.00", "-50", "-50.00", "minus", null],
    ["#,##0.00;(#,##0.00)", "-50", "-50.00", "minus", null],
    ['0.00" DR";0.00" CR"', "50", "50.00", null, "DR"],
    ['0.00" DR";0.00" CR"', "-50", "-50.00", "minus", "CR"],
    ['0.00 "Dr."', "50", "50.00", null, "Dr"],
    ["0.00 D\\R", "50", "50.00", null, "DR"],
    ["#,##0.00 S;#,##0.00 H", "-7", "-7.00", "minus", "H"],
    ['(0.00) "CR"', "5", "-5.00", "parentheses", "CR"],
    ["[<0]-0.00;0.00", "50", "50.00", null, null],
    ['[>=100]"-"0;0', "150", "-150.00", "minus", null],
    ['[>=100]"-"0;0', "50", "50.00", null, null],
    ["[Red][<=100](0);[Color 10]0", "100", "-100.00", "parentheses", null],
    ["[Red]#,##0.00;[Blue]-#,##0.00", "50", "50.00", null, null],
    ['#,##0.00 "грн."', "50", "50.00", null, null],
    ["[$€-407] #,##0.00", "50", "50.00", null, null],
    ["#,##0.00 [$UAH]", "50", "50.00", null, null],
    ['"US$"#,##0.00', "50", "50.00", null, null],
    ['"C$"#,##0.00', "50", "50.00", null, null],
    ["[$-409]General", "50", "50.00", null, null],
    ['#,##0.00 "Kč";-#,##0.00 "Kč"', "50", "50.00", null, null],
    ["0.00E+00", "50", "50.00", null, null],
    ["(0.00)", "0", "0.00", null, null],
    [";;;", "50", "50.00", null, null],
  ])("ENG-13@engine FR 7: %s with %s", (code, stored, value, sign, word) => {
    expect(shown(code, stored)).toEqual([value, sign, word]);
  });

  it("ENG-13@engine FR 7: the letters go out as the direction's dictionary finds them", () => {
    for (const [code, side] of [
      ['0.00 "DR."', "out"],
      ['0.00 "Cr"', "in"],
      ['0.00 "кредит"', "in"],
    ] as const) {
      expect(sideOfWord(signedAmount(code, new Decimal("5"))!.word!), code).toBe(side);
    }
  });

  it.each([
    ['0.00 "d"'],
    ['0.00 "c"'],
    ['0.00 "db"'],
    ['0.00 "д"'],
    ['0.00 "к"'],
    ['0.00 "дт"'],
    ['0.00 "кт"'],
    ['0.00 "Refund"'],
    ['0.00 "DR CR"'],
    ['0.00 "▲"'],
    ["<0.00>"],
    ['"1"0.00'],
    ["0.00 )"],
    ["-(0.00)"],
    ["000-000"],
    ['"-"'],
    ['0.00 "DR'],
    ["0.00\\"],
    ["[Purple]0.00"],
    ["[<100]0.00"],
    ["[h]:mm"],
    ["0;0;0;@;0"],
    ['#,##0".-"'],
    ['#,##0",-"'],
    ["#,##0.-"],
    ['#,##0"/-"'],
    ["[>=100]0.00;-0.00;0.00"],
  ])("ENG-13@engine edge case 7: %s cannot be told, so the direction is open", (code) => {
    const found = column([code], ["500"]);
    expect(found.state).toBe("open");
  });

  it("ENG-13@engine FR 7: a stored minus that a turning format does not tell from a plus leaves the column open", () => {
    for (const code of ["-0.00;0.00", "(0.00)", "-0.00"]) {
      expect(
        signedColumn(
          ["50", "-20"].map((text) => ({ text, kind: CELL_KINDS.number, style: 0 })),
          [{ code, shows: null }],
        ),
        code,
      ).toMatchObject({ state: "open", rows: [1] });
    }
    expect(shown("-0.00;-0.00", "-50")).toEqual(["-50.00", "minus", null]);
  });

  it("ENG-13@engine FR 7: the «S/» of the sol is a currency sign, no «Soll»", () => {
    for (const code of ['"S/" #,##0.00', '"S/." #,##0.00', "[$S/-280A] #,##0.00"]) {
      expect(shown(code, "50"), code).toEqual(["50.00", null, null]);
    }
    expect(shown('"S/"-#,##0.00', "50")).toEqual(["-50.00", "minus", null]);
    expect(signedAmount('0.00 "S/H"', new Decimal("50"))).toBeNull();
  });

  it("ENG-13@engine FR 7: a minus without a sign of its own is not read where another section turns", () => {
    expect(signedAmount("[>=100]-0.00;0.00", new Decimal("-20"))).toBeNull();
    expect(shown("[<0]-0.00;0.00", "-20")).toEqual(["-20.00", "minus", null]);
  });

  it("ENG-13@engine FR 7: a turning style beside a style that shows no minus leaves the column open", () => {
    expect(column(["(0.00)", "0.00;0.00"], ["50", "-20"])).toMatchObject({ state: "open", rows: [1] });
    expect(column(["(0.00)", "0.00"], ["50", "-20"]).state).toBe("read");
  });

  it("ENG-13@engine edge case 7: an unknown code or a style out of range leaves the whole column open", () => {
    expect(column([null], ["5"]).state).toBe("open");
    expect(column(["0.00"], ["5", "6"])).toMatchObject({ state: "open", rows: [1] });
  });

  it("ENG-13@engine FR 7: a book without styles reads plainly, and cells of other kinds are not signed", () => {
    expect(signedColumn([{ text: "5", kind: CELL_KINDS.number, style: 0 }], [])).toMatchObject({
      state: "read",
      marked: false,
    });
    expect(signedColumn([{ text: "-5,00", kind: CELL_KINDS.text, style: 0 }], [])).toMatchObject({
      cells: [null],
    });
  });
});
