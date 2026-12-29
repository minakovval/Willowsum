// ENG-08@engine AC 20: the guards that keep a column silent beside the sum. Every figure here is invented.
import { describe, expect, it } from "vitest";

import { columnsBesideSum, columnsPerAccount } from "./signs.ts";

const NONE: ReadonlySet<number> = new Set();
const beside = (
  header: string,
  lines: readonly string[],
  amount: Parameters<typeof columnsBesideSum>[3],
  read = NONE,
) =>
  columnsBesideSum(
    header.split(";"),
    lines.map((line) => line.split(";")),
    lines.map((_, at) => at),
    amount,
    read,
  );

describe("ENG-08@engine AC 20: what is left out of the look is no lost sum", () => {
  it("ENG-08@engine AC 20: columns that miss the sum in one row are not its parts", () => {
    const rows = ["-11.00;-10.00;", "-20.00;-20.00;", "-3.00;;-3.00", "104.00;100.00;4.00"];
    expect(beside("Amount;Cash;Card", rows, 0)).toEqual([1, 2]);
  });

  it("ENG-08@engine AC 20: one column equal to the sum is not taken for its parts", () => {
    expect(beside("Amount;Cash", ["-11.00;-11.00", "-20.00;-20.00", "4.00;4.00"], 0)).toEqual([1]);
  });

  it("ENG-08@engine AC 20: a balance beside a pair stays out whichever side is read as money in", () => {
    const rows = ["10.00;;990.00", ";30.00;1020.00", "40.00;;980.00"];
    expect(beside("Debit;Credit;Left", rows, { out: 0, in: 1 })).toEqual([]);
    expect(beside("Debit;Credit;Left", rows, { out: 1, in: 0 })).toEqual([]);
  });

  it("ENG-08@engine AC 20: a column with a name of its own is looked at though the reading took it for the balance", () => {
    const rows = ["01.05.2026;-10.00;-1.00", "02.05.2026;-20.00;-2.00", "03.05.2026;-30.00;-3.00"];
    expect(beside("Date;Cash;Card", rows, 1, new Set([2]))).toEqual([2]);
  });

  it("ENG-08@engine AC 20: a balance with one row left out of the file is still a balance", () => {
    const rows = ["-10.00;990.00", "-20.00;970.00", "-30.00;900.00", "-5.00;895.00", "-5.00;890.00"];
    expect(beside("Amount;Left", rows, 0)).toEqual([]);
  });

  it("ENG-08@engine AC 20: rows of a zero sum do not make a balance of the column with one sum", () => {
    const rows = ["-10.00;", ...Array.from({ length: 7 }, () => "0.00;"), "-20.00;-500.00"];
    expect(beside("Amount;Cash", rows, 0)).toEqual([1]);
  });

  it("ENG-08@engine AC 20: a whole number does not hide the sums with decimals of its column", () => {
    expect(beside("Amount;Cash", ["-10.00;", "-20.00;-500.00", "-30.00;-300", "4.00;"], 0)).toEqual([1]);
    expect(beside("Amount;Branch", ["-10.00;1", "-20.00;2", "-30.00;3"], 0)).toEqual([]);
  });

  it.each("Litres,Weight,Літри,Вага,Литры,Вес,Gewicht,Poids,Litros,Litri,Waga,Hmotnost".split(","))(
    "ENG-08@engine AC 20: a measure is no second sum — «%s»",
    (name) => {
      expect(beside(`Amount;${name}`, ["-10.00;10.50", "-20.00;1.50", "-30.00;2.25"], 0)).toEqual([]);
    },
  );

  it.each(["Weight loss", "Weight Watchers", "На вес золота", "Litre card", "Вага (UAH)"])(
    "ENG-08@engine AC 20: a word of a measure in a longer name hides no sum — «%s»",
    (name) => {
      const rows = ["-10.00;-1.50", "-20.00;", ";-2.25"];
      expect(beside(`Amount;${name}`, rows, 0)).toEqual([1]);
      expect(beside(`Cash;${name}`, rows, 0)).toEqual([1]);
    },
  );

  it.each(["Weight loss", "Weight", "Вага"])(
    "ENG-08@engine AC 20: a table with a column of sums per account still asks about «%s»",
    (name) => {
      const cells = ["01.05.2026;-10.00;", "02.05.2026;-20.00;-1.50", "03.05.2026;;-2.25"].map((line) =>
        line.split(";"),
      );
      expect(columnsPerAccount(["Date", "Cash", name], cells, [0, 1, 2])).toEqual([1, 2]);
    },
  );

  it.each(["Weight (kg)", "Вага, кг", "Litres"])(
    "ENG-08@engine AC 20: a measure with its unit is no second sum — «%s»",
    (name) => {
      expect(beside(`Amount;${name}`, ["-10.00;10.50", "-20.00;1.50", "-30.00;2.25"], 0)).toEqual([]);
    },
  );

  it("ENG-08@engine AC 20: a broken chain is no proof beside a sum under a name of its own", () => {
    const rows = ["-10.00;990.00", "-20.00;970.00", "-30.00;900.00", "-5.00;895.00", "-5.00;890.00"];
    expect(
      beside(
        "Date;Cash;Card",
        rows.map((row) => `01.05.2026;${row}`),
        1,
      ),
    ).toEqual([2]);
    expect(beside("Amount;Left", [...rows].reverse(), 0)).toEqual([]);
  });

  it("ENG-08@engine AC 20: one or two links that hold by chance do not make a balance", () => {
    expect(beside("Amount;Cash", ["-10.00;", "0.00;", "-5.00;-5.00"], 0)).toEqual([1]);
    const rows = ["-10.00;", "0.00;", "0.00;", "-5.00;-5.00", "-5.00;-10.00", "-7.00;-500.00"];
    expect(beside("Amount;Cash", rows, 0)).toEqual([1]);
  });

  it("ENG-08@engine AC 20: numbers mostly without decimals are codes", () => {
    expect(beside("Amount;Branch", ["-10.00;1", "-20.00;2", "-30.00;3.50"], 0)).toEqual([]);
  });

  it("ENG-08@engine AC 20: beside a sum under a name of its own a measure is asked about", () => {
    expect(beside("Date;Cash;Weight", ["01.05.2026;-10.00;-1.50", "02.05.2026;-20.00;-2.25"], 1)).toEqual([
      2,
    ]);
  });
});
