import { describe, expect, it } from "vitest";
import { linesOf, splitByDelimiter, type Line, type Records } from "./records.ts";

/** The reading of a text by one delimiter; a `sep=` line stays the first record. */
function read(text: string, delimiter = ";"): Records {
  const lines = linesOf(text);
  const found =
    typeof lines === "string" ? lines : splitByDelimiter(text, lines, delimiter, text.startsWith("sep="));
  if (typeof found === "string") throw new Error(`refused: ${found}`);
  return found;
}
const cells = (text: string) => read(text).records.map((record) => record.cells);
const marked = ({ records }: Records) =>
  records.flatMap((record) => record.marks.map((mark) => [record.line, mark]));

const DAY = (i: number) => `${String((i % 28) + 1).padStart(2, "0")}.03.2026`;
const operations = (count: number) =>
  Array.from({ length: count }, (_, i) => `${DAY(i)};Shop ${i};-${i + 1},50`);
const HEADER = "Date;Payee;Amount";
/** Five undamaged rows in the order of the header. */
const wholeRows = (header: string) =>
  operations(5).map((row) => {
    const [date, payee, amount] = row.split(";");
    return header === HEADER ? row : [date, amount, payee].join(";");
  });

describe("ENG-02@engine FR 3: quoted fields", () => {
  it("ENG-02@engine AC 3: a quoted description with a line break and a comma is one operation", () => {
    const text =
      'Date,Description,Amount\r\n2026-03-01,"Rent, March\r\nflat ""B""",-500.00\r\n2026-03-02,Coffee,-4.50\r\n';
    const { records } = read(text, ",");
    expect(records).toHaveLength(3);
    expect(records[1]).toEqual({
      cells: ["2026-03-01", 'Rent, March\r\nflat "B"', "-500.00"],
      line: 2,
      lines: 2,
      marks: [],
    });
    expect(records[2]!.line).toBe(4);
  });

  it.each([
    ["a date", `"Trip\n04.03.2026, Kyiv"`, "Trip\n04.03.2026, Kyiv"],
    ["a time", `"Trip\n12:30, Kyiv"`, "Trip\n12:30, Kyiv"],
    ["a date in the middle", `"Trip\n04.03.2026, Kyiv\nthanks"`, "Trip\n04.03.2026, Kyiv\nthanks"],
  ])("ENG-02@engine AC 3: a line of a quoted description may start with %s", (_, written, payee) => {
    const row = (day: number, cell: string) => `${DAY(day)},${cell},-5.00`;
    const text = ["Date,Payee,Amount", row(0, "Shop"), row(1, "Cafe"), row(2, written), row(3, "Gym")];
    const { records } = read(text.join("\n"), ",");
    expect(records).toHaveLength(5);
    // The mark stays: the line may be a record all the same.
    expect(records[3]).toMatchObject({ cells: [DAY(2), payee, "-5.00"], marks: ["doubtful-quote"] });
    expect(records[4]).toMatchObject({ cells: [DAY(3), "Gym", "-5.00"], marks: [] });
  });

  it.each([
    ["a date", "Trip\n04.03.2026, Kyiv"],
    ["a time", "Trip\n12:30, Kyiv"],
    ["a date in the middle", "Rent, March\n04.03.2026, Kyiv\nthanks"],
  ])("ENG-02@engine AC 3: the description is the last column and a line of it starts with %s", (_, payee) => {
    const text = [
      "Date,Amount,Payee",
      `${DAY(0)},-1.00,Shop`,
      `${DAY(1)},-9.00,"${payee}"`,
      `${DAY(2)},-2.00,Gym`,
    ];
    const { records } = read(text.join("\n"), ",");
    expect(records).toHaveLength(4);
    expect(records[2]).toMatchObject({ cells: [DAY(1), "-9.00", payee], marks: ["doubtful-quote"] });
  });

  it.each(["\n", "\r\n", "\r"])("ENG-02@engine FR 3: a break %j inside quotes stays in the cell", (end) => {
    const text = [`a;"x${end}y";1`, "b;z;2"].join(end);
    expect(cells(text)).toEqual([
      ["a", `x${end}y`, "1"],
      ["b", "z", "2"],
    ]);
  });

  it("ENG-02@engine FR 3: a quote inside an unquoted field is text; an invisible mark before a quote is not", () => {
    expect(cells('a;12" pipe;1\n\u200e"b;c";d;2')).toEqual([
      ["a", '12" pipe', "1"],
      ["b;c", "d", "2"],
    ]);
    expect(cells('a;"";""""')).toEqual([["a", "", '"']]);
  });

  const thirty = (stray: (lines: string[]) => void) => {
    const lines = operations(30);
    stray(lines);
    return read([HEADER, ...lines].join("\n"));
  };

  it.each([
    ["no quote after it", (lines: string[]) => (lines[9] = `${DAY(9)};"Shop 9;-10,50`)],
    [
      "a later quoted field",
      (lines: string[]) => {
        lines[9] = `${DAY(9)};"Shop 9;-10,50`;
        lines[20] = `${DAY(20)};"Shop; 20";-21,50`;
      },
    ],
    [
      "the next line quoted",
      (lines: string[]) => {
        lines[9] = `${DAY(9)};"Shop 9;-10,50`;
        lines[10] = `${DAY(10)};"Shop 10";-11,50`;
      },
    ],
    [
      "a later quote at a line end",
      (lines: string[]) => {
        lines[9] = `${DAY(9)};"Shop 9;-10,50`;
        lines[20] = `${DAY(20)};Pipe 12";-21,50;12"`;
      },
    ],
  ])("ENG-02@engine edge case 6: an unclosed quote, %s, marks only its line", (_, stray) => {
    const candidate = thirty(stray);
    expect(candidate.records).toHaveLength(31);
    expect(marked(candidate)).toEqual([[11, "stray-quote"]]);
    expect(candidate.records[10]!.cells).toEqual([DAY(9), '"Shop 9', "-10,50"]);
    expect(candidate.records[11]!.cells[2]).toBe("-11,50");
  });

  it("ENG-02@engine FR 3: swallowed lines with dates above, or unquoted delimiters, are read too", () => {
    const text = [HEADER, `${DAY(1)};"Shop;-1,00`, ";Bakery;-4,20", `${DAY(2)};"Cafe";-2,00`].join("\n");
    expect(read(text).records).toHaveLength(4);
    const loose = [HEADER, `${DAY(1)};"Shop;-1,00`, `${DAY(2)};a;b;-2,00`, `${DAY(3)};"Cafe";-3,00`];
    expect(read(loose.join("\n")).records).toHaveLength(4);
  });

  it("ENG-02@engine FR 3: a long description stays one record, with a mark when a line looks like a start", () => {
    const text = [HEADER, ...operations(5), `${DAY(5)};"Invoice\nfor; two; things\nthanks";-9,00`].join("\n");
    const candidate = read(text);
    expect(candidate.records).toHaveLength(7);
    expect(candidate.records[6]).toMatchObject({ lines: 3, marks: ["doubtful-quote"] });
  });
});

