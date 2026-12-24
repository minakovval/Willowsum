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
function folder(spec: Record<string, number>): string {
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
        }),
      );
    }
  return dir;
}

const answer = (over: Partial<Reading> = {}): Reading => ({
  read: true,
  operations: [
    { ...row, account: null, declined: false, covers: [] } satisfies Reading["operations"][number],
  ],
  covers: [],
  outcome: "none",
  balance: "verified",
  knownFormat: true,
  profileFirst: true,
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

  it("ENG-12@engine AC8: 96,5 % of balances is red for a switched-on engine and exactly 97 % is green", async () => {
    const dir = folder({ working: 100, "new-held-out": 100 });
    const failing = (n: number) =>
      registry({
        next: engine("next", unverified(Array.from({ length: n }, (_, i) => `working-${i}.csv`))),
        switchedOn: true,
      });
    const red = await checked(dir, failing(7), failing(7));
    expect(red.verdict.problems).toEqual(["next: balance reconciled 96,5 % (193/200), at least 97 % wanted"]);
    const green = await checked(dir, failing(6), failing(6));
    expect(green.verdict.problems).toEqual([]);
  });

  it("ENG-12@engine FR 10: the balance rate is over files of a known format with balances, held-out profile over new-held-out", () => {
    const list = [
      file(),
      file({ verified: false }),
      file({ knownFormat: false, verified: false }),
      file({ balances: false, knownFormat: null, verified: false }),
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
    expect(balanceRate([...files(3), file({ knownFormat: null })])).toBeNull();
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
      today: engine("today", (n) => (n === "new-held-out-0.csv" ? { profileFirst: false } : {})),
    });
    const { base, reports, verdict } = await checked(dir, was, is);
    expect(verdict.problems).toEqual(["profile first fell: 100,0 % (1/1) → 0,0 % (0/1)"]);
    expect(rewriteOf(base, is, reports).refused).toEqual(verdict.problems);
  });

  it("ENG-12@engine FR 10: before the switch a missed limit is printed as not yet met, after it the check is red", async () => {
    const dir = folder({ working: 2 });
    const silent = engine("next", () => ({ knownFormat: null, profileFirst: null }));
    const off = registry({ next: silent });
    const before = await checked(dir, off, off);
    expect(before.verdict.problems).toEqual([]);
    const misses = [
      "next: balance reconciled «не міряється», at least 97 % wanted",
      "next: profile first «не міряється», at least 93 % wanted",
    ];
    expect(before.verdict.pending).toEqual(misses);
    const on = registry({ next: silent, switchedOn: true });
    expect((await checked(dir, on, on)).verdict.problems).toEqual(misses);
  });

  it("ENG-12@engine FR 10: a switched-on engine with no file to count is red", async () => {
    const dir = folder({ working: 1 });
    const on = registry({ next: engine("next", () => ({ knownFormat: false })), switchedOn: true });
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
