import { describe, expect, it } from "vitest";
import { ApiProblem } from "../../../../platform/http/problem.ts";
import { UploadMemoryBusyError } from "../../../file-storage/index.ts";
import { refusal } from "./routes.ts";

describe("upload memory in use (IMP-19 follow-up #1627, owner decision 2026-12-18)", () => {
  it("IMP-19 follow-up: the shared upload memory in use is 429 RATE_LIMITED with Retry-After of a minute", () => {
    const problem = refusal(new UploadMemoryBusyError());
    expect(problem).toBeInstanceOf(ApiProblem);
    expect(problem).toMatchObject({ code: "RATE_LIMITED", retryAfterS: 60 });
  });
});
