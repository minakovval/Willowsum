import { describe, expect, it } from "vitest";
import { ApiProblem } from "../../../../platform/http/problem.ts";
import { inViews } from "./routes.ts";

const failing = (error: unknown) => ({
  inHousehold: async <T>(): Promise<T> => {
    throw error;
  },
});

describe("DAT-01@accounts FR 7: two saves of one name at once", () => {
  it("DAT-01@accounts FR 7: the unique index's refusal of a taken name is 409 SAVED_VIEW_NAME_TAKEN; any other error is passed on", async () => {
    const taken = await inViews(failing({ code: "23505", constraint: "views_name" }), async () => 1).catch(
      (e: unknown) => e,
    );
    expect(taken).toBeInstanceOf(ApiProblem);
    expect((taken as ApiProblem).code).toBe("SAVED_VIEW_NAME_TAKEN");
    const other = { code: "23505", constraint: "views_pkey" };
    await expect(inViews(failing(other), async () => 1)).rejects.toBe(other);
    const plain = new Error("connection lost");
    await expect(inViews(failing(plain), async () => 1)).rejects.toBe(plain);
    await expect(inViews({ inHousehold: async (work) => work({} as never) }, async () => 7)).resolves.toBe(7);
  });
});
