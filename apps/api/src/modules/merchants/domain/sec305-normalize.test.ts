import { Worker } from "node:worker_threads";
import { describe, expect, it } from "vitest";
import { MERCHANT_NAME_MAX, normalizeDescription } from "./index.ts";

/**
 * Security review of PR #305 (BUD-14 a): a bank description is untrusted text (a payer chooses the name of a transfer,
 * a user types a counterparty of up to 200 characters), and every description of a space is normalised on each
 * GET /v1/merchants in the API process. Normalising one must take bounded time and give a row the schema accepts.
 */
describe("BUD-14@PoC FR 1: normalising an untrusted bank description stays bounded", () => {
  // On e038a3d this one takes ~2 s; the 200-character ones never finish (the API process hangs).
  const crafted: [string, string][] = [
    ["1234 + 34 stars + a", `1234${"*".repeat(34)}a`],
    ["1234 + 195 stars + a", `1234${"*".repeat(195)}a`],
    ["199 stars + a", `${"*".repeat(199)}a`],
    ["199 X + !", `${"X".repeat(199)}!`],
    ["1234 + x- x97 + a", `1234 ${"x-".repeat(97)}a`],
    ["199 bullets + Z", `${"•".repeat(199)}Z`],
    ["*X x99 + -a", `${"*X".repeat(99)}-a`],
  ];

  /**
   * Why a worker: normalizeDescription is synchronous, so a regression to catastrophic backtracking blocks the event
   * loop and Vitest's own timeout never fires; the run hangs until the CI job limit. The measurement therefore runs
   * in a worker_threads Worker that the test terminates after DEADLINE_MS, so the failure is a clear assertion.
   *
   * Why a ratio and not a fixed 100 ms: a fixed wall-clock bound measures the CI machine as much as the code, and a
   * full run (many test files in parallel) stretched a normal ~0.02 ms call past it. The property is measured
   * relative to a linear baseline taken in the same process at the same moment: a benign description of the same
   * length (200 characters, no masks), whose cost is one pass over the text. Load slows the baseline and the crafted
   * input alike, so the ratio does not move. Catastrophic backtracking is thousands of times slower than the baseline
   * (about 2 s against 0.02 ms on e038a3d, and the 200-character ones never finish).
   * Why 50x (not 200x): the slowest crafted input of the current code is about 10x the baseline (review of #1196), so
   * 50x leaves 5x of headroom for noise, yet a quadratic regression (tens of thousands of steps against a baseline of
   * one pass) lands above it. A length-doubling check (100 against 200 characters, bound 3x) was tried and rejected:
   * the current patterns already cost 3x to 6x per doubling on some inputs, so it fails on unchanged code, and
   * production code is out of scope here.
   * Noise is cut by timing a batch of calls (clock resolution) and taking the median of 9 interleaved rounds
   * (a pause from the scheduler or GC hits one round, not the median).
   */
  const BATCH = 20;
  const ROUNDS = 9;
  const MAX_RATIO = 50;
  const DEADLINE_MS = 10_000;
  const benign = `Synth Shop ${"coffee ".repeat(40)}`.slice(0, 200);

  const WORKER_SOURCE = `
    const { parentPort, workerData } = require("node:worker_threads");
    const { BATCH, ROUNDS, benign, description, normalizeUrl } = workerData;
    import(normalizeUrl).then(({ normalizeDescription }) => {
      const timeBatch = (d, batch) => {
        const started = performance.now();
        for (let i = 0; i < batch; i++) normalizeDescription(d);
        return performance.now() - started;
      };
      const median = (v) => [...v].sort((x, y) => x - y)[Math.floor(v.length / 2)];
      timeBatch(benign, BATCH); // warm-up: the first calls compile the patterns
      timeBatch(description, 1);
      const baselines = [], full = [];
      for (let round = 0; round < ROUNDS; round++) {
        baselines.push(timeBatch(benign, BATCH));
        full.push(timeBatch(description, BATCH));
      }
      parentPort.postMessage({
        ratio: median(full) / Math.max(median(baselines), 0.001),
      });
    });
  `;

  const measure = async (description: string): Promise<{ ratio: number } | "deadline"> => {
    const worker = new Worker(WORKER_SOURCE, {
      eval: true,
      workerData: {
        BATCH,
        ROUNDS,
        benign,
        description,
        normalizeUrl: new URL("./normalize.ts", import.meta.url).href,
      },
    });
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        new Promise<{ ratio: number }>((resolve, reject) => {
          worker.once("message", resolve);
          worker.once("error", reject);
        }),
        new Promise<"deadline">((resolve) => {
          timer = setTimeout(() => resolve("deadline"), DEADLINE_MS);
        }),
      ]);
    } finally {
      clearTimeout(timer);
      await worker.terminate();
    }
  };

  it.each(crafted)(
    "BUD-14@PoC FR 1: a crafted description «%s» of 200 characters is normalised within 50x of a benign one, and before the deadline",
    async (_label, description) => {
      expect(description.length).toBeLessThanOrEqual(200);
      expect(benign.length).toBe(200);
      const result = await measure(description);
      expect(
        result,
        `normalisation did not finish within ${DEADLINE_MS} ms (catastrophic backtracking?)`,
      ).not.toBe("deadline");
      expect((result as { ratio: number }).ratio).toBeLessThan(MAX_RATIO);
    },
    DEADLINE_MS + 5000,
  );

  it("BUD-14@PoC FR 1: card masks are still dropped after the fix", () => {
    expect(normalizeDescription("OKKO **1234")?.name).toBe("Okko");
    expect(normalizeDescription("XXXX4321 NOVA POSHTA")?.name).toBe("Nova Poshta");
    expect(normalizeDescription("444111******1234 ROZETKA")?.name).toBe("Rozetka");
    expect(normalizeDescription("SYNTH SHOP XX-XX-1234")?.name).toBe("Synth Shop");
  });

  it("BUD-14@PoC FR 1: any description of up to 200 characters gives a name and a key the schema accepts", () => {
    let seed = 305;
    const next = () => (seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31;
    const alphabet = [
      "*",
      "X",
      "x",
      "•",
      "-",
      " ",
      "1",
      "9",
      "İ",
      "ﷺ",
      "ß",
      "Ä",
      "a",
      "Z",
      "‮",
      "😀",
      "ТОВ ",
      "PAYPAL *",
    ];
    for (let i = 0; i < 2000; i++) {
      let s = "";
      while (s.length < 1 + Math.floor(next() * 200)) s += alphabet[Math.floor(next() * alphabet.length)]!;
      s = s.slice(0, 200);
      const m = normalizeDescription(s);
      if (m === null) continue;
      expect([...m.name].length).toBeGreaterThanOrEqual(1);
      expect([...m.name].length).toBeLessThanOrEqual(MERCHANT_NAME_MAX);
      expect([...m.key].length).toBeGreaterThanOrEqual(1);
      expect([...m.key].length).toBeLessThanOrEqual(200);
    }
  });
});
