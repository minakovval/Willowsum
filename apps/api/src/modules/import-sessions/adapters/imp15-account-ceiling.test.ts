import { describe, expect, it } from "vitest";
import type { StatementOptions, StatementParser } from "../../file-parsers/index.ts";
import { ParseRefused, withRecipe, type ParseRecipe } from "../application/index.ts";
import { MAX_FILE_ACCOUNTS } from "../domain/parse.ts";
import { parsePorts, storageRejection, type ParseModules } from "./parse-ports.ts";
import { parseRefusal, ROWS_TOO_LARGE, sealedRowsOf } from "../application/parse.ts";

/**
 * IMP-15@main-flows FR 4 (#1629, #1635): the ceiling of accounts per file is checked where every read of a statement
 * passes — the first parse and the re-parse. The worker's answer is the test's: it returns more accounts than the
 * worker's own cap of 50 would let through (the boundary does not trust it).
 */
const HOUSEHOLD = "00000000-0000-4000-8000-0000000000f1";
const answerWith = (n: number) =>
  ({
    checks: {
      accounts: {
        source: "column",
        unassigned: 0,
        accounts: Array.from({ length: n }, (_, i) => ({ key: `a${i}` })),
      },
    },
    events: { events: [] },
  }) as never;
const portsFor = (n: number) =>
  parsePorts({
    parser: { parse: async () => answerWith(n) } as unknown as StatementParser,
  } as unknown as ParseModules);
const statement = {} as StatementOptions;
const recipe = { options: {}, binding: null } as unknown as ParseRecipe;

describe("IMP-15@main-flows FR 4: more than 200 accounts in one file are refused whole at the parse boundary", () => {
  it("IMP-15@main-flows FR 4: the first parse of a file with 201 accounts is refused, 200 pass", async () => {
    await expect(
      portsFor(MAX_FILE_ACCOUNTS + 1).parse(HOUSEHOLD, new Uint8Array(), {}, statement, null),
    ).rejects.toMatchObject({
      name: "ParseRefused",
      code: "TOO_MANY_ACCOUNTS",
    });
    await expect(
      portsFor(MAX_FILE_ACCOUNTS).parse(HOUSEHOLD, new Uint8Array(), {}, statement, null),
    ).resolves.toBeDefined();
  });

  it("IMP-15@main-flows FR 4: the re-parse path (a recipe's read) refuses 201 accounts the same way", async () => {
    const refused = withRecipe(
      portsFor(MAX_FILE_ACCOUNTS + 1),
      HOUSEHOLD,
      new Uint8Array(),
      statement,
      recipe,
    );
    await expect(refused).rejects.toBeInstanceOf(ParseRefused);
    await expect(refused).rejects.toMatchObject({ code: "TOO_MANY_ACCOUNTS" });
    await expect(
      withRecipe(portsFor(MAX_FILE_ACCOUNTS), HOUSEHOLD, new Uint8Array(), statement, recipe),
    ).resolves.toBeDefined();
  });
});

describe("IMP-15@main-flows FR 7: rows over what one import stores are a refusal by size, not a damaged file", () => {
  const sealed = (n: number) =>
    ({
      v: 1,
      reading: {},
      analysis: {},
      events: { events: Array.from({ length: n }, (_, i) => ({ row: i + 1 })) },
    }) as never;

  it("IMP-15@main-flows FR 7: the parsed rows over the stored ceiling are not sealed, the ones at it are", () => {
    const size = sealedRowsOf(sealed(10))!.length;
    expect(sealedRowsOf(sealed(10), size)).not.toBeNull();
    expect(sealedRowsOf(sealed(10), size - 1)).toBeNull();
  });

  it("IMP-15@main-flows FR 7: the refusal says the file is too large, names the wide format's ceiling and advises splitting; it is not «Файл пошкоджено»", () => {
    const r = parseRefusal(ROWS_TOO_LARGE, storageRejection);
    expect(r.status).toBe(422);
    expect(r.message.uk).toMatch(/завеликий для одного імпорту.*55 000.*Розділіть файл/);
    expect(r.message.en).toMatch(/too large for one import.*55,000.*Split the file/);
    expect(r.message.uk).not.toBe(parseRefusal("CORRUPTED", storageRejection).message.uk);
  });
});
