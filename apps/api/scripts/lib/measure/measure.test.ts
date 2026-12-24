import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { isolatedStatementParser } from "../../../src/modules/file-parsers/index.ts";
import { coversOf, MARK_COVERS, todayEngine } from "./engine-today.ts";
import { judge, type Truth } from "./judge.ts";
import { checkCorpus, checkLines, GROUPS, markProblems, NO_REAL_PEOPLE } from "./marks.ts";
import type { Engine, EngineInput, ReadOperation, Reading } from "./reading.ts";
import { reportLines, runCorpus } from "./run.ts";

const corpus = fileURLToPath(new URL("../../../import-corpus/files/", import.meta.url));

const dirs: string[] = [];
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

const row = { date: "2026-03-01", amount: "-10.00", currency: "EUR", description: "Cafe" };
const marks = (over: Record<string, unknown> = {}) => ({
  rows: [row],
  origin: { kind: "invented" },
  group: "working",
  conditions: { account: null, previousStatement: null, memory: null, uploadDate: "2026-03-06" },
  ...over,
});
/** A folder of synthetic files: name → the truth of each (null — no truth file). */
function folder(files: Record<string, object | null>): string {
  const dir = mkdtempSync(join(tmpdir(), "ws-measure-"));
  dirs.push(dir);
  for (const [name, truth] of Object.entries(files)) {
    writeFileSync(join(dir, name), name);
    if (truth) writeFileSync(join(dir, `${name}.expected.json`), JSON.stringify(truth));
  }
  return dir;
}

const op = (over: Partial<ReadOperation> = {}): ReadOperation => ({
  date: row.date,
  amount: row.amount,
  currency: row.currency,
  account: null,
  description: row.description,
  declined: false,
  covers: [],
  ...over,
});
const reading = (operations: ReadOperation[], covers: Reading["covers"] = []): Reading => ({
  read: true,
  operations,
  covers,
  outcome: "none",
  balance: "no-balances",
  knownFormat: null,
  profileFirst: null,
});
const truth = (...rows: Truth["rows"][number][]): Truth => ({ rows });
const engineOf = (answer: Reading): Engine => ({ name: "fake", read: () => Promise.resolve(answer) });

describe("the marks of the corpus", () => {
  it("ENG-12@engine FR 1: every file of the set is in a group, the old held-out ones apart", () => {
    const { files } = checkCorpus(corpus);
    expect(files.every((f) => (GROUPS as readonly string[]).includes(f.group))).toBe(true);
    for (const f of files) {
      const { heldOut } = f as unknown as { heldOut: boolean };
      expect(f.group, f.file).toBe(heldOut ? "old-held-out" : "working");
    }
  });

  it("ENG-12@engine FR 7: every file of the set is marked, and a real-person check is part of an open-source mark", () => {
    const check = checkCorpus(corpus);
    expect(checkLines(check)).toEqual([]);
    expect(check.files.length).toBe(readdirSync(corpus).length / 2);
    const source = { kind: "open-source", url: "https://example.org/a.csv", licence: "CC0-1.0" };
    const checked = { date: "2026-03-01", by: "reviewer", result: NO_REAL_PEOPLE };
    const names = new Set(["a.csv"]);
    const real = marks({ group: "real-working", origin: { ...source, check: checked } });
    expect(markProblems(real, names)).toEqual([]);
    expect(
      markProblems({ ...real, origin: { ...source, check: { ...checked, result: "has names" } } }, names),
    ).toEqual([`origin.check.result is not ${NO_REAL_PEOPLE}`]);
    expect(markProblems({ ...real, group: "working" }, names)).toHaveLength(1);
    expect(markProblems({ ...real, rows: undefined }, names)).toEqual(["missing rows"]);
  });

  it("ENG-12@engine AC7: a new open-source file without a licence in its mark is red and named", () => {
    const origin = {
      kind: "open-source",
      url: "https://example.org/a.csv",
      check: { date: "2026-03-01", by: "reviewer", result: NO_REAL_PEOPLE },
    };
    const dir = folder({ "a.csv": marks({ group: "real-working", origin }) });
    expect(checkLines(checkCorpus(dir))).toEqual(["a.csv: missing origin.licence"]);
  });

  it("ENG-12@engine FR 9: every condition is stated, «none» as null, and the upload is not before an operation", () => {
    const dir = folder({
      "a.csv": marks({ conditions: { account: null, memory: null, uploadDate: "2026-02-28" } }),
      "b.csv": marks({
        conditions: { account: { kind: "x" }, previousStatement: "z.csv", memory: 1, uploadDate: "soon" },
      }),
    });
    expect(checkLines(checkCorpus(dir))).toEqual([
      "a.csv: missing conditions.previousStatement",
      "a.csv: conditions.uploadDate precedes an operation",
      "b.csv: conditions.account is neither null nor an account kind",
      "b.csv: conditions.previousStatement names no file of the set",
      "b.csv: conditions.memory is neither null nor an object",
      "b.csv: conditions.uploadDate is not a date",
    ]);
    const chosen = checkCorpus(corpus).files.filter((f) => f.conditions.account !== null).length;
    expect(chosen).toBeGreaterThan(30);
    expect(checkCorpus(corpus).files.length - chosen).toBeGreaterThan(30);
  });

  it("ENG-12@engine AC9: a file of the set without conditions is red and named, every such file", () => {
    const bare = marks({ conditions: undefined });
    const dir = folder({ "a.csv": bare, "b.csv": marks(), "c.csv": bare, "d.csv": null });
    expect(checkLines(checkCorpus(dir))).toEqual([
      "a.csv: missing conditions",
      "c.csv: missing conditions",
      "d.csv: missing .expected.json",
    ]);
  });
});

