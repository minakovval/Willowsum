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
const altered = (
  change: (events: Awaited<ReturnType<SampleParser["parse"]>>["events"]["events"]) => unknown,
): SampleParser => ({
  async parse(b, o, s) {
    const real = await parser.parse(b, o, s);
    const events = structuredClone(real.events.events) as unknown as Parameters<typeof change>[0];
    change(events);
    return { ...real, events: { ...real.events, events } };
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
      (events[0] as { legs: { amount: string }[] }).legs[0]!.amount = "-120.05";
    });
    const result = await regressSample(wrongSum, file, bytes, EXPECTED);
    expect(result).toMatchObject({ silent: 1, problems: [{ kind: "amount", row: 2, silent: true }] });
  });

  it("IMP-10@PoC FR 9: a wrong sign, date or currency, a lost row and an invented row are silent; the same with a flag is not", async () => {
    const sign = altered((e) => ((e[2] as { legs: { amount: string }[] }).legs[0]!.amount = "-1500.00"));
    expect((await regressSample(sign, file, bytes, EXPECTED)).problems).toEqual([
      { kind: "sign", row: 4, silent: true },
    ]);
    const date = altered((e) => ((e[1] as { date: string }).date = "2026-03-15"));
    expect((await regressSample(date, file, bytes, EXPECTED)).problems).toEqual([
      { kind: "date", row: 3, silent: true },
    ]);
    const currency = altered((e) => ((e[3] as { legs: { currency: string }[] }).legs[0]!.currency = "USD"));
    expect((await regressSample(currency, file, bytes, EXPECTED)).problems).toEqual([
      { kind: "currency", row: 5, silent: true },
    ]);
    const lost = altered((e) => e.pop());
    expect((await regressSample(lost, file, bytes, EXPECTED)).problems).toEqual([
      { kind: "missing-row", row: 5, silent: true },
    ]);
    const invented = altered((e) => e.push({ ...e[0]!, row: 9 } as never));
    expect((await regressSample(invented, file, bytes, EXPECTED)).problems).toEqual([
      { kind: "extra-row", row: 9, silent: true },
    ]);
    const flagged = altered((e) => {
      (e[0] as { legs: { amount: string }[]; flags: string[] }).legs[0]!.amount = "-120.05";
      (e[0] as { flags: string[] }).flags = ["rate-mismatch"];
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

  it("IMP-10@PoC FR 9, AC8: the CI step passes on the library as it is and fails the build when a sample no longer reads as expected", () => {
    const run = (...args: string[]) =>
      spawnSync(process.execPath, [`${API}scripts/check-import-library.ts`, ...args], {
        encoding: "utf8",
        env: { PATH: process.env["PATH"] ?? "" },
      });
    const ok = run();
    expect(ok.status, ok.stderr).toBe(0);
    expect(ok.stdout).toContain("synthetic-test v1: 4 rows, 0 differences, 0 silent");
    expect(ok.stdout).toContain("library: 1 templates, 0 failing");
    const root = mkdtempSync(join(tmpdir(), "imp10-library-"));
    try {
      cpSync(`${API}import-library`, root, { recursive: true });
      const wrong = { rows: EXPECTED.rows.map((r) => (r.row === 3 ? { ...r, amount: "5.00" } : r)) };
      writeFileSync(join(root, "samples/synthetic-test.expected.json"), JSON.stringify(wrong));
      const bad = run("--root", root);
      expect(bad.status).toBe(1);
      expect(bad.stderr).toContain("SILENT_SIGN at row 3");
      expect(bad.stderr).not.toContain("Synthetic coffee");
      rmSync(join(root, "samples/synthetic-test.csv"));
      const missing = run("--root", root);
      expect(missing.status).toBe(1);
      expect(missing.stderr).toContain("NO_SAMPLE");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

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
