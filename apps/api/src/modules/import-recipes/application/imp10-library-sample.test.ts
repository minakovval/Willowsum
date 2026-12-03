import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { isolatedStatementParser } from "../../file-parsers/index.ts";
import {
  checkLibrarySource,
  readSample,
  regressSample,
  type ExpectedSample,
  type SampleParser,
} from "./index.ts";

const API = new URL("../../../../", import.meta.url).pathname;
const TEMPLATE = `${API}import-library/templates/synthetic-test.json`;
const SAMPLE = `${API}import-library/samples/synthetic-test.csv`;
const EXPECTED = JSON.parse(
  readFileSync(`${API}import-library/samples/synthetic-test.expected.json`, "utf8"),
) as ExpectedSample;

const checked = checkLibrarySource({
  file: "templates/synthetic-test.json",
  text: readFileSync(TEMPLATE, "utf8"),
});
if (!checked.ok) throw new Error("the synthetic template is invalid");
const { file } = checked.checked;
const bytes = new Uint8Array(readFileSync(SAMPLE));
const parser = isolatedStatementParser();

/** The engine after a «change»: its answer is altered, its flags are not. */
interface Mutable {
  row: number;
  date: string | null;
  currency: string | null;
  flags: string[];
  legs: { amount: string; currency: string | null }[];
}
// Every parse of the isolated parser starts a fresh worker (~0.25 s locally, several times that on a CI runner), and
// all the «altered» engines start from the same answer for the same bytes: the real parse is made once and shared.
let realParse: ReturnType<SampleParser["parse"]> | undefined;
const sharedParse: SampleParser["parse"] = (b, o, s) => (realParse ??= parser.parse(b, o, s));
const altered = (change: (events: Mutable[]) => unknown): SampleParser => ({
  async parse(b, o, s) {
    const real = await sharedParse(b, o, s);
    const events = structuredClone(real.events.events) as unknown as Mutable[];
    change(events);
    return { ...real, events: { ...real.events, events: events as unknown as typeof real.events.events } };
  },
});

describe("IMP-10@PoC FR 8: the check of a template on a sample", () => {
  it("IMP-10@PoC AC6: the first 50 rows, the totals by row state and the fingerprint match are shown for a synthetic sample", async () => {
    const report = await readSample(parser, file, bytes);
    expect(report.fingerprint).toMatchObject({
      matches: true,
      template: file.fingerprint,
      sample: file.fingerprint,
    });
    expect(report.similarity).toBe(1);
    expect(report.rowStates).toEqual({ ok: 4, flagged: 0, filtered: 0 });
    expect(report.warnings).toEqual([]);
    expect(report.tables).toHaveLength(1);
    expect(report.tables[0]!.rows[0]).toEqual({
      row: 2,
      date: "2026-03-13",
      amount: "-120.50",
      currency: "EUR",
      flags: [],
    });
  });

  it("IMP-10@PoC AC6: a long sample shows 50 rows of 60 and a changed format reports the fingerprint as different", async () => {
    const lines = ["Дата;Сума;Валюта;Опис"];
    for (let i = 0; i < 60; i++)
      lines.push(`${String((i % 15) + 13).padStart(2, "0")}.03.2026;-${i + 1},00;EUR;Synthetic ${i}`);
    const long = await readSample(parser, file, new TextEncoder().encode(lines.join("\n")));
    expect(long.tables[0]).toMatchObject({ rowCount: 60 });
    expect(long.tables[0]!.rows).toHaveLength(50);
    const other = await readSample(
      parser,
      file,
      new TextEncoder().encode(["Дата;Сума;Валюта;Опис;Баланс", "13.03.2026;-1,00;EUR;x;1,00"].join("\n")),
    );
    expect(other.fingerprint.matches).toBe(false);
    expect(other.fingerprint.sample).toMatch(/^fp1:/);
    expect(other.similarity).toBeLessThanOrEqual(1);
  });

  it("IMP-10@PoC AC6: the developer's script prints the rows and the match and keeps nothing (no database is used)", () => {
    const out = execFileSync(process.execPath, [`${API}scripts/check-import-template.ts`, TEMPLATE, SAMPLE], {
      encoding: "utf8",
      env: { PATH: process.env["PATH"] ?? "" },
    });
    expect(out).toContain("fingerprint: match");
    expect(out).toContain("rows: ok 4, flagged 0, filtered 0");
    expect(out).toContain("table 1: 4 rows, first 4");
    expect(out).toMatch(/2\t2026-03-13\t-120\.50\tEUR/);
  });
});

