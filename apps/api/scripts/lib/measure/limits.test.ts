import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkEngines, measureEngines, rewriteOf, sideBySide, type BaselineFile } from "./engine-gate.ts";
import { REGISTRY, type Registry } from "./engines.ts";
import { balanceRate, fell, meets, profileRate, rateText, ratesOf, type RatedFile } from "./limits.ts";
import type { Engine, Reading } from "./reading.ts";

const dirs: string[] = [];
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

const file = (over: Partial<RatedFile> = {}): RatedFile => ({
  group: "working",
  balances: true,
  verified: true,
  knownFormat: true,
  profileFirst: true,
  ...over,
});
const files = (n: number, over: Partial<RatedFile> = {}): RatedFile[] =>
  Array.from({ length: n }, () => file(over));

const row = { date: "2026-03-01", amount: "-10.00", currency: "EUR", description: "Cafe" };
/** Invented files; the content of each is its name, which tells the fake engine what to answer. */
function folder(spec: Record<string, number>, marks: Record<string, object> = {}): string {
  const dir = mkdtempSync(join(tmpdir(), "ws-limits-"));
  dirs.push(dir);
  for (const [group, n] of Object.entries(spec))
    for (let i = 0; i < n; i++) {
      const name = `${group}-${i}.csv`;
      writeFileSync(join(dir, name), name);
      writeFileSync(
        join(dir, `${name}.expected.json`),
        JSON.stringify({
          rows: [row],
          opening: "20.00",
          closing: "10.00",
          origin: { kind: "invented" },
          group,
          conditions: { account: null, previousStatement: null, memory: null, uploadDate: "2026-03-06" },
          ...marks[name],
        }),
      );
    }
  return dir;
}

const operation: Reading["operations"][number] = { ...row, account: null, declined: false, covers: [] };
const wrong = { ...operation, amount: "-11.00" };
const answer = (over: Partial<Reading> = {}): Reading => ({
  read: true,
  operations: [operation],
  covers: [],
  outcome: "none",
  balance: "verified",
  offered: [[operation]],
  ...over,
});
/** Reads every file right and proven; `answers` by the file's name. */
const engine = (name: string, answers: (file: string) => Partial<Reading> = () => ({})): Engine => ({
  name,
  read: (bytes) => Promise.resolve(answer(answers(new TextDecoder().decode(bytes)))),
});
const registry = (over: Partial<Registry> = {}): Registry => ({
  today: engine("today"),
  next: null,
  switchedOn: false,
  oldRetired: false,
  ...over,
});
const unverified = (names: readonly string[]) => (name: string) =>
  names.includes(name) ? { balance: "unverified" as const } : {};

/** Writes the baseline of one registry, then checks another against it. */
async function checked(dir: string, was: Registry, is: Registry) {
  const first = rewriteOf(
    { files: {}, totals: {}, damaged: {}, rates: { balance: null, profile: null } },
    was,
    await measureEngines(dir, was),
  );
  const base: BaselineFile = first.written;
  const reports = await measureEngines(dir, is);
  return { base, reports, verdict: checkEngines(base, is, reports) };
}

