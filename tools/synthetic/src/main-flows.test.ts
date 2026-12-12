import { Decimal } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";
import { generateMainFlows, MAIN_FLOWS_ACCOUNTS, type MainFlowsFile } from "./main-flows/index.ts";

// G20 part 1 (docs/plans/release-main-flows.md): invented acceptance files of five shapes — account column,
// sheets (by account and by year), category breakdown, accounts as columns — with truth.json. Scenarios 1–2 of
// «Сценарії приймання» use them (IMP-15, IMP-08); Q-074 «а»: the repository holds invented files only.
// Each reader below is independent of the generator: it parses the bytes and compares them with the truth.

const dataset = generateMainFlows("willowsum");
const fileOf = (path: string) => {
  const f = dataset.files.find((x) => x.file.path === path)!;
  return { truth: f.file, bytes: f.bytes };
};
const sum = (values: readonly string[]) => values.reduce((s, v) => s.plus(new Decimal(v)), new Decimal("0")).toFixed(2);

function readCsv(bytes: Buffer): string[][] {
  const lines = bytes.toString("utf8").split("\n").filter((l) => l !== "");
  return lines.map((line) => {
    const fields: string[] = [];
    let i = 0;
    while (i <= line.length) {
      if (line[i] === '"') {
        let value = "";
        i++;
        for (;;) {
          const q = line.indexOf('"', i);
          if (line[q + 1] === '"') {
            value += `${line.slice(i, q)}"`;
            i = q + 2;
          } else {
            value += line.slice(i, q);
            i = q + 1;
            break;
          }
        }
        fields.push(value);
        i++;
      } else {
        const end = line.indexOf(",", i);
        fields.push(end === -1 ? line.slice(i) : line.slice(i, end));
        i = end === -1 ? line.length + 1 : end + 1;
      }
    }
    return fields;
  });
}

function unzip(bytes: Buffer): Map<string, string> {
  const entries = new Map<string, string>();
  let p = 0;
  while (bytes.readUInt32LE(p) === 0x04034b50) {
    const size = bytes.readUInt32LE(p + 18);
    const nameLength = bytes.readUInt16LE(p + 26);
    const start = p + 30 + nameLength + bytes.readUInt16LE(p + 28);
    entries.set(bytes.subarray(p + 30, p + 30 + nameLength).toString("utf8"), bytes.subarray(start, start + size).toString("utf8"));
    p = start + size;
  }
  return entries;
}

const fromSerial = (serial: string) => new Date(Date.UTC(1899, 11, 30) + Number(serial) * 86_400_000).toISOString().slice(0, 10);

/** Sheets in workbook order: name and rows (header excluded) of [date, description, amount]. */
function readWorkbook(bytes: Buffer): { name: string; header: string[]; rows: string[][] }[] {
  const zip = unzip(bytes);
  const names = [...zip.get("xl/workbook.xml")!.matchAll(/<sheet name="([^"]*)" sheetId="(\d+)"/g)];
  return names.map((m) => {
    const sheet = zip.get(`xl/worksheets/sheet${m[2]}.xml`)!;
    const rows = [...sheet.matchAll(/<row r="\d+">(.*?)<\/row>/g)].map((r) =>
      [...r[1]!.matchAll(/<c r="[A-Z]+\d+"(?: s="(\d+)")?(?: t="inlineStr")?>(?:<is><t[^>]*>(.*?)<\/t><\/is>|<v>(.*?)<\/v>)<\/c>/g)].map((c) =>
        c[1] === "1" ? fromSerial(c[3]!) : (c[2] ?? c[3]!),
      ),
    );
    return { name: m[1]!, header: rows[0]!, rows: rows.slice(1) };
  });
}

