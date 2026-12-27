// Security review of #2643: ENG-08@engine FR 6, FR 13. Everything here is invented.
import { describe, expect, it } from "vitest";

import type { EngineAnswers } from "../../file-parsers/index.ts";
import { shapedAnswers } from "../../file-parsers/index.ts";
import { parsePorts, type ParseModules } from "../adapters/parse-ports.ts";
import { AnswersRefused, answersPlain, auditedAnswers, withAnswer } from "./engine-answers.ts";
import { storedAnswers } from "./parse.ts";

const told = (given: unknown) => JSON.stringify(auditedAnswers({}, shapedAnswers(given, []), []));

describe("ENG-08@engine FR 13: the audit of answers of a person's own making", () => {
  it("ENG-08@engine FR 13: a letter before a long number does not carry it", () => {
    expect(told({ tables: { "1": { number: "A4111111111111111" } } })).not.toContain("41111");
  });
  it("ENG-08@engine FR 13: a number in the table's place is not told", () => {
    expect(told({ tables: { "4111111111111111": { year: 2026 } } })).not.toContain("4111111111111111");
  });
  it("ENG-08@engine FR 13: a grouped account number is not told", () => {
    expect(told({ tables: { "1": { number: "UA21-3223-1300-0002" } } })).not.toContain("3223-1300");
  });
  it("ENG-08@engine FR 13: a word that is no code is not told", () => {
    expect(told({ tables: { "1": { states: [{ value: "x", meaning: "Netflix" }] } } })).not.toContain(
      "Netflix",
    );
  });
});

describe("ENG-08@engine FR 6: kept answers are not lost in silence", () => {
  it("ENG-08@engine FR 6: lists merged over the reader's bound are still read back", async () => {
    const list = (from: number): EngineAnswers => ({
      tables: {
        "1": {
          recordClasses: Array.from({ length: 600 }, (_, i) => ({ record: from + i, value: "operation" })),
        },
      },
    });
    let answers: EngineAnswers;
    try {
      ({ answers } = withAnswer(list(0), { set: list(600) }));
    } catch (error) {
      // Refused aloud is as good as kept.
      expect(error).toBeInstanceOf(AnswersRefused);
      return;
    }
    const read = await storedAnswers(
      { engineAnswers: async () => answersPlain(answers) },
      { open: async (_household, _purpose, sealed) => sealed },
      "space",
      "file",
    );
    expect(read.tables).toEqual(answers.tables);
  });
});

describe("IMP-15@main-flows FR 4: both readings in one turn", () => {
  it("IMP-15@main-flows FR 4: a file with over 200 accounts is refused there too", async () => {
    const accounts = Array.from({ length: 201 }, () => ({}));
    const ports = parsePorts({
      readBoth: async () => ({ old: { checks: { accounts: { accounts } } }, engine: {} }),
    } as unknown as ParseModules);
    await expect(
      ports.readBoth!("space", new Uint8Array(), {}, { uploadedOn: "2026-07-01", account: null }, {}),
    ).rejects.toMatchObject({ code: "TOO_MANY_ACCOUNTS" });
  });
});
