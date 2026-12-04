// Domain layer of saved-views: pure rules, no I/O (ARC-01 FR 5). Allowed imports: this folder,
// @willowsum/domain-kernel, zod, decimal.js.
export {
  checkName,
  columnSchema,
  columnsSchema,
  COLUMNS_MAX,
  FILTERS_MAX,
  LIST_KEYS,
  NAME_MAX,
  nameKey,
  sortSchema,
  VIEW_MODES,
  viewStateSchema,
  WIDTH_MAX,
  WIDTH_MIN,
} from "./views.ts";
export type { Column, ListKey, NameCheck, ViewMode, ViewState } from "./views.ts";
