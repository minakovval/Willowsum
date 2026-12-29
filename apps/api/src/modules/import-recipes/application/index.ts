// Application layer of import-recipes: use cases, transactions, permission checks (ARC-01 FR 5).
// Uses ports; adapters are wired in ../index.ts.
export { readOptionsOf, recipeFromAnalysis, rulesOf, validateRecipe } from "./validate.ts";
export * from "./recipes.ts";
export { SIMILAR_FORMAT_FROM, templatesForOrdering, type OrderingTemplate } from "./ordering.ts";
export { applyHandOff, type RecipesAudit } from "./hand-off.ts";
export {
  checkLibrarySource,
  describeProblem,
  LIBRARY_ENTITY,
  LibraryLoadError,
  loadLibrary,
} from "./library.ts";
export type {
  CheckedLibraryFile,
  LibraryLatest,
  LibraryRowState,
  LibraryLoadResult,
  LibraryProblem,
  LibrarySource,
  LibraryStore,
  LibraryTx,
  NewLibraryVersion,
} from "./library.ts";
export { readSample, regressSample, SAMPLE_PREVIEW_ROWS } from "./library-sample.ts";
export type {
  ExpectedSample,
  RegressionKind,
  RegressionProblem,
  RegressionResult,
  SampleParser,
  SampleReport,
  SampleRowView,
} from "./library-sample.ts";
export { judgeQuality, qualityRunOfCorpus, QUALITY_THRESHOLDS } from "./quality-gate.ts";
export type { QualityFailure, QualityRun, QualityVerdict, Ratio } from "./quality-gate.ts";
export * from "./account-formats.ts";