describe("G20 part 1: deterministic generator", () => {
  it("G20 data: the same seed gives the same bytes and truth, another seed does not", () => {
    const again = generateMainFlows("willowsum");
    expect(again.truth).toEqual(dataset.truth);
    again.files.forEach((f, i) => expect(f.bytes.equals(dataset.files[i]!.bytes)).toBe(true));
    const other = generateMainFlows("another-seed");
    expect(other.files.some((f, i) => !f.bytes.equals(dataset.files[i]!.bytes))).toBe(true);
  });

  it("G20 data: five files, one per shape, with unique paths and fictional names only", () => {
    expect(dataset.files.map((f) => f.file.shape)).toEqual(["account-column", "sheets-account", "sheets-year", "category", "accounts-wide"]);
    expect(new Set(dataset.files.map((f) => f.file.path)).size).toBe(5);
    expect(dataset.truth.synthetic).toBe(true);
    for (const a of MAIN_FLOWS_ACCOUNTS) expect(a.name.startsWith("Synthetic ")).toBe(true);
    for (const f of dataset.files)
      for (const t of f.file.transactions) expect(t.description.startsWith("Synthetic ")).toBe(true);
  });

  it("G20 data: every truth row count and sum equals the sum of its transactions", () => {
    for (const { file } of dataset.files) {
      expect(file.rowCount).toBe(file.transactions.length);
      expect(file.sum).toBe(sum(file.transactions.map((t) => t.amount)));
    }
  });
});

describe("G20 scenario 2 (IMP-15 column): the account column file matches truth.json", () => {
  const { truth, bytes } = fileOf("account-column.csv");
  const rows = readCsv(bytes);

  it("G20 scenario 2: header, row count and total", () => {
    expect(rows[0]).toEqual(truth.columns);
    expect(rows.length - 1).toBe(truth.rowCount);
    expect(sum(rows.slice(1).map((r) => r[3]!))).toBe(truth.sum);
  });

  it("G20 scenario 2: one account per distinct column value, with rows and sums", () => {
    const names = [...new Set(rows.slice(1).map((r) => r[1]!))].sort();
    expect(names).toEqual(truth.accounts.map((a) => a.name).sort());
    expect(names).toEqual(MAIN_FLOWS_ACCOUNTS.map((a) => a.name).sort());
    for (const a of truth.accounts) {
      const own = rows.slice(1).filter((r) => r[1] === a.name);
      expect(own.length).toBe(a.rows);
      expect(sum(own.map((r) => r[3]!))).toBe(a.sum);
      expect(new Set(own.map((r) => r[4]))).toEqual(new Set([a.currency]));
    }
  });
});

describe("G20 scenario 2 (IMP-15 sheets): sheets by account match truth.json", () => {
  const { truth, bytes } = fileOf("sheets-by-account.xlsx");
  const sheets = readWorkbook(bytes);

  it("G20 scenario 2: one sheet per account, in order, each with its rows and sum", () => {
    expect(sheets.map((s) => s.name)).toEqual(truth.sheets.map((s) => s.name));
    expect(truth.sheets.every((s) => s.kind === "account" && s.account === s.name)).toBe(true);
    truth.sheets.forEach((t, i) => {
      expect(sheets[i]!.header).toEqual(truth.columns);
      expect(sheets[i]!.rows.length).toBe(t.rows);
      expect(sum(sheets[i]!.rows.map((r) => r[2]!))).toBe(t.sum);
    });
  });

  it("G20 scenario 2: accounts, row count and total of the file", () => {
    expect(sheets.reduce((n, s) => n + s.rows.length, 0)).toBe(truth.rowCount);
    expect(sum(sheets.flatMap((s) => s.rows.map((r) => r[2]!)))).toBe(truth.sum);
    expect(truth.accounts.map((a) => a.name)).toEqual(sheets.map((s) => s.name));
    for (const a of truth.accounts) expect(a.rows).toBe(sheets.find((s) => s.name === a.name)!.rows.length);
  });
});