describe("ENG-02@engine FR 3: what a quote may have swallowed is never silent", () => {
  it("ENG-02@engine FR 3: a swallowed line of another width with a date or a figure leaves a mark", () => {
    const text = [HEADER, ...operations(5), `;"Stray;-1,00`, `x;${DAY(6)};Shop;-7,00`, `;"Cafe";-2,00;;`];
    const { records } = read(text.join("\n"));
    expect(records.slice(6).some((r) => r.marks.length > 0)).toBe(true);
    expect(records.slice(6).every((r) => r.lines === 1 || r.marks.length > 0)).toBe(true);
  });

  it("ENG-02@engine FR 3: a description holding a line that starts with a date leaves no unmarked operation", () => {
    const text = [HEADER, ...operations(5), `${DAY(5)};"Booking`, `${DAY(6)};Hotel;-12,50`, `end";-5,00`];
    const { records } = read(text.join("\n"));
    expect(records.slice(6).map((r) => r.marks)).toEqual([
      ["stray-quote"],
      ["doubtful-quote"],
      ["doubtful-quote"],
    ]);
  });
});

describe("ENG-02@engine FR 3: two operations joined by a stray quote are never one unmarked record", () => {
  const orders = ["DTA", "DAT", "TDA", "TAD", "ADT", "ATD"];
  const row = (order: string, i: number, payee: string) => {
    const cells: Record<string, string> = { D: DAY(i), T: payee, A: `-${i + 1},50`, C: "UAH", B: "1000,00" };
    return [...order].map((name) => cells[name]!);
  };

  it.each(
    orders.flatMap((order) =>
      ["", "C", "CB"].flatMap((above) => [0, 1, 2].map((at) => [order, above, at] as const)),
    ),
  )(
    "ENG-02@engine edge case 6: columns %s, the table above has also %j, the quote opens cell %i",
    (order, above, at) => {
      const wide = Array.from({ length: 9 }, (_, i) => row(`${order}${above}`, i, `Shop ${i}`).join(";"));
      const first = row(order, 9, "Cafe");
      first[at] = `"${first[at]}`;
      const second = row(order, 10, 'Pipe 12"');
      const { records } = read([...wide, first.join(";"), second.join(";")].join("\n"));
      const joined = records.filter((r) => r.cells.join(";").includes("-10,50") && r.lines > 1);
      expect(joined.filter((r) => r.marks.length === 0)).toEqual([]);
      expect(records.flatMap((r) => r.cells).join(";")).toContain("-11,50");
    },
  );

  it("ENG-02@engine edge case 6: the amounts have a unit no figure has", () => {
    const wide = Array.from({ length: 9 }, (_, i) => `Shop ${i};${DAY(i)};5,00 грн.`);
    const narrow = [`Cafe;${DAY(1)};"6,00 грн.;UAH;1`, `Pipe 12";${DAY(2)};7,00 грн.;UAH;1`];
    const joined = read([...wide, ...narrow].join("\n")).records.filter((r) => r.lines > 1);
    expect(joined.every((r) => r.marks.length > 0)).toBe(true);
  });

  it.each([
    ["a date that holds the delimiter", ",", (i: number) => `"Mar ${i}, 2026"`, (i: number) => `-${i}.50`],
    ["amounts like -.50", ";", (i: number) => DAY(i), (i: number) => `-.${i + 10}`],
    ["amounts like R$ 5,00", ";", (i: number) => DAY(i), (i: number) => `R$ ${i},00`],
    ["amounts like грн 5,00", ";", (i: number) => DAY(i), (i: number) => `грн ${i},00`],
    ["a date without a year", ";", (i: number) => `0${i}/03`, (i: number) => `-${i},50`],
    ["a date in a form not known here", ";", (i: number) => `Mon 0${i}.03.2026`, (i: number) => `-${i},50`],
  ])("ENG-02@engine edge case 6: the quote opens the last cell, %s", (_, delimiter, date, amount) => {
    const row = (i: number, payee: string, open = "") =>
      [payee, date(i), `${open}${amount(i)}`].join(delimiter);
    const text = [row(1, "Shop"), row(2, "Bar"), row(3, "Cafe", '"'), row(4, 'Pipe 12"'), row(5, "Gym")];
    const { records } = read(text.join("\n"), delimiter);
    const holding = records.filter((r) => r.cells.join(" ").includes("Cafe"));
    expect(holding.every((r) => r.marks.length > 0)).toBe(true);
  });

  const WIDE = [1, 2, 3, 4, 5].map((i) => `r${i},${DAY(i)},Shop,-${i}.00,9.00`);
  it.each([
    [
      "known dates, the next description has a break",
      ["-1.00,Bar,04.02.2026", '-.88,Nine,"05.02.2026', '-.47","Ten, Kyiv', 'thanks",13.03.2026'],
    ],
    [
      "a date that holds the delimiter, under a wider table",
      ['Cafe,"Mar 2, 2026","-.50', 'Pipe 12","Mar 3, 2026",-.60'],
    ],
    [
      "unknown dates under a wider table, beside a whole row",
      ["Bar,Mon 01.03.2026,-.40", 'Cafe,Mon 02.03.2026,"-.50', 'Pipe 12",Mon 03.03.2026,-.60'],
    ],
  ])("ENG-02@engine edge case 6: two operations are not joined without a mark, %s", (_, rows) => {
    const { records } = read([...WIDE, ...rows].join("\n"), ",");
    expect(records.at(-1)!.lines).toBeGreaterThan(1);
    expect(records.at(-1)!.marks).toEqual(["doubtful-quote"]);
  });

  it("ENG-02@engine edge case 6: rows with dates without a year are not swallowed", () => {
    const rows = ["05/03;Shop;-1,00", '06/03;"Cafe;-2,00', "07/03;Bar;-3,00", '08/03;Pipe 12";-4,00'];
    expect(read(rows.join("\n")).records.map((r) => r.lines)).toEqual([1, 1, 1, 1]);
  });

  it("ENG-02@engine FR 3: a description with a break between two date columns has no mark", () => {
    const text = operations(5).map((line, i) => `${line};${DAY(i)}`);
    const { records } = read([...text, `${DAY(5)};"Rent\nflat 5; Kyiv";-5,00;${DAY(6)}`].join("\n"));
    expect(records[5]).toMatchObject({ lines: 2, marks: [] });
  });

  it("ENG-02@engine FR 3: the last line of a description with as many cells as a row is not cut from it", () => {
    const text = [HEADER, ...operations(5), `${DAY(5)};"Rent\n;5;flat";-5,00`].join("\n");
    expect(read(text).records[6]!.cells).toEqual([DAY(5), "Rent\n;5;flat", "-5,00"]);
  });
});

