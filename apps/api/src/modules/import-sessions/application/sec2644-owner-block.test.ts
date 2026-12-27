// Security review of #2644: ENG-08@engine FR 13. Everything here is invented.
import { expect, it } from "vitest";

import { shapedAnswers } from "../../file-parsers/index.ts";
import { auditedAnswers } from "./engine-answers.ts";

it("ENG-08@engine FR 13: a number or a word in an owner's block place is not told", () => {
  const given = { accounts: { owners: { "4111111111111111": "skip", Netflix: "skip" } } };
  const told = auditedAnswers({}, shapedAnswers(given, []), []);
  expect(told).toEqual([
    { field: "files.answers.file.owners", before: null, after: "other=skip,other=skip" },
  ]);
});
