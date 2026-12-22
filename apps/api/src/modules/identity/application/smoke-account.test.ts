import { describe, expect, it } from "vitest";
import { ensureSmokeAccount, type SmokeAccountDeps } from "./smoke-account.ts";

/** CICD-05@cloud FR 4: the address is taken between the look-up and the insert (another run, or a sign-up). */
describe("CICD-05@cloud FR 4: the smoke account when the address is taken meanwhile", () => {
  const run = async (releaseCheck: boolean) => {
    let row: { id: string; passwordHash: string; releaseCheck: boolean } | null = null;
    const created: string[] = [];
    const deps: SmokeAccountDeps = {
      store: {
        transaction: (work) =>
          work({
            find: () => Promise.resolve(row),
            insert: () => {
              row = { id: "the-other", passwordHash: "hash", releaseCheck };
              return Promise.resolve(null);
            },
          }),
      },
      hasher: { hash: () => Promise.resolve("hash"), verify: () => Promise.resolve(true) },
      now: () => 0,
      created: (id) => Promise.resolve(void created.push(id)),
    };
    const result = await ensureSmokeAccount(deps, {
      email: "smoke@example.invalid",
      password: "a synthetic long password",
      displayName: "Перевірка випуску",
    });
    return { result, created };
  };

  it("CICD-05@cloud FR 4: the other run's smoke account is taken as it is, with no second audit entry", async () => {
    expect(await run(true)).toEqual({
      result: { kind: "ready", accountId: "the-other", created: false },
      created: [],
    });
  });

  it("CICD-05@cloud FR 4: a sign-up that won the address is refused", async () => {
    expect(await run(false)).toEqual({ result: { kind: "refused", reason: "not-ours" }, created: [] });
  });
});
