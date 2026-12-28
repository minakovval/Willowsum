// Adapters of import-sessions: database (ModuleDatabase, schema «import_sessions»), HTTP, external services.
export { applicationsTx, type ApplicationsTx } from "./db/applications.ts";
export { applyTx, batchesTx, historyTx, spaceTx } from "./db/store.ts";
import { importSessionsRoutes as batchRoutes } from "./http/routes.ts";
import { historyFileRoutes } from "./http/history-routes.ts";
import { importDraftRoutes } from "./http/draft-routes.ts";
import { importErrorFileRoutes } from "./http/error-file-routes.ts";
import { importOriginRoutes } from "./http/origin-routes.ts";
import { importHistoryRoutes } from "./http/record-routes.ts";
import { importEngineReadingRoutes } from "./http/engine-reading-routes.ts";
import { affectedImportRoutes } from "./http/affected-import-routes.ts";
import { importReparseRoutes } from "./http/reparse-routes.ts";
import { importReviewRoutes } from "./http/review-routes.ts";
import { importWrittenRoutes } from "./http/written-routes.ts";

export const importSessionsRoutes = [
  ...batchRoutes,
  ...importWrittenRoutes,
  ...importDraftRoutes,
  ...importReviewRoutes,
  ...importReparseRoutes,
  ...importEngineReadingRoutes,
  ...historyFileRoutes,
  ...importHistoryRoutes,
  ...affectedImportRoutes,
  ...importOriginRoutes,
  ...importErrorFileRoutes,
];
export {
  batchesAudit,
  createAccountIbanTails,
  type AccountIbanTailsReader,
  createImportSessionsServices,
  fileOriginals,
  type ApplyServices,
  type HistoryServices,
  type AccountCreationGate,
  type CategoryCreationGate,
  type ImportSessionsServices,
  type ParseServices,
  type PreviewServices,
} from "./http/services.ts";
export { parsePorts, type ParseModules } from "./parse-ports.ts";
export { batchesWorkerQueue, requeueDeadHandOffs } from "./queue/hand-off.ts";
export { HAND_OFF_JOB, PARSE_FILE_JOB, PARSE_HISTORY_JOB, RESTORE_JOB, STATEMENT_JOB } from "./queue/job.ts";
export { createOriginalService } from "./original.ts";
