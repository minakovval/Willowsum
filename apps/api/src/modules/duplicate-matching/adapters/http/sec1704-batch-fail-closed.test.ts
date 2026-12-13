import { describe, expect, it } from "vitest";
import { ApiProblem } from "../../../../platform/http/problem.ts";
import type { ProtectedContext } from "../../../../platform/http/route.ts";
import { listDuplicatesRoute } from "./routes.ts";
import { createDuplicateMatchingServices } from "./services.ts";

/**
 * Security review of PR #1704: `?batchId=` is listed only when the batch directory says the batch is the space's. A
 * wiring without the directory must not skip the check (fail closed: 404), and the read is never reached. Synthetic.
 */
const HOUSEHOLD = "00000000-0000-4000-8000-0000000017d1";
const BATCH = "00000000-0000-4000-8000-0000000017d2";
let reads = 0;
const deps = {
  candidates: {
    candidatePairs: async () => {
      reads += 1;
      return [];
    },
  },
} as never;
const ctxWith = (batches?: { known(h: string, b: string): Promise<boolean> }) =>
  ({
    principal: { householdId: HOUSEHOLD, scoped: false },
    services: createDuplicateMatchingServices(deps, undefined, batches),
  }) as unknown as ProtectedContext;

async function problemOf(run: () => Promise<unknown>): Promise<unknown> {
  try {
    await run();
  } catch (error) {
    return error;
  }
  return null;
}

describe("sec1704: the batch of «Лишилось вирішити» is checked or not found", () => {
  it("FIN-03@main-flows FR 5: without the batch directory a `?batchId=` is 404 and nothing is read", async () => {
    reads = 0;
    const error = await problemOf(() =>
      listDuplicatesRoute.handler({ query: { batchId: BATCH } } as never, ctxWith()),
    );
    expect(error).toBeInstanceOf(ApiProblem);
    expect((error as ApiProblem).code).toBe("NOT_FOUND");
    expect(reads).toBe(0);
  });

  it("FIN-03@main-flows FR 5: a batch the directory does not know is 404 and nothing is read; one it knows is listed", async () => {
    reads = 0;
    const unknown = await problemOf(() =>
      listDuplicatesRoute.handler(
        { query: { batchId: BATCH } } as never,
        ctxWith({ known: async () => false }),
      ),
    );
    expect((unknown as ApiProblem).code).toBe("NOT_FOUND");
    expect(reads).toBe(0);
    const ok = await listDuplicatesRoute.handler(
      { query: { batchId: BATCH } } as never,
      ctxWith({ known: async (h, b) => h === HOUSEHOLD && b === BATCH }),
    );
    expect(ok).toMatchObject({ count: 0 });
    expect(reads).toBe(1);
  });
});