describe("G20 (Q-071 «в» years as non-accounts): sheets by year match truth.json", () => {
  const { truth, bytes } = fileOf("sheets-by-year.xlsx");
  const sheets = readWorkbook(bytes);

  it("G20: the sheets are years, not accounts: no account in the truth", () => {
    expect(sheets.map((s) => s.name)).toEqual(["2023", "2024", "2025"]);
    expect(truth.sheets.every((s) => s.kind === "year" && s.account === null)).toBe(true);
    expect(truth.accounts).toEqual([]);
    expect(truth.transactions.every((t) => t.account === null)).toBe(true);
  });

  it("G20: every date lies in its sheet's year; rows and sums match", () => {
    truth.sheets.forEach((t, i) => {
      const s = sheets[i]!;
      expect(s.rows.every((r) => r[0]!.startsWith(`${s.name}-`))).toBe(true);
      expect(s.rows.length).toBe(t.rows);
      expect(sum(s.rows.map((r) => r[2]!))).toBe(t.sum);
    });
    expect(sheets.reduce((n, s) => n + s.rows.length, 0)).toBe(truth.rowCount);
  });
});

describe("G20 scenario 1 (IMP-08 category): the category breakdown file matches truth.json", () => {
  const { truth, bytes } = fileOf("category-breakdown.csv");
  const rows = readCsv(bytes).slice(1);

  it("G20 scenario 1: header, row count and total", () => {
    expect(readCsv(bytes)[0]).toEqual(truth.columns);
    expect(rows.length).toBe(truth.rowCount);
    expect(sum(rows.map((r) => r[3]!))).toBe(truth.sum);
  });

  it("G20 scenario 1: categories with rows and sums; empty cells counted as uncategorized", () => {
    expect(truth.categories.length).toBeGreaterThanOrEqual(5);
    for (const c of truth.categories) {
      const own = rows.filter((r) => r[2] === c.name);
      expect(own.length).toBe(c.rows);
      expect(sum(own.map((r) => r[3]!))).toBe(c.sum);
    }
    const empty = rows.filter((r) => r[2] === "").length;
    expect(empty).toBeGreaterThan(0);
    expect(empty).toBe(truth.uncategorized);
    expect(truth.categories.reduce((n, c) => n + c.rows, 0) + empty).toBe(truth.rowCount);
  });
});

describe("G20 (Q-071 «в» wide format): accounts as columns match truth.json", () => {
  const { truth, bytes } = fileOf("accounts-as-columns.csv");
  const all = readCsv(bytes);
  const rows = all.slice(1);

  it("G20: the account names are the column headers after Date and Description", () => {
    expect(all[0]).toEqual(truth.columns);
    expect(all[0]!.slice(2)).toEqual(MAIN_FLOWS_ACCOUNTS.map((a) => a.name));
    expect(truth.accounts.map((a) => a.name)).toEqual(all[0]!.slice(2));
  });

  it("G20: per account column, the filled cells and their sum; every transaction is one filled cell", () => {
    all[0]!.slice(2).forEach((name, i) => {
      const cells = rows.map((r) => r[i + 2]!).filter((c) => c !== "");
      const a = truth.accounts.find((x) => x.name === name)!;
      expect(cells.length).toBe(a.rows);
      expect(sum(cells)).toBe(a.sum);
    });
    const filled = rows.reduce((n, r) => n + r.slice(2).filter((c) => c !== "").length, 0);
    expect(filled).toBe(truth.rowCount);
    expect(rows.some((r) => r.slice(2).filter((c) => c !== "").length > 1)).toBe(true);
    expect(sum(rows.flatMap((r) => r.slice(2).filter((c) => c !== "")))).toBe(truth.sum);
  });
});

describe("G20: truth.json is plain JSON in the existing truth format", () => {
  it("G20 data: the truth round-trips through JSON and carries the generator marker", () => {
    const text = JSON.stringify(dataset.truth, null, 2);
    expect(JSON.parse(text)).toEqual(dataset.truth);
    expect((JSON.parse(text) as { generator: string }).generator).toBe("willowsum-synthetic-main-flows");
    const t = dataset.truth.files as readonly MainFlowsFile[];
    expect(t.every((f) => f.headerRow === 1)).toBe(true);
  });
});