describe("ENG-02@engine FR 3: hostile and unusual files", () => {
  it.each([
    ["20260301", (i: number) => `202603${String(i + 1).padStart(2, "0")}`],
    ["01032026", (i: number) => `${String(i + 1).padStart(2, "0")}032026`],
    ["Mar 1, 2026", (i: number) => `Mar ${i + 1}, 2026`],
  ])("ENG-02@engine edge case 6: dates like %s: a stray quote swallows no operation", (_, date) => {
    const lines = Array.from({ length: 30 }, (__, i) => `${date(i)};Shop ${i};-${i + 1},50`);
    lines[9] = `${date(9)};"Shop 9;-10,50`;
    lines[20] = `${date(20)};"Shop; 20";-21,50`;
    const reading = read([HEADER, ...lines].join("\n"));
    expect(reading.records).toHaveLength(31);
    expect(marked(reading)).toEqual([[11, "stray-quote"]]);
  });

  it("ENG-02@engine FR 3: a line of a description is marked when its last line opens another quoted field", () => {
    const usual = Array.from({ length: 5 }, (_, i) => `${DAY(i)};Shop;n;-1,00`);
    const text = [...usual, `${DAY(5)};"Booking`, `${DAY(6)};Hotel;n;-12,50`, `end";"next`, `more";-5,00`];
    const reading = read(text.join("\n"));
    expect(reading.records[6]).toMatchObject({
      cells: [DAY(6), "Hotel", "n", "-12,50"],
      marks: ["doubtful-quote"],
    });
    expect(reading.records.slice(5).every((r) => r.marks.length > 0)).toBe(true);
  });

  it.each([";", ",", "\t"])(
    "ENG-02@engine FR 3: a missing closing quote merges no operation of a fully quoted file, delimiter %j",
    (delimiter) => {
      const rows = Array.from({ length: 12 }, (_, i) => [DAY(i), `Shop ${i}`, `-${i + 1},50`]);
      rows[3]![1] = "Two\nlines";
      const lines = rows.map((row) => row.map((cell) => `"${cell}"`).join(delimiter));
      lines[2] = lines[2]!.slice(0, -1);
      const reading = read(lines.join("\n"), delimiter);
      expect(reading.records).toHaveLength(12);
      expect(reading.records[3]!.cells).toEqual(rows[3]);
      expect(marked(reading)).toContainEqual([3, "stray-quote"]);
    },
  );

  it("ENG-02@engine FR 3: the same with a number before the date leaves a mark", () => {
    const rows = Array.from({ length: 12 }, (_, i) => [`N${i}`, DAY(i), `Shop ${i}`, `-${i + 1},50`]);
    rows[3]![2] = "Two\nlines";
    const lines = rows.map((row) => row.map((cell) => `"${cell}"`).join(";"));
    lines[2] = lines[2]!.slice(0, -1);
    const reading = read(lines.join("\n"));
    expect(reading.records.find((r) => r.line === 3)!.marks.length).toBeGreaterThan(0);
  });

  it("ENG-02@engine FR 3: many stray quotes before one long line cost one look at it", () => {
    const text = `${DAY(0)};"x\n`.repeat(20_000) + `${DAY(1)};a"${"b".repeat(1_000_000)}";1`;
    const from = performance.now();
    expect(read(text).records).toHaveLength(20_001);
    expect(performance.now() - from).toBeLessThan(10_000);
  });
});