describe("the limits", () => {
  it.each([
    [97, 100, true],
    [96, 100, false],
    [193, 200, false],
    [194, 200, true],
    [32, 33, false],
    [33, 34, true],
    [96999, 100000, false],
    [0, 0, false],
  ])("ENG-12@engine AC8: %i of %i files verified meets 97 %%: %s", (part, whole, passes) => {
    expect(meets({ part, whole }, 97)).toBe(passes);
  });

  it("ENG-12@engine AC8: 96,5 % of balances is red once the old engine is retired, exactly 97 % is green", async () => {
    const dir = folder({ working: 100, "new-held-out": 100 });
    const failing = (n: number, oldRetired = true) =>
      registry({
        next: engine("next", unverified(Array.from({ length: n }, (_, i) => `working-${i}.csv`))),
        switchedOn: true,
        oldRetired,
      });
    const red = await checked(dir, failing(7), failing(7));
    const missed = ["next: balance reconciled 96,5 % (193/200), at least 97 % wanted"];
    expect(red.verdict.problems).toEqual(missed);
    // Switched on with the old one still kept: shown as not met yet, and not red.
    const kept = await checked(dir, failing(7, false), failing(7, false));
    expect(kept.verdict).toMatchObject({ problems: [], pending: missed });
    const green = await checked(dir, failing(6), failing(6));
    expect(green.verdict.problems).toEqual([]);
  });

  it("ENG-12@engine FR 10: the balance rate is over files of a known format with balances, held-out profile over new-held-out", () => {
    const list = [
      file(),
      file({ verified: false }),
      file({ knownFormat: false, verified: false }),
      file({ balances: false, verified: false }),
    ];
    expect(balanceRate(list)).toEqual({ part: 1, whole: 2 });
    expect(profileRate([file(), file({ profileFirst: false })])).toEqual({ part: 1, whole: 2 });
    expect(
      ratesOf([
        file(),
        file({ group: "new-held-out", verified: false, profileFirst: false }),
        ...(["from-imports", "old-held-out", "real-working", "real-held-out"] as const).map((group) =>
          file({ group, verified: false, profileFirst: false }),
        ),
      ]),
    ).toEqual({ balance: { part: 1, whole: 2 }, profile: { part: 0, whole: 1 } });
  });

  it.each([
    [93, 100, true],
    [929, 1000, false],
  ])("ENG-12@engine FR 10: profile accuracy of %i of %i meets 93 %%: %s", (part, whole, passes) => {
    expect(meets({ part, whole }, 93)).toBe(passes);
  });

  it("ENG-12@engine FR 10: a rate an engine does not report on every file is not measured", () => {
    expect(profileRate([...files(3), file({ profileFirst: null })])).toBeNull();
    expect(ratesOf([])).toEqual({ balance: null, profile: null });
    expect(rateText(null)).toBe("«не міряється»");
    expect(rateText({ part: 9699, whole: 10000 })).toBe("96,9 % (9699/10000)");
  });

  it("ENG-12@engine FR 10: a rate falls when it is lower or no longer measured", () => {
    const base = { part: 2, whole: 3 };
    expect(fell(base, { part: 4, whole: 6 })).toBe(false);
    expect(fell(base, { part: 66, whole: 100 })).toBe(true);
    expect(fell(base, null)).toBe(true);
    expect(fell(base, { part: 0, whole: 0 })).toBe(true);
    expect(fell(null, null)).toBe(false);
  });

  it("ENG-12@engine FR 10: today's engine under its baseline rate is red, and the rewrite is refused", async () => {
    const dir = folder({ working: 3, "new-held-out": 1 });
    const was = registry();
    const is = registry({
      today: engine("today", (n) => (n === "new-held-out-0.csv" ? { offered: [[wrong]] } : {})),
    });
    const { base, reports, verdict } = await checked(dir, was, is);
    expect(verdict.problems).toEqual(["profile first fell: 100,0 % (1/1) → 0,0 % (0/1)"]);
    expect(rewriteOf(base, is, reports).refused).toEqual(verdict.problems);
  });

  it("ENG-12@engine FR 14: until the old engine is retired a missed limit is printed as not yet met, after it the check is red", async () => {
    const dir = folder({ working: 2 });
    const silent = engine("next", () => ({ balance: "unverified", offered: null }));
    const off = registry({ next: silent });
    const before = await checked(dir, off, off);
    expect(before.verdict.problems).toEqual([]);
    const misses = [
      "next: balance reconciled 0,0 % (0/2), at least 97 % wanted",
      "next: profile first «не міряється», at least 93 % wanted",
    ];
    expect(before.verdict.pending).toEqual(misses);
    const on = registry({ next: silent, switchedOn: true });
    expect((await checked(dir, on, on)).verdict).toMatchObject({ problems: [], pending: misses });
    const alone = { ...on, oldRetired: true };
    expect((await checked(dir, alone, alone)).verdict.problems).toEqual(misses);
  });

  it("ENG-12@engine FR 14: an engine with no fallback and no file to count is red", async () => {
    const dir = folder({ working: 1 }, { "working-0.csv": { knownFormat: false } });
    const on = registry({ next: engine("next"), switchedOn: true, oldRetired: true });
    expect((await checked(dir, on, on)).verdict.problems).toEqual([
      "next: balance reconciled немає файлів, at least 97 % wanted",
      "next: profile first «не міряється», at least 93 % wanted",
    ]);
  });

  it("ENG-12@engine FR 10: a switched-on engine that is absent is red", async () => {
    const dir = folder({ working: 1 });
    const { verdict } = await checked(dir, registry(), registry({ switchedOn: true }));
    expect(verdict.problems).toEqual(["the new engine is switched on and absent"]);
    expect(REGISTRY.next !== null || !REGISTRY.switchedOn).toBe(true);
  });

  it("ENG-12@engine FR 14: the old engine is not retired while the new one is off", async () => {
    const dir = folder({ working: 1 });
    const { verdict } = await checked(dir, registry(), registry({ oldRetired: true }));
    expect(verdict.problems).toEqual(["the old engine is retired and the new one is not switched on"]);
  });

  it("ENG-12@engine AC14: a new silent error in «from-imports» is red and the shares of «working» do not change", async () => {
    const dir = folder({ working: 2, "from-imports": 1 });
    const was = registry();
    const is = registry({
      today: engine("today", (n) =>
        n === "from-imports-0.csv" ? { operations: [{ ...answer().operations[0]!, amount: "-11.00" }] } : {},
      ),
    });
    const { base, reports, verdict } = await checked(dir, was, is);
    expect(verdict.problems).toEqual(["from-imports-0.csv: new silent error: amount 0 → 1"]);
    expect(reports.today!.groups.working).toEqual((await measureEngines(dir, was)).today!.groups.working);
    expect(reports.today!.rates).toEqual(base.rates);
  });

  it("ENG-12@engine FR 10: a silent error of a switched-on engine in a named group is red though its baseline has it", async () => {
    const dir = folder({ "from-imports": 1, "new-held-out": 1 });
    const wrong = engine("next", (n) =>
      n === "from-imports-0.csv" ? { operations: [{ ...answer().operations[0]!, amount: "-11.00" }] } : {},
    );
    const on = registry({ next: wrong, switchedOn: true });
    expect((await checked(dir, on, on)).verdict.problems).toEqual([
      "next: from-imports-0.csv: silent error in money or facts: amount 1",
    ]);
  });

  it("ENG-12@engine FR 14: once the old engine is retired a silent error in the control group is red though its baseline has it", async () => {
    const dir = folder({ working: 1, "new-held-out": 1 });
    const silent = engine("next", (n) =>
      n === "new-held-out-0.csv" ? { operations: [{ ...answer().operations[0]!, amount: "-11.00" }] } : {},
    );
    const kept = registry({ next: silent, switchedOn: true });
    const missed = "next: group new-held-out: silent error in money or facts: amount 1";
    expect((await checked(dir, kept, kept)).verdict).toMatchObject({ problems: [], pending: [missed] });
    const alone = { ...kept, oldRetired: true };
    expect((await checked(dir, alone, alone)).verdict.problems).toEqual([missed]);
  });

  it("ENG-12@engine FR 14: both engines are measured on the same files and printed beside each other", async () => {
    const dir = folder({ working: 2 });
    const both = registry({
      next: engine("next", (n) => (n === "working-0.csv" ? { outcome: "one-tap" } : {})),
    });
    const reports = await measureEngines(dir, both);
    expect(sideBySide(reports).filter((l) => l.startsWith("group") || l.startsWith("working"))).toEqual([
      "group | measure | today | next",
      "working | files | 2 | 2",
      "working | silent files (errors) | 0 (0) | 0 (0)",
      "working | endings none / one-tap / several / rules / not-read | 2 / 0 / 0 / 0 / 0 | 1 / 1 / 0 / 0 / 0",
      "working | balance reconciled | 100,0 % (2/2) | 100,0 % (2/2)",
      "working | profile first | 100,0 % (2/2) | 100,0 % (2/2)",
    ]);
  });

  it("ENG-12@engine FR 14: each engine has its section of the baseline, and neither may be left out", async () => {
    const dir = folder({ working: 1 });
    const both = registry({ next: engine("next") });
    const { base, reports } = await checked(dir, both, both);
    expect(Object.keys(base.engines ?? {})).toEqual(["next"]);
    expect(checkEngines({ ...base, engines: {} }, both, reports).problems).toEqual([
      "next: not in the baseline — rewrite the baseline",
    ]);
    expect(checkEngines(base, registry(), reports).problems).toEqual([
      "next: in the baseline, not in the registry",
    ]);
    await expect(measureEngines(dir, registry({ next: engine("today") }))).rejects.toThrow("two engines");
  });
});

