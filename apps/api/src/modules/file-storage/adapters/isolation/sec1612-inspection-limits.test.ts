import { describe, expect, it, vi } from "vitest";
import type * as Isolated from "../../../../platform/process/isolated.ts";
import { INSPECTION_LIMITS } from "../../domain/index.ts";
import { csv } from "../../synthetic-files.ts";

/**
 * Security review of #1612 (owner, 2026-12-12, answer 3б; ARC-06@poc FR 4): the upload inspection runs with its own
 * limits (512 MiB, 60 s), not with the parse's 2 GiB / 10 min — the limits the inspector really hands to its worker.
 */
const seen = vi.hoisted(() => [] as unknown[]);
vi.mock("../../../../platform/process/isolated.ts", async (actual) => {
  const real = await actual<typeof Isolated>();
  return {
    ...real,
    runIsolated: (url: URL, data: unknown, transfer: readonly ArrayBuffer[], limits: unknown) => {
      seen.push(limits);
      return real.runIsolated(url, data, transfer, limits as Parameters<typeof real.runIsolated>[3]);
    },
  };
});

describe("Security review of #1612: the inspection worker's own limits", () => {
  it("ARC-06@poc FR 4: an inspector made with no options runs its worker at 512 MiB and 60 s", async () => {
    const { isolatedInspector } = await import("./run.ts");
    await expect(isolatedInspector().inspect(csv())).resolves.toMatchObject({ format: "csv" });
    expect(seen).toEqual([{ memoryMb: 512, timeoutMs: 60_000 }]);
    expect(INSPECTION_LIMITS).toEqual({ memoryMb: 512, timeoutMs: 60_000 });
  });
});
