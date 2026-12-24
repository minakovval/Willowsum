import { expect, it } from "vitest";
import type { StatementChecks } from "../../file-parsers/index.ts";
import { checksWithout } from "../adapters/http/routes.ts";
import { maskedChecks } from "./decisions.ts";

/** IMP-08@main-flows FR 21, confirmation of #2413: the parse worker's answer is not trusted. Synthetic numbers. */
const kept = (numbers: unknown) =>
  maskedChecks({
    account: { reasons: [] },
    detected: { numbers },
  } as unknown as StatementChecks);
const full = ["5168", "1234", "1234", "9876"].join("");

it("IMP-08@main-flows FR 21: a full number from the worker is stored as its last 4 characters, at most 8 of them", () => {
  expect(kept([full, 5, null, `…${full}`]).detected).toEqual({ numbers: ["…9876", "…9876"] });
  expect(kept(Array(20).fill(full)).detected!.numbers).toHaveLength(8);
  expect(kept("5168").detected).toEqual({});
});

it("IMP-08@main-flows FR 21: the parse's answer has no numbers of the file in its checks", () => {
  expect(checksWithout(kept(["…1111", "…2222"]))).not.toHaveProperty("detected");
});
