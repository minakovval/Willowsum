// ENG-08@engine FR 13: the hand-off of an answer's audit carries as much as the audit entry takes. Invented.
import { expect, it } from "vitest";

import { enqueueHandOff } from "./job.ts";

it("ENG-08@engine FR 13: an answer of many fields with long values is handed to the audit", async () => {
  let queued = 0;
  const q = {
    householdId: "00000000-0000-4000-8000-000000000001",
    query: async () => (queued++, { rows: [], rowCount: 1 }),
  };
  await enqueueHandOff(q as never, {
    entityId: "00000000-0000-4000-8000-000000000002",
    actorAccountId: "00000000-0000-4000-8000-000000000003",
    action: "update",
    changeId: "00000000-0000-4000-8000-000000000004",
    changes: Array.from({ length: 200 }, (_, at) => ({
      field: `files.answers.t${at}.direction`,
      before: null,
      after: "x".repeat(1000),
    })),
  });
  expect(queued).toBeGreaterThan(0);
});
