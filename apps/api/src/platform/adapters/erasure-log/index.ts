import type { ProviderMode } from "../port.ts";
import { ociErasureLog, unavailableErasureLog, type LiveErasureLogOptions } from "./live.ts";
import { localErasureLog, type LocalErasureLogOptions } from "./local.ts";
import type { ErasureLog } from "./port.ts";

export { ERASURE_LOG_PORT, erasureLogRecord } from "./port.ts";
export type { ErasureLog, ErasureLogRecord } from "./port.ts";
export { localErasureLog } from "./local.ts";
export type { LocalErasureLogOptions } from "./local.ts";
export {
  ERASURE_LOG_BUCKET_PATTERN,
  ERASURE_LOG_NAMESPACE_PATTERN,
  ERASURE_LOG_REGION_PATTERN,
  ociErasureLog,
  unavailableErasureLog,
} from "./live.ts";
export type { ErasureLogBucket, LiveErasureLogOptions } from "./live.ts";

/**
 * Both implementations (ARC-05 FR 2). Unlike other ports the test implementation needs a setting (the folder), so
 * `test` takes it and `live` takes the live settings.
 */
export const ERASURE_LOG_IMPLEMENTATIONS = Object.freeze({
  test: localErasureLog,
  live: ociErasureLog,
});

/**
 * The implementation the configuration selects. A deployed process (staging, production) never gets the local file:
 * it gets the live log when the mode is `live` and the log's settings are given, else the fail-closed implementation
 * (as for the KMS, ADR-0012). A process that is not deployed never gets the live log.
 */
export function erasureLog(
  mode: ProviderMode,
  where: { readonly deployed: boolean },
  localOptions: () => LocalErasureLogOptions,
  liveOptions?: LiveErasureLogOptions,
): ErasureLog {
  if (mode === "live" || where.deployed)
    return mode === "live" && where.deployed && liveOptions !== undefined
      ? ociErasureLog(liveOptions)
      : unavailableErasureLog();
  return localErasureLog(localOptions());
}
