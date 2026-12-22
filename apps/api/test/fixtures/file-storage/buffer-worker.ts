// A worker that keeps about 200 MiB outside V8's heap (IMP-12@import FR 2): only a total memory limit sees it.
import { parentPort } from "node:worker_threads";

const kept: Uint8Array[] = [];
for (let i = 0; i < 20; i++) {
  kept.push(new Uint8Array(10 * 1024 * 1024).fill(1));
  await new Promise((resolve) => setTimeout(resolve, 20));
}
parentPort!.postMessage({ value: kept.length });
