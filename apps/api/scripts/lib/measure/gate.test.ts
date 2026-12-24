import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { upperBound } from "./bound.ts";
import { checkEngines, measureEngines, type BaselineFile } from "./engine-gate.ts";
import { outcomeOf, todayEngine, unprovenOf } from "./engine-today.ts";
import { REGISTRY } from "./engines.ts";
import {
  baselineOf,
  gate,
  hiddenGrowth,
  newWithErrors,
  refusals,
  worseVariants,
  type Baseline,
} from "./gate.ts";
import { checkCorpus, checkLines } from "./marks.ts";
import type { Engine, ReadOperation, Reading } from "./reading.ts";
import { reportLines, runCorpus } from "./run.ts";
import { signProblems, SIGNS, type Sign } from "./signs.ts";
import { damaged, transformations } from "./variants.ts";

const importCorpus = fileURLToPath(new URL("../../../import-corpus/", import.meta.url));

const dirs: string[] = [];
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

const row = { date: "2026-03-01", amount: "-10.00", currency: "EUR", description: "Cafe" };
const truthOf = (over: Record<string, unknown> = {}) => ({
  rows: [row],
  origin: { kind: "invented" },
  group: "working",
  conditions: { account: null, previousStatement: null, memory: null, uploadDate: "2026-03-06" },
  ...over,
});
/** A folder of synthetic files; the content of each is its name, which tells the fake engine what to answer. */
function folder(files: Record<string, object>): string {
  const dir = mkdtempSync(join(tmpdir(), "ws-gate-"));
  dirs.push(dir);
  for (const [name, truth] of Object.entries(files)) {
    writeFileSync(join(dir, name), name);
    writeFileSync(join(dir, `${name}.expected.json`), JSON.stringify(truth));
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
const answer = (over: Partial<Reading> = {}): Reading => ({
  read: true,
  operations: [op()],
  covers: [],
  outcome: "none",
  balance: "no-balances",
  knownFormat: null,
  profileFirst: null,
  ...over,
});
const wrongSum = answer({ operations: [op({ amount: "-11.00" })] });
const wrongDate = answer({ operations: [op({ date: "2026-03-02" })] });
/** Answers by the file's name; a file not listed is read right. */
const engine = (answers: Record<string, Reading> = {}): Engine => ({
  name: "fake",
  read: (bytes) => Promise.resolve(answers[new TextDecoder().decode(bytes)] ?? answer()),
});
const measure = async (dir: string, answers: Record<string, Reading> = {}): Promise<Baseline> =>
  baselineOf(await runCorpus(dir, engine(answers)));
const two = () => folder({ "a.csv": truthOf(), "b.csv": truthOf() });

describe("the change gate", () => {
  it("ENG-12@engine AC1: a change that adds one silent error in a sum is red and names the working file", async () => {
    const dir = two();
    const verdict = gate(await measure(dir), await measure(dir, { "b.csv": wrongSum }));
    expect(verdict.problems).toEqual(["b.csv: new silent error: amount 0 → 1"]);
  });

  it("ENG-12@engine FR 4: one kind of error gone and another come is red", async () => {
    const dir = two();
    const verdict = gate(
      await measure(dir, { "a.csv": wrongSum }),
      await measure(dir, { "a.csv": wrongDate }),
    );
    expect(verdict.problems).toEqual([
      "a.csv: new silent error: date 0 → 1",
      "a.csv: silent error fixed (amount 1 → 0) — rewrite the baseline",
    ]);
  });

  it("ENG-12@engine FR 4: errors moving between files are red, though the totals stay", async () => {
    const dir = two();
    const base = await measure(dir, { "a.csv": wrongSum });
    expect(gate(base, await measure(dir, { "b.csv": wrongSum })).problems).toEqual([
      "a.csv: silent error fixed (amount 1 → 0) — rewrite the baseline",
      "b.csv: new silent error: amount 0 → 1",
    ]);
  });

  it("ENG-12@engine FR 4: a fixed silent error is red until a rewrite, so it cannot come back unnoticed", async () => {
    const dir = two();
    const base = await measure(dir, { "a.csv": wrongSum });
    const fixed = await measure(dir);
    expect(gate(base, fixed).problems).toEqual([
      "a.csv: silent error fixed (amount 1 → 0) — rewrite the baseline",
    ]);
    expect(refusals(base, fixed)).toEqual([]);
    const hidden = folder({ "secret-bank.csv": truthOf({ group: "new-held-out" }) });
    const wrong = await measure(hidden, { "secret-bank.csv": wrongSum });
    expect(gate(wrong, await measure(hidden)).problems).toEqual([
      "group new-held-out: silent error fixed (amount 1 → 0) — rewrite the baseline",
    ]);
  });

  it("ENG-12@engine FR 4: a rewrite prints a hidden group that has more files and more silent errors", async () => {
    const hidden = { group: "new-held-out" };
    const one = folder({ "x.csv": truthOf(hidden) });
    const more = folder({ "x.csv": truthOf(hidden), "secret-bank.csv": truthOf(hidden) });
    const base = await measure(one);
    const now = await measure(more, { "secret-bank.csv": wrongSum });
    expect(refusals(base, now)).toEqual([]);
    expect(hiddenGrowth(base, now)).toEqual(["group new-held-out: amount 0 → 1"]);
    expect(hiddenGrowth(base, await measure(more))).toEqual([]);
    expect(hiddenGrowth(base, await measure(one, { "x.csv": wrongSum }))).toEqual([]);
  });

  it("ENG-12@engine FR 4: a rewrite prints new failing transformations and more damaged files «Перевірено»", () => {
    const file = { silent: {}, ending: "none", unproven: 0, other: 0 } as const;
    const group = { files: 1, silent: {}, unproven: 0, other: 0 };
    const base = {
      files: { "a.csv": { ...file, transforms: [] } },
      totals: { "new-held-out": { ...group, transforms: {} } },
      damaged: { "cut-row": 1 },
    } as unknown as Baseline;
    const now = {
      files: { "a.csv": { ...file, transforms: ["encoding"] } },
      totals: { "new-held-out": { ...group, transforms: { delimiter: 1 } } },
      damaged: { "cut-row": 2 },
    } as unknown as Baseline;
    expect(worseVariants(base, now)).toEqual([
      "a.csv: encoding",
      "group new-held-out: delimiter 0 → 1",
      "damaged files that got «Перевірено»: cut-row 1 → 2",
    ]);
    expect(worseVariants(base, base)).toEqual([]);
  });

  it("ENG-12@engine FR 2: a hidden file without an extension is not printed as a type", async () => {
    const report = await runCorpus(
      folder({ "secret-bank": truthOf({ group: "new-held-out" }) }),
      { name: "fake", read: async () => answer() },
      { variants: true },
    );
    expect(reportLines(report).join("\n")).not.toContain("secret-bank");
  });

  it("ENG-12@engine FR 4: a hidden group is red by its total, with no name", async () => {
    const dir = folder({ "secret-bank.csv": truthOf({ group: "new-held-out" }) });
    const base = await measure(dir);
    const now = await measure(dir, { "secret-bank.csv": wrongSum });
    expect(gate(base, now).problems).toEqual(["group new-held-out: new silent error: amount 0 → 1"]);
    expect(refusals(base, now)).toEqual(["group new-held-out: amount 0 → 1"]);
    expect(JSON.stringify(now)).not.toContain("secret-bank");
  });

  it("ENG-12@engine FR 4: a file missing from the corpus or from the baseline is red until a rewrite", async () => {
    const base = await measure(two());
    const now = await measure(folder({ "a.csv": truthOf(), "c.csv": truthOf() }), { "c.csv": wrongSum });
    expect(gate(base, now).problems).toEqual([
      "b.csv: in the baseline, not in the corpus — rewrite the baseline",
      "c.csv: not in the baseline — rewrite the baseline",
    ]);
    // A new file with errors is accepted by the rewrite, and printed.
    expect(refusals(base, now)).toEqual([]);
    expect(newWithErrors(base, now)).toEqual(["c.csv: amount 1"]);
    const hidden = await measure(folder({ "x.csv": truthOf({ group: "old-held-out" }) }));
    expect(gate(base, hidden).problems).toContain("group old-held-out: 0 → 1 files — rewrite the baseline");
  });

  it("ENG-12@engine FR 4: the rewrite is refused when an existing file has more silent errors", async () => {
    const dir = two();
    expect(refusals(await measure(dir), await measure(dir, { "a.csv": wrongSum }))).toEqual([
      "a.csv: amount 0 → 1",
    ]);
    expect(refusals(await measure(dir, { "a.csv": wrongSum }), await measure(dir))).toEqual([]);
  });

  const asked = (over: Partial<Reading>): Reading => answer({ outcome: "several", ...over });
  const forProof = asked({ operations: [op({ covers: ["sign"], unproven: ["sign"] })] });

  it("ENG-12@engine FR 4: edge case 1, a guess without proof turned into a question is green, the file named apart", async () => {
    const dir = two();
    const verdict = gate(await measure(dir), await measure(dir, { "a.csv": forProof }));
    expect(verdict).toEqual({ problems: [], excused: ["a.csv"] });
  });

  it("ENG-12@engine FR 4: edge case 1, a wrong guess turned into a question is green, the file or group named apart", async () => {
    const signWrong = answer({ operations: [op({ amount: "10.00" })] });
    const signAsked = asked({
      operations: [op({ amount: "10.00", covers: ["sign"], unproven: ["sign"] })],
    });
    for (const [group, name] of [
      ["working", "a.csv"],
      ["new-held-out", "group new-held-out"],
    ] as const) {
      const dir = folder({ "a.csv": truthOf({ group }) });
      const base = await measure(dir, { "a.csv": signWrong });
      const now = await measure(dir, { "a.csv": signAsked });
      expect(gate(base, now)).toEqual({ problems: [], excused: [name] });
      expect(gate(base, await measure(dir)).problems).toHaveLength(1);
    }
  });

  it("ENG-12@engine FR 4: the rewrite is refused when «no card» fell for another reason than lack of proof", async () => {
    const dir = two();
    const base = await measure(dir, { "b.csv": wrongSum });
    const other = asked({ operations: [op({ covers: ["amount"] })] });
    expect(refusals(base, await measure(dir, { "a.csv": other }))).toContain(
      "a.csv: the working group's «no card» fell (none → several)",
    );
    expect(refusals(base, await measure(dir, { "a.csv": forProof }))).toEqual([]);
  });

  it("ENG-12@engine FR 4: fewer «no card» or «one tap» for any other reason is red and names the file", async () => {
    const dir = two();
    const base = await measure(dir);
    const other = asked({ operations: [op({ covers: ["amount"] })] });
    const both = asked({ operations: [op({ covers: ["sign", "amount"], unproven: ["sign"] })] });
    const lost: Reading = { ...answer(), read: false, operations: [] };
    for (const [reading, ending] of [
      [other, "several"],
      [both, "several"],
      [lost, "not-read"],
      [{ ...forProof, outcome: "rules" }, "rules"],
    ] as const) {
      const { problems } = gate(base, await measure(dir, { "a.csv": reading }));
      expect(problems).toContain(`a.csv: the working group's «no card» fell (none → ${ending})`);
      expect(problems).toContain(
        `a.csv: the working group's «no card» and «one tap» fell (none → ${ending})`,
      );
    }
  });

  it("ENG-12@engine FR 4: «no card» alone falling is red, and the counts, not the files, are compared", async () => {
    const dir = two();
    const tap = answer({ outcome: "one-tap", operations: [op({ covers: ["text"] })] });
    expect(gate(await measure(dir), await measure(dir, { "a.csv": tap })).problems).toEqual([
      "a.csv: the working group's «no card» fell (none → one-tap)",
    ]);
    const swapped = gate(await measure(dir, { "b.csv": tap }), await measure(dir, { "a.csv": tap }));
    expect(swapped.problems).toEqual([]);
    const imports = folder({ "i.csv": truthOf({ group: "from-imports" }) });
    expect(gate(await measure(imports), await measure(imports, { "i.csv": tap })).problems).toEqual([]);
  });

  it("ENG-12@engine FR 4: the corpus as committed passes the gate", { timeout: 180_000 }, async () => {
    const base = JSON.parse(readFileSync(join(importCorpus, "strict-baseline.json"), "utf8")) as BaselineFile;
    const reports = await measureEngines(join(importCorpus, "files"), REGISTRY, { variants: true });
    expect(checkEngines(base, REGISTRY, reports).problems).toEqual([]);
  });
});

describe("the report", () => {
  it("ENG-12@engine AC2: 0 silent errors in 300 formats are shown with the upper bound 1,0 %", async () => {
    const files = Object.fromEntries(Array.from({ length: 300 }, (_, i) => [`f${i}.csv`, truthOf()]));
    const report = await runCorpus(folder(files), engine());
    expect(report.groups.working!.all).toMatchObject({ formats: 300, silentFormats: 0, fields: 1500 });
    const [, all] = reportLines(report);
    expect(all).toContain("≤ 1,0 % (0/300) для вигаданих файлів");
    expect(all).toContain("≤ 0,2 % (0/1500) для вигаданих файлів");
  });

  it("ENG-12@engine FR 3: the bound is the exact one-sided binomial for any count of errors", () => {
    expect(upperBound(0, 300)).toBeCloseTo(1 - 0.05 ** (1 / 300), 10);
    expect(upperBound(1, 100)).toBeCloseTo(0.04656, 4);
    expect(upperBound(10, 100)).toBeCloseTo(0.16372, 4);
    expect([upperBound(3, 3), upperBound(0, 0)]).toEqual([1, 1]);
    expect(upperBound(100, 5000)).toBeGreaterThan(0.02);
    expect(upperBound(100, 5000)).toBeLessThan(0.025);
  });

  it("ENG-12@engine FR 3: one format of several files counts once", async () => {
    const same = truthOf({ formatKey: "bank" });
    const report = await runCorpus(folder({ "a.csv": same, "b.csv": same }), engine({ "a.csv": wrongSum }));
    expect(report.groups.working!.all).toMatchObject({ files: 2, formats: 1, silentFormats: 1 });
  });

  it("ENG-12@engine FR 3: outcomes, first and next file, shares, per group, region and type", async () => {
    const next = { account: null, previousStatement: null, memory: {}, uploadDate: "2026-03-06" };
    const dir = folder({
      "gb.csv": truthOf({ country: "GB", region: "europe", opening: "1.00" }),
      "de.csv": truthOf({ country: "DE", region: "europe", opening: "1.00", conditions: next }),
      "br.ofx": truthOf({ country: "BR", region: "americas", closing: "1.00" }),
      "us.csv": truthOf({ country: "US", region: "americas" }),
    });
    const tap = (over: Partial<Reading> = {}) => answer({ outcome: "one-tap", ...over });
    const report = await runCorpus(
      dir,
      engine({
        "gb.csv": tap({ balance: "verified", operations: [op({ covers: ["sign"] })] }),
        "de.csv": tap({ balance: "unverified" }),
        "br.ofx": answer({ outcome: "rules", operations: [op({ amount: "-11.00", covers: ["amount"] })] }),
        "us.csv": { ...answer(), read: false, operations: [] },
      }),
    );
    const { all, regions, types } = report.groups.working!;
    expect(all).toMatchObject({
      files: 4,
      noCard: 0,
      oneTapFirst: 1,
      oneTapNext: 1,
      several: 0,
      rules: 1,
      notRead: 1,
      markedFiles: 1,
      silentFiles: 0,
      right: 2,
      rightMarked: 1,
      balancedFiles: 3,
      notVerified: 2,
    });
    expect(Object.keys(regions).sort()).toEqual(["Europe", "GB", "US", "поза регіонами цього релізу"]);
    expect([types.csv!.files, types.ofx!.files]).toEqual([3, 1]);
    expect(reportLines(report).join("\n")).toContain("working | region GB | 1 |");
  });
});

describe("the variants of a file", () => {
  const source = { file: "a.csv", rows: [{ amount: "-20.50" }] };
  const bytes = new TextEncoder().encode(
    'Date;Amount;Note\n01.03.2026;-10,00;a,b\n02.03.2026;-20,50;"c;d"\n03.03.2026;-30,00;e\n',
  );
  const texts = (list: readonly { kind: string; bytes: Uint8Array }[]) =>
    Object.fromEntries(
      list.map((v) => [v.kind, new TextDecoder("utf-8", { ignoreBOM: true }).decode(v.bytes)]),
    );

  it("ENG-12@engine FR 5: transformations keep the content, quoting what the new delimiter would split", () => {
    expect(texts(transformations(source, bytes))).toEqual({
      "column-order":
        'Amount;Note;Date\n-10,00;a,b;01.03.2026\n-20,50;"c;d";02.03.2026\n-30,00;e;03.03.2026\n',
      delimiter:
        'Date,Amount,Note\n01.03.2026,"-10,00","a,b"\n02.03.2026,"-20,50","c;d"\n03.03.2026,"-30,00",e\n',
      encoding: `\uFEFF${new TextDecoder().decode(bytes)}`,
    });
  });

  it("ENG-12@engine FR 5: damaged files are cut, miss, change or double a middle operation", () => {
    const head = "Date;Amount;Note\n01.03.2026;-10,00;a,b\n";
    const tail = "03.03.2026;-30,00;e\n";
    const middle = '02.03.2026;-20,50;"c;d"\n';
    const made = texts(damaged(source, bytes));
    expect(made).toEqual({
      "cut-row": head + middle.slice(0, 11),
      "removed-row": head + tail,
      "amount-digit": head + middle.replace("-20,50", "-30,50") + tail,
      "doubled-row": head + middle + middle + tail,
    });
    expect(texts(damaged(source, bytes))).toEqual(made);
    const sheet = damaged({ file: "a.xlsx", rows: [] }, new Uint8Array(10));
    expect(sheet.map((v) => [v.kind, v.bytes.length])).toEqual([["cut-spreadsheet", 5]]);
  });

  const csv = "Date,Amount\n2026-03-01,-10.00\n2026-03-02,-20.00\n";
  function csvFolder(group: string): string {
    const dir = folder({ "secret-bank.csv": truthOf({ group }) });
    writeFileSync(join(dir, "secret-bank.csv"), csv);
    return dir;
  }
  /** Reads the original right, every other content with another sum, and calls everything proven. */
  const fragile: Engine = {
    name: "fragile",
    read: (b) =>
      Promise.resolve(
        answer({
          balance: "verified",
          operations: [
            op(new TextDecoder("utf-8", { ignoreBOM: true }).decode(b) === csv ? {} : { amount: "-11.00" }),
          ],
        }),
      ),
  };

  it("ENG-12@engine FR 5: a new failed transformation is red, a fixed one asks for a rewrite", async () => {
    const dir = csvFolder("working");
    const failing = baselineOf(await runCorpus(dir, fragile, { variants: true }));
    const fine = baselineOf(await runCorpus(dir, engine(), { variants: true }));
    expect(failing.files["secret-bank.csv"]!.transforms).toEqual(["column-order", "delimiter", "encoding"]);
    expect(gate(fine, failing).problems).toContain("secret-bank.csv: delimiter now changes the operations");
    expect(gate(failing, fine).problems).toContain(
      "secret-bank.csv: delimiter is fixed — rewrite the baseline",
    );
  });

  it("ENG-12@engine FR 5: the report counts damaged files that got «Перевірено», growth is red, no name", async () => {
    const dir = csvFolder("new-held-out");
    const report = await runCorpus(dir, fragile, { variants: true });
    const now = baselineOf(report);
    expect(reportLines(report).join("\n")).toContain("doubled-row: 1 of 1");
    const base = baselineOf(await runCorpus(dir, engine(), { variants: true }));
    expect(gate(base, now).problems).toContain("damaged files that got «Перевірено»: doubled-row 0 → 1");
    expect(gate(base, now).problems).toContain(
      "group new-held-out: transformation changes the operations: delimiter 0 → 1",
    );
    expect(gate(now, base).problems).toContain(
      "damaged files that got «Перевірено» fixed: doubled-row 1 → 0 — rewrite the baseline",
    );
    expect(JSON.stringify(now) + reportLines(report).join("\n")).not.toContain("secret-bank");
  });

  it("ENG-12@engine AC3: a corpus file with its columns in another order reads into the same operations", async () => {
    const dir = join(importCorpus, "files");
    const truth = checkCorpus(dir).files.find((f) => f.file === "ae-dirham.csv")!;
    const original = new Uint8Array(readFileSync(join(dir, truth.file)));
    const turned = transformations(truth, original).find((v) => v.kind === "column-order")!.bytes;
    expect(Buffer.from(turned).equals(Buffer.from(original))).toBe(false);
    const input = { accountKind: null, previousStatement: null, memory: null, uploadDate: "2026-03-06" };
    const today = todayEngine();
    const before = await today.read(original, input);
    expect(before.operations.length).toBe(truth.rows.length);
    expect((await today.read(turned, input)).operations).toEqual(before.operations);
  });
});

describe("today's engine as a card", () => {
  it("ENG-12@engine FR 3: no question is «no card», one is «one tap», more are several fields", () => {
    expect(outcomeOf([], [["row:brand-new"]])).toBe("none");
    expect(outcomeOf(["file:date-order"], [[]])).toBe("one-tap");
    expect(outcomeOf([], [["row:sign-unconfirmed"], ["row:sign-unconfirmed"]])).toBe("one-tap");
    expect(outcomeOf([], [["row:date-empty"], ["row:date-empty"]])).toBe("several");
  });

  it("ENG-12@engine FR 4: edge case 1, only marks that ask for lack of proof count as such", () => {
    expect(unprovenOf(["row:sign-unconfirmed", "row:date-unreadable"])).toEqual(["sign"]);
    expect(unprovenOf(["row:sign-unconfirmed", "row:amount-unreadable"])).toEqual([]);
  });
});

describe("the signs and the marks", () => {
  const sign = (over: Partial<Sign>): Sign => ({ id: "s", closes: true, families: 60, errors: 0, ...over });

  it("ENG-12@engine AC17: a sign with 0 errors in 59 families is red if it closes a field", () => {
    expect(signProblems([sign({ families: 59 })])).toEqual([
      "s: closes a field with 0 errors in 59 families (FR 16)",
    ]);
    expect(signProblems([sign({})])).toEqual([]);
    expect(signProblems([sign({ errors: 1 })])).toHaveLength(1);
    expect(signProblems([sign({ families: 59, closes: false })])).toEqual([]);
    expect(signProblems(SIGNS)).toEqual([]);
  });

  it("ENG-12@engine FR 2: a named file takes no previous statement of a hidden group, whose name stays hidden", () => {
    const from = (group: string) =>
      truthOf({
        group,
        conditions: {
          account: null,
          previousStatement: "secret-bank.csv",
          memory: null,
          uploadDate: "2026-03-06",
        },
      });
    const open = { kind: "open-source", url: "https://example.org/r", licence: "CC0-1.0" };
    const check = { date: "2026-03-01", by: "reviewer", result: "no-real-people-data" };
    for (const hidden of [
      truthOf({ group: "old-held-out" }),
      truthOf({ group: "real-working", origin: { ...open, check } }),
    ]) {
      const dir = folder({
        "secret-bank.csv": hidden,
        "w.csv": from("working"),
        "i.csv": from("from-imports"),
      });
      const lines = checkLines(checkCorpus(dir));
      expect(lines).toEqual([
        "i.csv: conditions.previousStatement is of another group",
        "w.csv: conditions.previousStatement is of another group",
      ]);
    }
    const named = folder({ "secret-bank.csv": truthOf(), "i.csv": from("from-imports") });
    expect(checkLines(checkCorpus(named))).toEqual([]);
  });
});