describe("ENG-02@engine FR 3: two rows joined, or a row made of a description, carry a mark", () => {
  it.each([
    ["a number column first", `11;${DAY(11)};"Shop;-11,50`, `12;${DAY(12)};Pipe 12";-12,50`],
    ["the date only above", `;;"Shop;-11,50`, `;;Pipe 12";-12,50`],
  ])("ENG-02@engine edge case 6: a stray quote closed by an inch mark, %s", (_, stray, inch) => {
    const lines = operations(10).map((line, i) => `${i + 1};${line}`);
    const { records } = read(
      ["No;Date;Payee;Amount", ...lines, stray, inch, `13;${DAY(13)};Gym;-1,00`].join("\n"),
    );
    const joined = records.filter((r) => r.lines > 1);
    expect(joined.map((r) => r.marks)).toEqual([["doubtful-quote"]]);
    expect(records.at(-1)).toMatchObject({ cells: ["13", DAY(13), "Gym", "-1,00"], marks: [] });
  });

  it("ENG-02@engine FR 3: a break and a delimiter in a description alone leave no mark", () => {
    const text = [HEADER, ...operations(5), `${DAY(5)};"Rent\nMarch; flat";-9,00`].join("\n");
    expect(read(text).records[6]).toMatchObject({ lines: 2, marks: [] });
  });

  it("ENG-02@engine FR 3: a row inside a description is marked when a second long field follows it", () => {
    const text = [
      `${HEADER};Note`,
      ...operations(5).map((line) => `${line};n`),
      `${DAY(5)};"Booking`,
      `${DAY(6)};Hotel;-12,50;n`,
      `end";-5,00;"note`,
      `more"`,
    ].join("\n");
    const { records } = read(text);
    expect(records.slice(6).map((r) => r.marks)).toEqual([
      ["stray-quote"],
      ["doubtful-quote"],
      ["doubtful-quote"],
    ]);
  });

  it("ENG-02@engine FR 3: many stray quotes before one long line are read in linear time", () => {
    const strays = `${DAY(0)};"Shop;-1,00\n`.repeat(20_000);
    const { records } = read(`${strays}${DAY(1)};a";${"z".repeat(4_000_000)}" ;5`);
    expect(records).toHaveLength(20_001);
  }, 20_000);
});