describe("what an engine does not say about itself", () => {
  it.each([
    ["the first offered reading is wrong, a later one right", [[wrong], [operation]], 0],
    ["nothing is offered", [], 0],
    ["a row is missing from the first", [[]], 0],
    ["the first is right but for its marks", [[{ ...operation, covers: ["amount" as const] }]], 1],
    ["a wrong first is marked as doubtful", [[{ ...wrong, covers: ["amount" as const] }]], 0],
  ])("ENG-12@engine FR 10: the measure compares the first reading itself: %s", async (_, offered, part) => {
    const dir = folder({ "new-held-out": 1 });
    const reports = await measureEngines(dir, registry({ today: engine("today", () => ({ offered })) }));
    expect(reports.today!.rates.profile).toEqual({ part, whole: 1 });
  });

  it("ENG-12@engine AC8: an engine cannot shrink the known formats: only a file's own mark does", async () => {
    const failing = engine("today", (n) => (n === "working-0.csv" ? { balance: "unverified" } : {}));
    const rate = async (marks: Record<string, object>) =>
      (await measureEngines(folder({ working: 2 }, marks), registry({ today: failing }))).today!.rates
        .balance;
    expect(await rate({})).toEqual({ part: 1, whole: 2 });
    expect(await rate({ "working-0.csv": { knownFormat: false } })).toEqual({ part: 1, whole: 1 });
  });

  it.each(["false", null, 0])(
    "ENG-12@engine FR 10: the mark knownFormat %j is red and named",
    async (bad) => {
      const dir = folder({ working: 1 }, { "working-0.csv": { knownFormat: bad } });
      await expect(measureEngines(dir, registry())).rejects.toThrow(
        "working-0.csv: knownFormat is neither true nor false",
      );
    },
  );
});

