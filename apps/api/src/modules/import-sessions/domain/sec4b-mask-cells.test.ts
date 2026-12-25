import { describe, expect, it } from "vitest";
import { accountColumns, maskCells } from "./mask.ts";

/** Synthetic digits built at runtime; no real-looking literal sits in the source. */
const digits = (n: number) => Array.from({ length: n }, (_, i) => String((i * 7 + 3) % 10)).join("");
const grouped = (s: string, sep: string) => s.match(/.{1,4}/g)!.join(sep);
const column = (n: number, header: string | null, value: string) => ({
  column: n,
  header,
  role: { chosen: { value } },
});

describe("ENG-07@engine FR 6: security review — no account or card number leaves whole", () => {
  it.each([24, 26, 28])("ENG-07@engine FR 6: an account number of %i digits without a country code", (n) => {
    const number = digits(n);
    expect(maskCells([`Przelew ${number}`])).toEqual([`Przelew …${number.slice(-4)}`]);
    const spaced = `${number.slice(0, 2)} ${grouped(number.slice(2), " ")}`;
    expect(maskCells([spaced])).toEqual([`…${number.slice(-4)}`]);
  });

  it.each([".", "/", "\u2013", "   "])("ENG-07@engine FR 6: a card number parted by «%s»", (sep) => {
    expect(maskCells([grouped(digits(16), sep)])).toEqual([`…${digits(16).slice(-4)}`]);
  });

  it("ENG-07@engine FR 6: a column headed as an account is masked though its role is not «account»", () => {
    const columns = accountColumns([
      column(1, "Date", "date"),
      column(2, "Сума у валюті картки", "amount"),
      column(3, "Account number", "ignore"),
      column(4, "Counterparty account", "counterparty"),
      column(5, null, "account"),
      column(6, "Description", "description"),
    ]);
    expect([...columns]).toEqual([2, 3, 4]);
    expect(
      maskCells(["15.03.2026", "12345", digits(8), "12-3456-7", "１２３４５６７", "Synth 12345"], columns),
    ).toEqual(["15.03.2026", "12345", `…${digits(8).slice(-4)}`, "…4567", "…４５６７", "Synth 12345"]);
  });

  it("ENG-07@engine FR 6: dates with a time and sums stay as written", () => {
    const row = ["15.03.2026 10:11:12", "15.03.2026", "-1 234 567.89", "2026-03-15"];
    expect(maskCells(row)).toEqual(row);
  });
});