describe("the control group is never named", () => {
  const secret = marks({ group: "new-held-out" });
  const wrong = reading([op({ amount: "-11.00" })]);

  it("ENG-12@engine AC5: an error in a new held-out file shows as a count, without the file name", async () => {
    const dir = folder({ "secret-bank.csv": secret, "open.csv": marks() });
    const report = await runCorpus(dir, engineOf(wrong));
    expect(report.groups["new-held-out"]!.all).toMatchObject({ files: 1, silentFiles: 1, silentErrors: 1 });
    expect(report.files.map((f) => f.file)).toEqual(["open.csv"]);
    expect(JSON.stringify(report) + reportLines(report).join("\n")).not.toContain("secret-bank");
  });

  it("ENG-12@engine AC5: neither the check nor a failure of the engine names a new held-out file", async () => {
    const red = folder({ "secret-bank.csv": marks({ group: "new-held-out", conditions: undefined }) });
    expect(checkLines(checkCorpus(red))).toEqual(["new-held-out: 1 file(s) with incomplete marks"]);
    await expect(runCorpus(red, engineOf(wrong))).rejects.not.toThrow(/secret-bank/);
    const failing: Engine = { name: "fake", read: () => Promise.reject(new Error("secret-bank row 1")) };
    const error = await runCorpus(folder({ "secret-bank.csv": secret }), failing).catch((e: unknown) => e);
    expect(String(error) + String((error as Error).cause)).not.toContain("secret-bank");
  });

  it("ENG-12@engine AC5: a control file with a lost statement or an unreadable truth is counted, not named", () => {
    const dir = folder({
      "good.csv": secret,
      "secret-bank.csv": secret,
      "secret-b.csv": null,
      "secret-c.csv": {},
    });
    rmSync(join(dir, "secret-bank.csv"));
    writeFileSync(join(dir, "secret-b.csv.expected.json"), "{");
    expect(checkLines(checkCorpus(dir))).toEqual(["new-held-out: 3 file(s) with incomplete marks"]);
  });

  it("ENG-12@engine AC5: a control file is no previous statement of a file of another group", () => {
    const { conditions } = marks();
    const open = marks({ conditions: { ...conditions, previousStatement: "secret-bank.csv" } });
    const dir = folder({ "secret-bank.csv": secret, "open.csv": open });
    expect(checkLines(checkCorpus(dir))).toEqual([
      "open.csv: conditions.previousStatement is of another group",
    ]);
  });

  it("ENG-12@engine FR 2: files are listed for the working group and «from-imports», totals for the others", async () => {
    const open = { kind: "open-source", url: "https://example.org/r", licence: "CC0-1.0" };
    const check = { date: "2026-03-01", by: "reviewer", result: NO_REAL_PEOPLE };
    const files = Object.fromEntries(
      GROUPS.map((group) => [
        `${group}.csv`,
        marks({ group, ...(group.startsWith("real-") ? { origin: { ...open, check } } : {}) }),
      ]),
    );
    const report = await runCorpus(folder(files), engineOf(wrong));
    expect(report.files.map((f) => f.group).sort()).toEqual(["from-imports", "working"]);
    expect(Object.keys(report.groups)).toEqual([...GROUPS]);
    expect(report.groups["old-held-out"]!.withoutAccount.files).toBe(1);
    expect(report.groups["old-held-out"]!.withAccount.files).toBe(0);
    expect(reportLines(report).join("\n")).not.toContain("old-held-out.csv");
  });
});