describe("ENG-02@engine FR 3: a quoted field that lost one of its quotes", () => {
  const inside = [`${DAY(6)};Hotel;-12,50`, `${DAY(7)};Hotel;-13,50`];

  it.each([
    ["the closing one", '"Booking', "end"],
    ["the opening one", "Booking", 'end"'],
  ])(
    "ENG-02@engine FR 3: %s: the rows from its text and its pieces are all marked, the rows after it are not",
    (_, opened, closed) => {
      const text = [
        HEADER,
        ...operations(5),
        `${DAY(5)};${opened}`,
        ...inside,
        `${closed};-5,00`,
        ...operations(3),
      ];
      const { records } = read(text.join("\n"));
      const marked = records.map((r) => r.marks.length > 0);
      // Rows above the field may be marked too: where it starts is not always known.
      expect(marked.slice(6)).toEqual([true, true, true, true, false, false, false]);
    },
  );

  it.each([
    [
      "description first, the opening one",
      "Payee;Date;Amount",
      ["Booking", `Hotel;${DAY(6)};-12,50`, `end";${DAY(5)};-5,00`],
    ],
    [
      "description first, the closing one",
      "Payee;Date;Amount",
      [`"Booking`, `Hotel;${DAY(6)};-12,50`, `end;${DAY(5)};-5,00`],
    ],
    [
      "description last, the opening one",
      "Date;Amount;Payee",
      [`${DAY(5)};-5,00;Booking`, `${DAY(6)};-12,50;Hotel"`],
    ],
    [
      "description last, the closing one",
      "Date;Amount;Payee",
      [`${DAY(5)};-5,00;"Booking`, `${DAY(6)};-12,50;Hotel`, "ref 1", `${DAY(7)};-13,50;Hotel`],
    ],
    ["its last line like a row, the opening one", HEADER, [`${DAY(5)};Booking`, `${DAY(6)};Hotel";-5,00`]],
    ["its last line like a row, the closing one", HEADER, [`${DAY(5)};"Booking`, `${DAY(6)};Hotel;-5,00`]],
    [
      "a plain line before the row, the closing one",
      HEADER,
      [`${DAY(5)};"Booking`, "ref 1", `${DAY(6)};Hotel;-12,50`, "end;-5,00"],
    ],
    [
      "a plain line after the row, the opening one",
      HEADER,
      [`${DAY(5)};Booking`, `${DAY(6)};Hotel;-12,50`, "ref 1", `${DAY(7)};Hotel;-13,50`, `end";-5,00`],
    ],
  ])("ENG-02@engine FR 3: no row from the text is an unmarked operation: %s", (_, header, field) => {
    const order = header.split(";");
    const rows = Array.from({ length: 5 }, (__, i) => {
      const row: Record<string, string> = { Date: DAY(i), Payee: `Shop ${i}`, Amount: `-${i + 1},50` };
      return order.map((name) => row[name]).join(";");
    });
    const { records } = read([header, ...rows, ...field].join("\n"));
    expect(records).toHaveLength(6 + field.length);
    const unmarked = records.slice(6).filter((r) => r.cells.length === 3 && r.marks.length === 0);
    expect(unmarked).toEqual([]);
  });

  it.each([
    ["two fields one after another", [`${DAY(7)};"Rent`, `${DAY(8)};Flat;-6,00`]],
    ["a word in quotes on a later line", [`${DAY(7)};""Cafe"" bar;-1,00`, "end;-6,00"]],
  ])("ENG-02@engine FR 3: a lost closing quote before another stray quote keeps its marks: %s", (_, rest) => {
    const field = [`${DAY(5)};"Booking`, `${DAY(6)};Hotel;-5,00`];
    const { records } = read([HEADER, ...operations(5), ...field, ...rest].join("\n"));
    expect(records[7]!.cells).toEqual([DAY(6), "Hotel", "-5,00"]);
    expect(records.slice(6).filter((r) => r.marks.length === 0)).toEqual([]);
  });

  it.each([
    ["last", "Date;Amount;Payee", `${DAY(5)};-5,00;"Booking; Kyiv`, `${DAY(6)};-12,50;Hotel`],
    ["in the middle", HEADER, `${DAY(5)};"Booking; Kyiv`, `${DAY(6)};Hotel;-5,00`],
  ])(
    "ENG-02@engine FR 3: a cut description with a delimiter in its first line, %s",
    (_, header, open, row) => {
      const { records } = read([header, ...wholeRows(header), open, row].join("\n"));
      expect(records.map((r) => r.marks)).toEqual([
        [],
        [],
        [],
        [],
        [],
        [],
        ["stray-quote"],
        ["doubtful-quote"],
      ]);
    },
  );

  it("ENG-02@engine FR 3: a wide first row is not read again for every closing quote", () => {
    const wide = `${DAY(1)};-1,00;${Array(510).fill("1 234 567 890 123 456 789 012 345 678 901 234 567 890x").join(";")}`;
    const started = performance.now();
    const { records } = read([wide, ...Array<string>(50_000).fill('x"')].join("\n"));
    expect(records).toHaveLength(50_001);
    expect(performance.now() - started).toBeLessThan(5_000);
  }, 120_000);

  it.each([
    ["before a closing quote nothing opens", 'Pipe 12"', 5, 25],
    ["after an opening quote nothing closes", '"Pipe', 25, 45],
  ])("ENG-02@engine FR 3: 20 records are marked %s in the last column", (_, payee, from, to) => {
    const rows = Array.from({ length: 50 }, (__, i) => `${DAY(i % 28)};-${i + 1},50;Shop ${i}`);
    rows[25] = `${DAY(25)};-26,50;${payee}`;
    const { records } = read(rows.join("\n"));
    const marked = records.flatMap((r, i) => (r.marks.length > 0 ? [i] : []));
    expect([marked[0], marked.at(-1), marked.length]).toEqual([from, to, 21]);
  });

  it("ENG-02@engine FR 3, edge case 6: the last quotes of a file end a word in quotes, and the reading ends", () => {
    const field = [`${DAY(5)};""Rose"" hotel`, `${DAY(6)};Booking;-12,50`, 'cafe ""Lily""";-5,00'];
    const { records } = read([HEADER, ...operations(5), ...field].join("\n"));
    expect(records.slice(1, 6).map((r) => r.marks)).toEqual([[], [], [], [], []]);
    expect(records.slice(6).map((r) => r.marks)).toEqual([
      ["stray-quote"],
      ["doubtful-quote"],
      ["doubtful-quote"],
    ]);
  });

  describe("most descriptions have a line with a delimiter, so the rows are not the most frequent lines", () => {
    const rows = Array.from(
      { length: 8 },
      (_, i) => `"Shop ${i}\nKyiv; Ukraine\nflat; 5";${DAY(i)};-${i + 1},50`,
    );
    const file = (...field: string[]) => read(["Payee;Date;Amount", ...rows, ...field].join("\n"));

    it("ENG-02@engine AC 3: an undamaged file has no marks", () => {
      const reading = file();
      expect(reading.records).toHaveLength(9);
      expect(marked(reading)).toEqual([]);
    });

    it.each([
      ["the opening one", ["Booking", `Hotel;${DAY(9)};-12,50`, `end";${DAY(8)};-5,00`]],
      ["the closing one", ['"Booking', `Hotel;${DAY(9)};-12,50`, `end;${DAY(8)};-5,00`]],
    ])("ENG-02@engine FR 3: a lost quote, %s: no row from the text is an unmarked operation", (_, field) => {
      const { records } = file(...field);
      expect(records.slice(9).flatMap((r) => r.cells)).toContain("-12,50");
      expect(records.slice(9).filter((r) => r.cells.length === 3 && r.marks.length === 0)).toEqual([]);
    });
  });

  describe("rows with fewer cells than most: an unclosed quote swallows none of them", () => {
    const wide = Array.from({ length: 9 }, (_, i) => `${DAY(i)};A${i};-1,00;UAH;5`);
    const expectApart = (rows: readonly string[]) => {
      const { records } = read([...wide, ...rows].join("\n"));
      expect(records.map((r) => r.cells.join(";"))).toEqual([...wide, ...rows]);
      expect(records[9]!.marks).toEqual(["stray-quote"]);
    };

    it.each([
      ["several rows", [`${DAY(1)};Shop;-6,00`, `${DAY(2)};Pipe 12";-7,00`]],
      ["one row", [`${DAY(2)};Pipe 12";-7,00`]],
    ])("ENG-02@engine FR 3: before a quote that ends a cell, %s", (_, rows) => {
      expectApart([`${DAY(0)};"Cafe;-5,00`, ...rows, `${DAY(3)};Gym;-8,00`]);
    });

    it.each([
      ["several rows", [`${DAY(1)};-6,00;Shop`, `${DAY(2)};-7,00;Pipe 12"`]],
      ["one row", [`${DAY(2)};-7,00;Pipe 12"`]],
    ])("ENG-02@engine FR 3: the amount stands before the description, %s", (_, rows) => {
      expectApart([`${DAY(0)};-5,00;"Cafe`, ...rows]);
    });
  });

  it("ENG-02@engine FR 3: an inch mark in a file with a title line leaves no mark", () => {
    const text = ["Statement", HEADER, ...operations(3), `${DAY(3)};Pipe 12";-4,50`, ...operations(3)];
    expect(marked(read(text.join("\n")))).toEqual([]);
  });

  it("ENG-02@engine FR 3: a description with a break and delimiters on both its lines has no mark", () => {
    const text = [HEADER, ...operations(5), `${DAY(5)};"Rent; a\nMarch; flat";-9,00`].join("\n");
    expect(read(text).records[6]).toMatchObject({ lines: 2, marks: [] });
  });

  it("ENG-02@engine FR 3: many two-line fields with no delimiter near are read in linear time", () => {
    expect(read(`${operations(5).join("\n")}\n${'"a\nb"\n'.repeat(90_000)}`).records).toHaveLength(90_005);
  }, 20_000);
});