describe("the rates over the files of both sets", () => {
  const failing = (names: readonly string[]) => engine("today", unverified(names));
  /** The baseline of one folder and engine, then the check of another. */
  async function across(was: string, before: Engine, is: string, after: Engine) {
    const empty = { files: {}, totals: {}, damaged: {}, rates: { balance: null, profile: null } };
    const old = registry({ today: before });
    const base = rewriteOf(empty, old, await measureEngines(was, old)).written;
    const now = registry({ today: after });
    const reports = await measureEngines(is, now);
    return { base, check: checkEngines(base, now, reports), rewrite: rewriteOf(base, now, reports) };
  }
  const fall = (lines: readonly string[]) => lines.filter((l) => l.includes(" fell: "));

  it("ENG-12@engine FR 10: a harder file added is no fall and does not refuse the rewrite", async () => {
    const after = failing(["working-2.csv"]);
    const got = await across(folder({ working: 2 }), failing([]), folder({ working: 3 }), after);
    expect(got.check.problems).toEqual(["working-2.csv: not in the baseline — rewrite the baseline"]);
    expect(got.rewrite.refused).toEqual([]);
  });

  it("ENG-12@engine FR 10: a fall on the common files is red though added or removed files hide it", async () => {
    const after = failing(["working-1.csv"]);
    for (const [was, is] of [
      [3, 6],
      [6, 3],
    ] as const) {
      const got = await across(folder({ working: was }), failing([]), folder({ working: is }), after);
      const line = "balance reconciled fell: 100,0 % (3/3) → 66,6 % (2/3)";
      expect(fall(got.check.problems)).toEqual([line]);
      expect(got.rewrite.refused).toEqual(["working-1.csv: no longer «Перевірено»", line]);
    }
  });

  it("ENG-12@engine FR 2: the control group is compared as a whole and no file of it is in the baseline", async () => {
    const dir = () => folder({ working: 1, "new-held-out": 2 });
    const same = await across(dir(), failing([]), dir(), failing(["new-held-out-1.csv"]));
    expect(fall(same.check.problems)).toEqual(["balance reconciled fell: 100,0 % (3/3) → 66,6 % (2/3)"]);
    expect(JSON.stringify(same.base)).not.toContain("new-held-out-");
    expect(same.check.notes).toEqual([]);
  });

  it.each([3, 1])(
    "ENG-12@engine FR 2: a control group of another composition (%i files) is not compared, and it is said",
    async (n) => {
      const after = engine("today", (name) =>
        name.startsWith("new-held-out") ? { offered: [], balance: "unverified" } : {},
      );
      const got = await across(
        folder({ working: 1, "new-held-out": 2 }),
        failing([]),
        folder({ working: 1, "new-held-out": n }),
        after,
      );
      expect(fall(got.check.problems)).toEqual([]);
      expect(got.rewrite.refused).toEqual([]);
      const note = [
        "group new-held-out: composition changed, its rates are not compared: " +
          `balance reconciled 100,0 % (2/2) → 0,0 % (0/${n}), profile first 100,0 % (2/2) → 0,0 % (0/${n})`,
      ];
      expect(got.check.notes).toEqual(note);
      expect(got.rewrite.notes).toEqual(note);
    },
  );

  it("ENG-12@engine FR 2: a file of the control group replaced by another is red until a rewrite", async () => {
    const other = folder({ "new-held-out": 1 }, { "new-held-out-0.csv": {} });
    writeFileSync(join(other, "new-held-out-0.csv"), "new-held-out-9");
    const got = await across(folder({ "new-held-out": 1 }), failing([]), other, failing([]));
    expect(got.check.problems).toEqual(["group new-held-out: composition changed — rewrite the baseline"]);
  });

  it("ENG-12@engine FR 10: a profile rate no longer measured is a fall even in a changed control group", async () => {
    const got = await across(
      folder({ "new-held-out": 1 }),
      failing([]),
      folder({ "new-held-out": 2 }),
      engine("today", () => ({ offered: null })),
    );
    expect(fall(got.check.problems)).toEqual(["profile first fell: 100,0 % (1/1) → «не міряється»"]);
  });

  it.each([
    ["marked out of the known formats", { knownFormat: false }],
    ["left without balances", { opening: undefined, closing: undefined }],
  ])("ENG-12@engine FR 10: a control file %s is red, not a silent pass", async (_, mark) => {
    const marked = folder({ "new-held-out": 2 }, { "new-held-out-1.csv": mark });
    const after = failing(["new-held-out-1.csv"]);
    const got = await across(folder({ "new-held-out": 2 }), failing([]), marked, after);
    expect(got.check.problems).toEqual(["group new-held-out: composition changed — rewrite the baseline"]);
    expect(got.check.notes).toEqual([
      expect.stringContaining("balance reconciled 100,0 % (2/2) → 100,0 % (1/1)"),
    ]);
  });

  it("ENG-12@engine FR 10: a working file no longer «Перевірено» is a fall though another one hides it", async () => {
    const dir = () => folder({ working: 2 });
    const got = await across(dir(), failing(["working-0.csv"]), dir(), failing(["working-1.csv"]));
    const line = "working-1.csv: no longer «Перевірено»";
    expect(got.check.problems).toEqual(["working-0.csv: now «Перевірено» — rewrite the baseline", line]);
    expect(got.rewrite.refused).toEqual([line]);
  });

  it("ENG-12@engine FR 10: a working file that became «Перевірено» is kept by a rewrite", async () => {
    const dir = () => folder({ working: 1 });
    const got = await across(dir(), failing(["working-0.csv"]), dir(), failing([]));
    expect(got.check.problems).toEqual(["working-0.csv: now «Перевірено» — rewrite the baseline"]);
    expect(got.rewrite.refused).toEqual([]);
  });

  it("ENG-12@engine FR 10: a working file that enters or leaves the balance rate needs a rewrite", async () => {
    const marked = folder({ working: 1 }, { "working-0.csv": { knownFormat: false } });
    const got = await across(marked, failing([]), folder({ working: 1 }), failing([]));
    expect(got.check.problems).toEqual([
      "working-0.csv: in or out of the balance rate — rewrite the baseline",
    ]);
  });
});