describe("IMP-10@PoC FR 9: the regression on the synthetic samples", () => {
  it("IMP-10@PoC FR 9: the shipped synthetic sample reads as expected — 0 silent critical errors", async () => {
    expect(await regressSample(parser, file, bytes, EXPECTED)).toEqual({ problems: [], silent: 0 });
  });

  it("IMP-10@PoC AC8: an engine change that gives a wrong amount without a flag is a silent critical error", async () => {
    const wrongSum = altered((events) => {
      events[0]!.legs[0]!.amount = "-120.05";
    });
    const result = await regressSample(wrongSum, file, bytes, EXPECTED);
    expect(result).toMatchObject({ silent: 1, problems: [{ kind: "amount", row: 2, silent: true }] });
  });

  it("IMP-10@PoC FR 9: an amount the engine prints without trailing zeros («-120.5» for «-120.50», as an Excel number cell gives it) is the same amount — no difference", async () => {
    const shorter = altered((events) => {
      events[0]!.legs[0]!.amount = "-120.5";
      events[2]!.legs[0]!.amount = "1500";
    });
    expect(await regressSample(shorter, file, bytes, EXPECTED)).toEqual({ problems: [], silent: 0 });
  });

  const silentProblem = async (change: (events: Mutable[]) => unknown) =>
    (await regressSample(altered(change), file, bytes, EXPECTED)).problems;

  it("IMP-10@PoC FR 9: a wrong sign is a silent critical error", async () => {
    expect(await silentProblem((e) => (e[2]!.legs[0]!.amount = "-1500.00"))).toEqual([
      { kind: "sign", row: 4, silent: true },
    ]);
  });

  it("IMP-10@PoC FR 9: a wrong date is a silent critical error", async () => {
    expect(await silentProblem((e) => (e[1]!.date = "2026-03-15"))).toEqual([
      { kind: "date", row: 3, silent: true },
    ]);
  });

  it("IMP-10@PoC FR 9: a wrong currency is a silent critical error", async () => {
    expect(await silentProblem((e) => (e[3]!.legs[0]!.currency = "USD"))).toEqual([
      { kind: "currency", row: 5, silent: true },
    ]);
  });

  it("IMP-10@PoC FR 9: a lost row is a silent critical error", async () => {
    expect(await silentProblem((e) => e.pop())).toEqual([{ kind: "missing-row", row: 5, silent: true }]);
  });

  it("IMP-10@PoC FR 9: an invented row is a silent critical error", async () => {
    expect(await silentProblem((e) => e.push({ ...e[0]!, row: 9 }))).toEqual([
      { kind: "extra-row", row: 9, silent: true },
    ]);
  });

  it("IMP-10@PoC FR 9: the same wrong amount with a flag is not silent", async () => {
    const flagged = altered((e) => {
      e[0]!.legs[0]!.amount = "-120.05";
      e[0]!.flags = ["rate-mismatch"];
    });
    expect(await regressSample(flagged, file, bytes, EXPECTED)).toMatchObject({
      silent: 0,
      problems: [{ kind: "amount", silent: false }],
    });
  });

  it("IMP-10@PoC FR 9: a fingerprint that no longer matches the sample, and a refused file, fail the run", async () => {
    const moved = { ...file, fingerprint: `fp1:${"0".repeat(64)}` };
    expect((await regressSample(parser, moved, bytes, EXPECTED)).problems).toEqual([
      { kind: "fingerprint", row: 0, silent: true },
    ]);
    const refusing: SampleParser = { parse: () => Promise.reject(new Error("refused")) };
    expect(await regressSample(refusing, file, bytes, EXPECTED)).toMatchObject({
      silent: 1,
      problems: [{ kind: "refused" }],
    });
  });

  /** Each test below spawns the library check over every template (6 with IMP-10 FR 11): over 5 s on a loaded runner. */
  const SPAWN_TIMEOUT = 30_000;

  const run = (...args: string[]) =>
    spawnSync(process.execPath, [`${API}scripts/check-import-library.ts`, ...args], {
      encoding: "utf8",
      env: { PATH: process.env["PATH"] ?? "" },
    });
  /** A copy of the library with the sample's expectations changed, removed after `check`. */
  const withLibraryCopy = (check: (root: string) => void) => {
    const root = mkdtempSync(join(tmpdir(), "imp10-library-"));
    try {
      cpSync(`${API}import-library`, root, { recursive: true });
      check(root);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  };

  it("IMP-10@PoC FR 9, AC8: the CI step passes on the library as it is", { timeout: SPAWN_TIMEOUT }, () => {
    const ok = run();
    expect(ok.status, ok.stderr).toBe(0);
    expect(ok.stdout).toContain("synthetic-test v1: 4 rows, 0 differences, 0 silent");
    // FR 11: the templates of the family's banks are in the run too (see imp10-bank-templates.test.ts).
    expect(ok.stdout).toContain("library: 6 templates, 0 failing");
  });

  it(
    "IMP-10@PoC FR 9, AC8: the CI step fails the build when a sample no longer reads as expected",
    { timeout: SPAWN_TIMEOUT },
    () => {
      withLibraryCopy((root) => {
        const wrong = { rows: EXPECTED.rows.map((r) => (r.row === 3 ? { ...r, amount: "5.00" } : r)) };
        writeFileSync(join(root, "samples/synthetic-test.expected.json"), JSON.stringify(wrong));
        const bad = run("--root", root);
        expect(bad.status).toBe(1);
        expect(bad.stderr).toContain("SILENT_SIGN at row 3");
        expect(bad.stderr).not.toContain("Synthetic coffee");
      });
    },
  );

  it(
    "IMP-10@PoC FR 9, AC8: the CI step fails the build when a sample file is missing",
    { timeout: SPAWN_TIMEOUT },
    () => {
      withLibraryCopy((root) => {
        rmSync(join(root, "samples/synthetic-test.csv"));
        const missing = run("--root", root);
        expect(missing.status).toBe(1);
        expect(missing.stderr).toContain("NO_SAMPLE");
      });
    },
  );

  it("IMP-10@PoC FR 2: every file of the repository's library folder passes the loader's own check", () => {
    const names = execFileSync("ls", [`${API}import-library/templates`], { encoding: "utf8" })
      .split("\n")
      .filter(Boolean);
    expect(names.length).toBeGreaterThan(0);
    for (const name of names)
      expect(
        checkLibrarySource({
          file: name,
          text: readFileSync(`${API}import-library/templates/${name}`, "utf8"),
        }).ok,
        name,
      ).toBe(true);
  });
});