describe("ENG-02@engine FR 3: the search inside a quoted field stops at its end", () => {
  it("ENG-02@engine FR 3: many two-line fields before a long text with no delimiter are read in linear time", () => {
    // The low byte of U+043B is that of ";": a search passes such a text slowly.
    const text = `${'"a\nb"\n'.repeat(90_000)}${"\u043b".repeat(50_000)}`;
    const from = performance.now();
    expect(read(text).records).toHaveLength(90_001);
    expect(performance.now() - from).toBeLessThan(10_000);
  }, 120_000);
});

/** A small seeded generator: the same files on every run. */
function random(seed: number) {
  return (below: number): number => {
    seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
    return (seed >>> 8) % below;
  };
}

describe("ENG-02@engine FR 3: round trip", () => {
  it("ENG-02@engine FR 3: cells with delimiters, quotes and breaks are written and read back equal", () => {
    const next = random(7);
    const pieces = ["a", "b", " ", ",", ";", "\t", "|", ":", '"', "\n", "\r\n", "\r", "ї"];
    for (let round = 0; round < 300; round++) {
      const delimiter = [",", ";", "\t", "|", ":"][next(5)]!;
      const width = 2 + next(4);
      const rows = Array.from({ length: 1 + next(6) }, () =>
        Array.from({ length: width }, () =>
          Array.from({ length: next(8) }, () => pieces[next(pieces.length)]!).join(""),
        ),
      );
      const write = (cell: string) =>
        /["\r\n \t]|[,;|:]/.test(cell) ? `"${cell.replaceAll('"', '""')}"` : cell;
      const end = ["\n", "\r\n"][next(2)]!;
      const text = `sep=${delimiter}${end}${rows.map((r) => r.map(write).join(delimiter) + end).join("")}`;
      const candidate = read(text, delimiter);
      expect(candidate.records.slice(1).map((r) => r.cells)).toEqual(rows);
    }
  });
});

describe("ENG-02@engine FR 3: random quotes", () => {
  it("ENG-02@engine FR 3: every text made mostly of quotes is read to its end", () => {
    const next = random(11);
    const pieces = ['"', '""', '"""', ";", "\n", "a", " ", "01.03.2026;", ";-1,50", "\u200e"];
    for (let round = 0; round < 20_000; round++) {
      const text = Array.from({ length: next(24) }, () => pieces[next(pieces.length)]!).join("");
      const lines = linesOf(text);
      const { records } = read(text);
      // Every line belongs to exactly one record.
      expect(records.reduce((sum, r) => sum + r.lines, 0)).toBe(lines.length);
    }
  });
});

describe("ENG-01@engine FR 7: ceilings of one reading", () => {
  it("ENG-01@engine FR 7: exactly 100 000 rows are read", () => {
    expect(read("2026-03-01;a;1\n".repeat(100_000)).records).toHaveLength(100_000);
  });

  it("ENG-01@engine FR 7: a reading over a ceiling is a refusal, not a part of the file", () => {
    const refusal = (text: string) => splitByDelimiter(text, linesOf(text) as Line[], ";", false);
    expect(refusal("2026-03-01;a;1\n".repeat(100_001))).toBe("too-many-rows");
    expect(refusal("1;".repeat(600))).toBe("too-many-columns");
    expect(refusal(`${";".repeat(499)}\n`.repeat(20_001))).toBe("too-many-cells");
    expect(linesOf("\n".repeat(300_000))).toBe("too-many-rows");
    // Ten million cells: about a second alone, several on a loaded CI machine with coverage.
  }, 30_000);
});
