import { describe, expect, it } from "vitest";
import { largeStatementCsv } from "@willowsum/synthetic";
import { isolatedStatementParser, StatementParseError } from "./index.ts";

/**
 * The measurement of IMP-19@main-flows FR 2 (plan row G9): a synthetic statement (`tools/synthetic`, never a real file)
 * at the ceilings goes through the real isolated parse worker with the production limits. It confirms that the file
 * of 100 000 rows, the file of 10 million cells and the file of 100 MB are parsed under the 10 minutes of the
 * ceiling, and prints what it measured. The bounds are the requirement's own (10 min ceiling, 5 min p95 target), far
 * above what a loaded runner needs, so the test does not depend on the machine's load.
 *
 * Run alone: `pnpm --filter @willowsum/api exec vitest run src/modules/file-parsers/imp19-large-file.test.ts`.
 */
const MiB = 1024 * 1024;
/** The ceilings of file-storage (`FILE_LIMITS.fileBytes`, `PARSE_CEILINGS.rows`; `timeoutMs` is `PARSE_LIMITS.timeoutMs` of file-parsers); their tests pin them to these. */
const FILE_LIMITS = { fileBytes: 100 * MiB };
const PARSE_CEILINGS = { rows: 100_000, timeoutMs: 600_000 };
const P95_TARGET_MS = 300_000;

async function measured(bytes: Buffer) {
  const started = performance.now();
  const parse = await isolatedStatementParser().parse(new Uint8Array(bytes));
  const ms = Math.round(performance.now() - started);
  return { parse, ms, resultBytes: Buffer.byteLength(JSON.stringify(parse)) };
}

const report = (what: string, bytes: Buffer, m: { ms: number; resultBytes: number }) =>
  console.info(
    `IMP-19 measurement · ${what}: file ${(bytes.length / MiB).toFixed(1)} MiB, parsed in ${m.ms} ms, result ${(m.resultBytes / MiB).toFixed(1)} MiB`,
  );

describe("IMP-19@main-flows FR 2: the ceilings are measured on a synthetic file", () => {
  it("IMP-19@main-flows FR 2, AC1: a table of 100 000 rows (the header and 99 999 transactions) is parsed in the worker well under the 5-minute target and the 10-minute ceiling", async () => {
    const bytes = largeStatementCsv({ rows: PARSE_CEILINGS.rows - 1 });
    expect(bytes.length).toBeLessThan(FILE_LIMITS.fileBytes);
    const m = await measured(bytes);
    report("100 000 rows", bytes, m);
    expect(m.parse.events.events).toHaveLength(PARSE_CEILINGS.rows - 1);
    expect(m.ms).toBeLessThan(P95_TARGET_MS);
    expect(m.ms).toBeLessThan(PARSE_CEILINGS.timeoutMs);
  }, 600_000);

  it("IMP-19@main-flows FR 2: a table of 10 million cells (100 000 rows of 99 columns) is parsed within the worker's memory and time ceilings", async () => {
    const bytes = largeStatementCsv({ rows: PARSE_CEILINGS.rows - 1, columns: 99 });
    expect(bytes.length).toBeLessThan(FILE_LIMITS.fileBytes);
    const m = await measured(bytes);
    report("10 million cells", bytes, m);
    expect(m.parse.events.events).toHaveLength(PARSE_CEILINGS.rows - 1);
    expect(m.ms).toBeLessThan(P95_TARGET_MS);
  }, 600_000);

  it("IMP-19@main-flows FR 2: a file of about 95 MiB (100 000 rows with long descriptions) is parsed and its answer fits the sealed ceiling", async () => {
    const bytes = largeStatementCsv({ rows: PARSE_CEILINGS.rows - 1, padding: 950 });
    expect(bytes.length).toBeGreaterThan(90 * MiB);
    expect(bytes.length).toBeLessThan(FILE_LIMITS.fileBytes);
    const m = await measured(bytes);
    report("95 MiB", bytes, m);
    expect(m.resultBytes).toBeLessThan(256 * MiB - 29);
    expect(m.ms).toBeLessThan(P95_TARGET_MS);
  }, 600_000);

  it("IMP-19@main-flows AC3: a table of 100 001 rows is refused by the row ceiling, not parsed", async () => {
    const bytes = largeStatementCsv({ rows: PARSE_CEILINGS.rows });
    const refusal = await isolatedStatementParser()
      .parse(new Uint8Array(bytes))
      .catch((e: unknown) => e);
    expect(refusal).toBeInstanceOf(StatementParseError);
    expect(refusal).toMatchObject({ code: "TABLE_LIMIT", ceiling: "rows" });
  }, 600_000);
});