describe("the strict judge", () => {
  it("ENG-12@engine AC12: a wrong amount with a mark only about the date is silent", () => {
    const wrong = op({ amount: "-11.00", covers: ["date"] });
    expect(judge(truth(row), reading([wrong])).silent).toEqual(["amount"]);
    expect(judge(truth(row), reading([wrong], ["date"])).silent).toEqual(["amount"]);
    expect(judge(truth(row), reading([{ ...wrong, covers: ["amount"] }])).silent).toEqual([]);
    // The same through today's table: a date question does not clear a sum.
    expect(judge(truth(row), reading([wrong], coversOf(["file:date-order"]))).silent).toEqual(["amount"]);
  });

  it("ENG-12@engine FR 13: an unread note of the file never stands for a lost operation", () => {
    const lost = { ...row, date: "2026-03-02", amount: "-20.00", description: "Rent" };
    const covers = coversOf(["issue:no-date-amount"]);
    const note = op({ date: null, amount: null, description: "Closing balance", covers });
    expect(judge(truth(row, lost), reading([op(), note])).silent).toEqual(["missing"]);
    expect(judge(truth(row, lost), reading([op(), { ...note, description: "Rent" }])).silent).toEqual([]);
  });

  it("ENG-12@engine FR 13: an unread note is no lost operation in a file whose text alone is read", () => {
    const lost = { ...row, date: "2026-03-02", amount: "-20.00", description: "Rent" };
    const covers = coversOf(["issue:no-date-amount"]);
    const unread = op({ date: null, amount: null, covers });
    const note = { ...unread, description: "Closing balance" };
    expect(judge(truth(row, lost), reading([unread, note])).silent).toEqual(["missing"]);
  });

  it("ENG-12@engine FR 13: a row not read, with its text broken as in the whole file, is not a lost operation", () => {
    const next = { ...row, date: "2026-03-02", amount: "-20.00", description: "Rent" };
    const covers = coversOf(["issue:no-date-amount"]);
    const unread = op({ date: null, amount: null, description: "\u00d0\u00b5", covers });
    const result = judge(truth(row, next), reading([op({ description: "\u00d0\u00a1" }), unread]));
    expect(result.silent).not.toContain("missing");
    expect(result.silent).not.toContain("extra");
  });

  it("ENG-12@engine FR 13: an open currency does not clear an invented operation", () => {
    const open = op({ currency: null, covers: coversOf(["row:currency-missing", "issue:currency"]) });
    expect(judge(truth(row), reading([open, open])).silent).toEqual(["extra"]);
  });

  it("ENG-12@engine FR 13: each wrong, lost or invented property is silent without its own mark", () => {
    const wrong = op({ date: "2026-03-02", amount: "99.00", currency: "USD" });
    expect(judge(truth(row), reading([wrong])).silent.toSorted()).toEqual(["extra", "missing"]);
    expect(judge(truth(row), reading([op({ amount: "10" })])).silent).toEqual(["sign"]);
    expect(judge(truth(row), reading([op({ currency: "USD" })])).silent).toEqual(["currency"]);
    expect(judge(truth(row), reading([op({ date: "2026-03-02" })])).silent).toEqual(["date"]);
    expect(judge(truth(row), reading([])).silent).toEqual(["missing"]);
    expect(judge(truth(row), reading([], ["missing"])).silent).toEqual([]);
    expect(judge(truth(row), reading([op(), op()])).silent).toEqual(["extra"]);
    expect(judge(truth(row), reading([op({ declined: true })])).silent).toEqual(["missing"]);
  });

  it("ENG-12@engine FR 13: amounts are compared as decimals, a wrong text is its own class", () => {
    const big = { ...row, amount: "9007199254740993.01" };
    expect(judge(truth(big), reading([op({ amount: "9007199254740993.010" })])).silent).toEqual([]);
    expect(judge(truth(big), reading([op({ amount: "9007199254740993.02" })])).silent).toEqual(["amount"]);
    const text = judge(truth(row), reading([op({ description: "other" })]));
    expect([text.silent, text.silentText]).toEqual([[], 1]);
  });

  it("ENG-12@engine FR 13: rows in another order pair up, and an ambiguity never hides an error", () => {
    const second = { ...row, date: "2026-03-02", amount: "-20.00" };
    const reversed = reading([op({ date: second.date, amount: second.amount }), op()]);
    expect(judge(truth(row, second), reversed).silent).toEqual([]);
    // Two wrong sums, one marked: the mark clears its own row only.
    const same = { ...row, date: "2026-03-01", amount: "-30.00" };
    const mixed = reading([op({ amount: "-31.00", covers: ["amount"] }), op({ amount: "-32.00" })]);
    expect(judge(truth(row, same), mixed).silent).toEqual(["amount"]);
    // One row, two equal readings, one marked: the unmarked one counts as the invented row.
    const twice = reading([op({ covers: ["extra"] }), op()]);
    expect(judge(truth(row), twice).silent).toEqual(["extra"]);
  });

  it("ENG-12@engine FR 13: rows in too many, too few or swapped accounts are in a wrong account", () => {
    const two = [op({ account: "a0" }), op({ account: "a1" })];
    expect(judge(truth(row, row), reading(two)).silent).toEqual(["account", "account"]);
    expect(judge(truth(row, row), reading(two, ["account"])).silent).toEqual([]);
    expect(judge({ accounts: 2, rows: [row, row] }, reading(two)).silent).toEqual([]);
    expect(judge({ accounts: 2, rows: [row, row] }, reading([op(), op()])).silent).toHaveLength(2);
    const named = {
      accounts: 2,
      rows: [
        { ...row, account: "x" },
        { ...row, account: "y" },
      ],
    };
    expect(judge(named, reading(two)).silent).toEqual([]);
    const other = { ...row, date: "2026-03-04" };
    const swapped = {
      accounts: 2,
      rows: [
        { ...row, account: "x" },
        { ...row, account: "x" },
        { ...other, account: "y" },
      ],
    };
    const crossed = [op({ account: "a0" }), op({ account: "a1" }), op({ account: "a1", date: other.date })];
    expect(judge(swapped, reading(crossed)).silent).toContain("account");
  });

  it("ENG-12@engine FR 13: a mark the table does not know covers nothing", () => {
    expect(coversOf(["row:brand-new-flag", "file:something"])).toEqual([]);
    expect(MARK_COVERS["file:balance-not-checked"]).toEqual([]);
  });
});

