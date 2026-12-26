// The statement of a corrected error file (IMP-14@import FR 4) for the origin of an operation and the original's page:
// the whole file is read, so it is read in a worker thread, never on the API's own. It answers once; it never logs.
import { parentPort, workerData } from "node:worker_threads";
import { answerFromWorker } from "../../../platform/process/isolated.ts";
import { readCorrectedErrorFile } from "../domain/error-file-profile.ts";

await answerFromWorker(
  (message) => parentPort!.postMessage(message),
  () => readCorrectedErrorFile((workerData as { bytes: Uint8Array }).bytes)?.statement ?? null,
  () => "CORRUPTED",
);