describe("today's engine under the conditions", () => {
  const input: EngineInput = {
    accountKind: null,
    previousStatement: null,
    memory: null,
    uploadDate: "2026-03-06",
  };
  const dollars = new TextEncoder().encode("Date;Amount;Description\n2026-03-01;-$10.00;Cafe\n");

  it("ENG-12@engine AC16: a dollar sign with no code leaves the currency open, and no account currency is given", async () => {
    const real = isolatedStatementParser();
    const calls: unknown[] = [];
    const engine = todayEngine({
      parse: (bytes, options, statement) => {
        calls.push(statement);
        return real.parse(bytes, options, statement);
      },
    });
    const dir = folder({ "usd.csv": marks({ rows: [{ ...row, currency: "USD" }] }) });
    writeFileSync(join(dir, "usd.csv"), dollars);
    const report = await runCorpus(dir, engine);
    expect(calls).toEqual([{ today: "2026-03-06" }]);
    expect(report.groups.working!.all).toMatchObject({ currencyOpenFiles: 1, silentFiles: 0 });
  });

  it("ENG-12@engine FR 9: the engine gets the chosen account's kind alone and the upload date as its clock", async () => {
    const calls: unknown[] = [];
    const fake = todayEngine({
      parse: (_bytes, _options, statement) => {
        calls.push(statement);
        return Promise.reject(new Error("recorded"));
      },
    });
    const account = { kind: "credit-card" };
    const dir = folder({
      "usd.csv": {
        ...marks({
          conditions: { account, previousStatement: null, memory: null, uploadDate: "2026-03-06" },
        }),
        accountCurrency: "USD",
        multiCurrency: false,
      },
    });
    cpSync(join(corpus, "br-card-sign.csv"), join(dir, "usd.csv"));
    await runCorpus(dir, fake);
    await fake.read(readFileSync(join(dir, "usd.csv")), input);
    expect(calls).toEqual([
      { account: { currencies: [], multiCurrency: true, kind: "credit-card" }, today: "2026-03-06" },
      { today: "2026-03-06" },
    ]);
  });
});
