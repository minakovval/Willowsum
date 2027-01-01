import type { MessageKey } from "@willowsum/i18n";
import type { IconName } from "@willowsum/ui";

export type SectionId = "home" | "money" | "assets" | "planning" | "more";

/** An L2 page (UX-09@ds FR 2). */
export interface PageDef {
  id: string;
  sectionId: SectionId;
  path: string;
  label: MessageKey;
  icon: IconName;
}

/** An L1 section; its link opens `root`, or its first page (UX-09@ds FR 6). */
export interface SectionDef {
  id: SectionId;
  path: string;
  label: MessageKey;
  icon: IconName;
  pages: readonly PageDef[];
  root?: string;
}

/**
 * UX-09@ds FR 22: every item of the menu whose page is not built yet, each with its own address. `sectionId` is the
 * section whose row names it; `null` for the items of «+ Додати» and of the profile menu.
 */
export interface UnbuiltDef {
  id: UnbuiltId;
  sectionId: SectionId | null;
  path: string;
  title: MessageKey;
  body: MessageKey;
}

const unbuiltDef = (
  id: UnbuiltId,
  sectionId: SectionId | null,
  path: string,
  title: MessageKey,
): UnbuiltDef => ({
  id,
  sectionId,
  path,
  title,
  body: `unbuilt.${id}`,
});

export type UnbuiltId =
  | "home"
  | "assets"
  | "liabilities"
  | "portfolio"
  | "locations"
  | "documents"
  | "insurance"
  | "afford"
  | "forecast"
  | "reports"
  | "vault"
  | "help"
  | "receipt"
  | "asset"
  | "liability"
  | "document"
  | "vaultDocument"
  | "members";

export const UNBUILT_PAGES: readonly UnbuiltDef[] = [
  unbuiltDef("home", "home", "/home/overview", "shell.nav.home"),
  unbuiltDef("assets", "assets", "/assets/overview", "shell.nav.assets"),
  unbuiltDef("liabilities", "assets", "/assets/liabilities", "shell.nav.liabilities"),
  unbuiltDef("portfolio", "assets", "/assets/portfolio", "shell.nav.portfolio"),
  unbuiltDef("locations", "assets", "/assets/locations", "shell.nav.locations"),
  unbuiltDef("documents", "assets", "/assets/documents", "shell.nav.documents"),
  unbuiltDef("insurance", "assets", "/assets/insurance", "shell.nav.insurance"),
  unbuiltDef("afford", "planning", "/planning/afford", "shell.nav.afford"),
  unbuiltDef("forecast", "planning", "/planning/forecast", "shell.nav.forecast"),
  unbuiltDef("reports", "planning", "/planning/reports", "shell.nav.reports"),
  unbuiltDef("vault", "more", "/more/vault", "shell.nav.vault"),
  unbuiltDef("help", "more", "/more/help", "shell.nav.help"),
  unbuiltDef("receipt", null, "/new/receipt", "shell.add.receipt"),
  unbuiltDef("asset", null, "/new/asset", "shell.add.asset"),
  unbuiltDef("liability", null, "/new/liability", "shell.add.liability"),
  unbuiltDef("document", null, "/new/document", "shell.add.document"),
  unbuiltDef("vaultDocument", null, "/new/vault-document", "shell.add.vaultDocument"),
  unbuiltDef("members", null, "/profile/members", "shell.profile.members"),
];

export const unbuiltOf = (id: UnbuiltId): UnbuiltDef => UNBUILT_PAGES.find((p) => p.id === id)!;

const page = (sectionId: SectionId, id: string, icon: IconName, label: MessageKey): PageDef => ({
  id,
  sectionId,
  path: `/${sectionId}/${id}`,
  label,
  icon,
});

const unbuiltPage = (id: UnbuiltId, icon: IconName): PageDef => {
  const p = unbuiltOf(id);
  return { id, sectionId: p.sectionId!, path: p.path, label: p.title, icon };
};

const linkPage = (
  sectionId: SectionId,
  id: string,
  icon: IconName,
  label: MessageKey,
  path: string,
): PageDef => ({ id, sectionId, path, label, icon });

/**
 * UX-09@ds FR 1–2, CMP-69@ds: the sections of the header and their pages, in the order of the owner's canvas. A page
 * not built yet is listed all the same (`UNBUILT_PAGES`).
 */
export const SECTIONS: readonly SectionDef[] = [
  { id: "home", path: "/home", label: "shell.nav.home", icon: "home", pages: [unbuiltPage("home", "home")] },
  {
    id: "money",
    path: "/money",
    label: "shell.nav.money",
    icon: "money",
    pages: [
      page("money", "transactions", "transactions", "shell.nav.transactions"),
      page("money", "accounts", "accounts", "shell.nav.accounts"),
      // UX-09@ds FR 2 (owner, 2026-12-30): a page of its own; the address stays below «Транзакції».
      linkPage("money", "import", "upload", "shell.nav.import", "/money/transactions/import"),
    ],
  },
  {
    id: "assets",
    path: "/assets",
    label: "shell.nav.assets",
    icon: "assets",
    pages: [
      unbuiltPage("assets", "assets"),
      unbuiltPage("liabilities", "debts"),
      unbuiltPage("portfolio", "investments"),
      unbuiltPage("locations", "locations"),
      unbuiltPage("documents", "documents"),
      unbuiltPage("insurance", "insurance"),
    ],
  },
  {
    id: "planning",
    path: "/planning",
    label: "shell.nav.planning",
    icon: "planning",
    pages: [
      page("planning", "budget", "budget", "shell.nav.budget"),
      page("planning", "goals", "goals", "shell.nav.goals"),
      page("planning", "recurring", "recurring", "shell.nav.recurring"),
      unbuiltPage("afford", "afford"),
      page("planning", "debts", "debts", "shell.nav.debts"),
      unbuiltPage("forecast", "trend"),
      unbuiltPage("reports", "reports"),
    ],
  },
  {
    id: "more",
    path: "/more",
    label: "shell.nav.more",
    icon: "more",
    // «Налаштування» opens the section until «Сейф» is built.
    root: "settings",
    pages: [
      unbuiltPage("vault", "vault"),
      linkPage("more", "settings", "settings", "shell.settings", "/settings"),
      unbuiltPage("help", "info"),
    ],
  },
];

export const rootOf = (section: SectionDef): PageDef =>
  section.pages.find((p) => p.id === section.root) ?? section.pages[0]!;

const findPage = (sectionId: SectionId, id: string): PageDef =>
  SECTIONS.find((s) => s.id === sectionId)!.pages.find((p) => p.id === id)!;

export const TRANSACTIONS = findPage("money", "transactions");
export const ACCOUNTS = findPage("money", "accounts");
export const BUDGET = findPage("planning", "budget");
export const GOALS = findPage("planning", "goals");
export const DEBTS = findPage("planning", "debts");
export const RECURRING = findPage("planning", "recurring");

/** UX-09@PoC item 5, CMP-71@PoC: the start page, the brand-mark link and «На Бюджет». */
export const START_PATH = BUDGET.path;
/** UX-09@PoC item 18: opened from the profile menu. */
export const SETTINGS_PATH = "/settings";
/** ACC-05@PoC FR 1: «Налаштування → Профіль» (S-187). */
export const PROFILE_PATH = "/settings/profile";
/** ACC-08@PoC FR 5, ACC-06@PoC FR 1: «Налаштування → Простір» (S-200). */
export const SPACE_SETTINGS_PATH = "/settings/household";
/** BUD-01@PoC c): «Налаштування → Категорії» (S-196). */
export const CATEGORIES_SETTINGS_PATH = "/settings/categories";
/** UX-09@PoC item 14: the statement import wizard (focus mode). */
export const IMPORT_WIZARD_PATH = "/import";

/**
 * IMP-08@PoC FR 1: every step of the wizard has its own address, so a reload returns to the same step of the same batch:
 * `/import` (nothing uploaded yet), `/import/<batch>` («Рахунок і файли», wave 2 row 136), `/import/<batch>/review`
 * («Перевірка розпізнавання», row 137) and `/import/<batch>/result` («Результат», row 138).
 */
export type ImportStep = "files" | "accounts" | "categories" | "review" | "result" | "rules";
const UUID = "[0-9a-fA-F-]{36}";
const IMPORT_STEP_PATH = new RegExp(
  `^/import/(${UUID})(?:/(accounts|categories|review|result)|/rules/(${UUID})(?:/(${UUID}))?)?$`,
);
/**
 * IMP-09@PoC FR 1 (S-172): «Виправити правила» of the step «Перевірка розпізнавання» opens `/import/<batch>/rules/<file>`;
 * a third segment is the template the editor opens with (FR 9).
 */
export const rulesPath = (
  batchId: string,
  fileId: string,
  templateId?: string | null,
  from: RulesOrigin = "files",
): string =>
  `${IMPORT_WIZARD_PATH}/${batchId}/rules/${fileId}${templateId ? `/${templateId}` : ""}${from === "files" ? "" : `?from=${from}`}`;
/** The step «Правила розбору» were opened from; kept in the address, so a reload still returns there. */
export type RulesOrigin = "files" | "review";
/** `?from=review` of the hash; any other address was opened from «Файли» or by hand and returns there. */
export function rulesOriginOf(hash: string): RulesOrigin {
  const at = hash.indexOf("?");
  return at >= 0 && new URLSearchParams(hash.slice(at + 1)).get("from") === "review" ? "review" : "files";
}
export const importPath = (batchId: string, step: Exclude<ImportStep, "rules"> = "files"): string =>
  step === "files" ? `${IMPORT_WIZARD_PATH}/${batchId}` : `${IMPORT_WIZARD_PATH}/${batchId}/${step}`;

/**
 * FLW-17@PoC FR 3: «Імпортувати виписку» of an account card opens the wizard with that account put in —
 * `/import?account=<id>`; the step «Рахунок і файли» keeps the query on `/import/<batch>?account=<id>`, so a reload
 * still knows it. The route itself ignores the query (`pathFromHash`).
 */
export const importForAccountPath = (accountId: string, batchId?: string): string =>
  `${batchId ? importPath(batchId) : IMPORT_WIZARD_PATH}?${new URLSearchParams({ account: accountId }).toString()}`;
const UUID_ONLY = new RegExp(`^${UUID}$`);
/** The account put in by an account card (`?account=<id>` of the hash), or `null`. */
export function importAccountOf(hash: string): string | null {
  const at = hash.indexOf("?");
  if (at < 0) return null;
  const id = new URLSearchParams(hash.slice(at + 1)).get("account");
  return id !== null && UUID_ONLY.test(id) ? id : null;
}

/**
 * BUD-21@main-flows FR 8, FR 11: «Навчити з історії» on «Готово» opens the page of rules with the import it came from
 * (`?from=<batch>` of the hash; the route ignores the query), so the acceptance returns there. Without it — the tab «Правила».
 */
export const suggestionsPath = (fromBatchId?: string): string =>
  `${TRANSACTIONS.path}/rules/suggestions${fromBatchId ? `?${new URLSearchParams({ from: fromBatchId }).toString()}` : ""}`;
/** The import the page of rules was opened from (`?from=<batch>` of the hash), or `null`. */
export function suggestionsOriginOf(hash: string): string | null {
  const at = hash.indexOf("?");
  if (at < 0) return null;
  const id = new URLSearchParams(hash.slice(at + 1)).get("from");
  return id !== null && UUID_ONLY.test(id) ? id : null;
}

/** Pages below an L2 page: they open from that page or from «+ Додати», not from the menu. */
export type ChildId =
  | "importHistory"
  | "importTemplates"
  | "review"
  | "pairs"
  | "rules"
  | "ruleSuggestions"
  | "historyReview"
  | "transaction"
  | "transactionHistory"
  | "newTransaction"
  | "newAccount"
  | "newGoal"
  | "account"
  | "accountSettings"
  | "accountMemory"
  | "debtsPlan"
  | "debtsStrategy"
  | "debtsProgress"
  | "newRecurring"
  | "editRecurring"
  | "budgetAccounts"
  | "budgetGeneral"
  | "budgetNew"
  | "budgetCompare"
  | "budgetPlan"
  | "budgetTrend"
  | "budgetFlow";
export interface ChildDef {
  id: ChildId;
  parent: PageDef;
  path: string;
  title: MessageKey;
}
export const CHILDREN: readonly ChildDef[] = [
  {
    id: "importHistory",
    parent: TRANSACTIONS,
    path: `${TRANSACTIONS.path}/import`,
    title: "page.importHistory",
  },
  // IMP-07@PoC FR 13: the tab «Шаблони» of the page «Імпорт» (S-294, wave 2 row 143), beside «Історія».
  {
    id: "importTemplates",
    parent: TRANSACTIONS,
    path: `${TRANSACTIONS.path}/import/templates`,
    title: "page.importHistory",
  },
  // FIN-03@PoC FR 21: the tabs «До розбору · N» (S-058, wave 2 row 121) and «Пари · N» (S-059, row 139) of «Транзакції».
  { id: "review", parent: TRANSACTIONS, path: `${TRANSACTIONS.path}/review`, title: "tx.tab.review" },
  { id: "pairs", parent: TRANSACTIONS, path: `${TRANSACTIONS.path}/pairs`, title: "tx.tab.pairs" },
  // BUD-14@PoC FR 4: «Гроші › Транзакції › Правила» (S-197), from «…» of «Транзакції» → «Правила категорій».
  { id: "rules", parent: TRANSACTIONS, path: `${TRANSACTIONS.path}/rules`, title: "rules.title" },
  // BUD-21@PoC i) (row 241): S-301 «Пропозиції правил», from the link on S-197 and after the derivation on S-299.
  {
    id: "ruleSuggestions",
    parent: TRANSACTIONS,
    path: `${TRANSACTIONS.path}/rules/suggestions`,
    title: "suggestions.title",
  },
  {
    id: "newTransaction",
    parent: TRANSACTIONS,
    path: `${TRANSACTIONS.path}/new`,
    title: "page.newTransaction",
  },
  { id: "newAccount", parent: ACCOUNTS, path: `${ACCOUNTS.path}/new`, title: "page.newAccount" },
  { id: "newGoal", parent: GOALS, path: `${GOALS.path}/new`, title: "page.newGoal" },
  // BUD-19@PoC FR 11: the tabs «План погашення» (S-144), «Стратегія» (S-145), «Прогрес» (S-146) of «Борги».
  { id: "debtsPlan", parent: DEBTS, path: `${DEBTS.path}/plan`, title: "debts.tab.plan" },
  { id: "debtsStrategy", parent: DEBTS, path: `${DEBTS.path}/strategy`, title: "debts.tab.strategy" },
  { id: "debtsProgress", parent: DEBTS, path: `${DEBTS.path}/progress`, title: "debts.tab.progress" },
  // BUD-07@PoC FR 6: «Додати вручну» on S-141.
  { id: "newRecurring", parent: RECURRING, path: `${RECURRING.path}/new`, title: "page.newRecurring" },
  // BUD-02@PoC f) FR 17: «Налаштування бюджету» (S-128 «Рахунки бюджету», S-288 «Загальне»), the gear of «Бюджет».
  {
    id: "budgetAccounts",
    parent: BUDGET,
    path: `${BUDGET.path}/settings/accounts`,
    title: "planning.budget.settings.title",
  },
  {
    id: "budgetGeneral",
    parent: BUDGET,
    path: `${BUDGET.path}/settings/general`,
    title: "planning.budget.settings.title",
  },
  // BUD-02@PoC e) (row 124): the wizard «Новий бюджет» (S-122 … S-124), from the empty state of «Бюджет».
  { id: "budgetNew", parent: BUDGET, path: `${BUDGET.path}/new`, title: "planning.budget.wizard.title" },
  // BUD-06@PoC b) (row 132): the tab «Порівняння» of «Бюджет» (S-132, S-290).
  { id: "budgetCompare", parent: BUDGET, path: `${BUDGET.path}/compare`, title: "planning.compare.title" },
  // BUD-17@PoC b) (row 127): the tab «План» of «Бюджет» (S-126).
  { id: "budgetPlan", parent: BUDGET, path: `${BUDGET.path}/plan`, title: "planning.tab.plan" },
  // BUD-16@PoC b) (row 133): the tab «Тренд» of «Бюджет» (S-133).
  { id: "budgetTrend", parent: BUDGET, path: `${BUDGET.path}/trend`, title: "trend.title" },
  // BUD-08@PoC b) (row 134): the tab «Грошовий потік» of «Бюджет» (S-134, `/planning/budget/money-flow`).
  { id: "budgetFlow", parent: BUDGET, path: `${BUDGET.path}/money-flow`, title: "flow.title" },
];
export const childPath = (id: ChildId): string => CHILDREN.find((c) => c.id === id)!.path;

/**
 * S-299 «Файл історії · Перевірка розпізнавання» (`/money/transactions/rules/history/:batchId`, BUD-21@PoC g), wave 2
 * row 239): opens from the upload on S-197 «Правила категорій».
 */
const HISTORY_REVIEW: ChildDef = {
  id: "historyReview",
  parent: TRANSACTIONS,
  path: `${TRANSACTIONS.path}/rules/history/:batchId`,
  title: "history.review.title",
};
const HISTORY_REVIEW_PATH = /^\/money\/transactions\/rules\/history\/([0-9a-fA-F-]{36})$/;
/** S-299 of one history file's batch. */
export const historyReviewPath = (batchId: string): string =>
  HISTORY_REVIEW.path.replace(":batchId", encodeURIComponent(batchId));
/** The batch of an S-299 path, or `null` for any other path. */
export const historyReviewIdOf = (path: string): string | null => HISTORY_REVIEW_PATH.exec(path)?.[1] ?? null;

/** S-053 «Картка рахунку» (`/money/accounts/:id`, FIN-12@PoC c), GRID-02@PoC FR 2): a row of S-050 opens it. */
const ACCOUNT: ChildDef = {
  id: "account",
  parent: ACCOUNTS,
  path: `${ACCOUNTS.path}/:id`,
  title: "page.account",
};
const ACCOUNT_PATH = /^\/money\/accounts\/([0-9a-fA-F-]{36})$/;
/** S-053 of one account. */
export const accountPath = (accountId: string): string =>
  ACCOUNT.path.replace(":id", encodeURIComponent(accountId));
/** The account of an S-053 path, or `null` for any other path. */
export const accountIdOf = (path: string): string | null => ACCOUNT_PATH.exec(path)?.[1] ?? null;

/** BUD-07@PoC FR 23: «Змінити платіж», from the menu of a row of S-141. */
const RECURRING_EDIT: ChildDef = {
  id: "editRecurring",
  parent: RECURRING,
  path: `${RECURRING.path}/:id/edit`,
  title: "page.editRecurring",
};
const RECURRING_EDIT_PATH = /^\/planning\/recurring\/([0-9a-fA-F-]{36})\/edit$/;
export const recurringEditPath = (paymentId: string): string =>
  RECURRING_EDIT.path.replace(":id", encodeURIComponent(paymentId));
export const recurringEditIdOf = (path: string): string | null => RECURRING_EDIT_PATH.exec(path)?.[1] ?? null;

/** S-047 «Деталь транзакції» (`/money/transactions/:id`): a row of S-046 opens it (FIN-03@PoC d), wave 2 row 116). */
const TRANSACTION: ChildDef = {
  id: "transaction",
  parent: TRANSACTIONS,
  path: `${TRANSACTIONS.path}/:id`,
  title: "page.transaction",
};
const TRANSACTION_PATH = /^\/money\/transactions\/([0-9a-fA-F-]{36})$/;
/** S-047 of one transaction. */
export const transactionPath = (transactionId: string): string =>
  TRANSACTION.path.replace(":id", encodeURIComponent(transactionId));
/** The transaction of an S-047 path, or `null` for any other path. */
export const transactionIdOf = (path: string): string | null => TRANSACTION_PATH.exec(path)?.[1] ?? null;

/** «Історія змін» of S-047 (`/money/transactions/:id/history`): a page, as CMP-21@PoC asks for much content. */
const TRANSACTION_HISTORY: ChildDef = {
  id: "transactionHistory",
  parent: TRANSACTIONS,
  path: `${TRANSACTION.path}/history`,
  title: "txDetail.menu.history",
};
const TRANSACTION_HISTORY_PATH = /^\/money\/transactions\/([0-9a-fA-F-]{36})\/history$/;
/** «Історія змін» of one transaction. */
export const transactionHistoryPath = (transactionId: string): string =>
  `${transactionPath(transactionId)}/history`;
/** The transaction of a history path, or `null` for any other path. */
export const transactionHistoryIdOf = (path: string): string | null =>
  TRANSACTION_HISTORY_PATH.exec(path)?.[1] ?? null;

/** S-054 «Налаштування рахунку» (`/money/accounts/:id/settings`): so far the terms of a debt (FIN-12@poc FR 4). */
const ACCOUNT_SETTINGS: ChildDef = {
  id: "accountSettings",
  parent: ACCOUNTS,
  path: `${ACCOUNTS.path}/:id/settings`,
  title: "page.accountSettings",
};
const ACCOUNT_SETTINGS_PATH = /^\/money\/accounts\/([0-9a-fA-F-]{36})\/settings$/;
export const accountSettingsPath = (accountId: string): string =>
  ACCOUNT_SETTINGS.path.replace(":id", encodeURIComponent(accountId));
export const settingsAccountIdOf = (path: string): string | null =>
  ACCOUNT_SETTINGS_PATH.exec(path)?.[1] ?? null;

/** ENG-09@engine FR 13: what is remembered about the statements of an account; it opens from the account's card. */
const ACCOUNT_MEMORY: ChildDef = {
  id: "accountMemory",
  parent: ACCOUNTS,
  path: `${ACCOUNTS.path}/:id/memory`,
  title: "accountMemory.title",
};
const ACCOUNT_MEMORY_PATH = /^\/money\/accounts\/([0-9a-fA-F-]{36})\/memory$/;
export const accountMemoryPath = (accountId: string): string =>
  ACCOUNT_MEMORY.path.replace(":id", encodeURIComponent(accountId));
export const memoryAccountIdOf = (path: string): string | null => ACCOUNT_MEMORY_PATH.exec(path)?.[1] ?? null;

/** S-144 «План погашення»: where a saved plan and its extra payment are changed. */
export const DEBTS_PLAN_PATH = `${DEBTS.path}/plan`;

/** DS-22: the design-system sample page, outside the app navigation. */
export const GALLERY_TOKENS_PATH = "/gallery/tokens";

/**
 * S-029 «Немає доступу» (DAT-05@PoC FR 6): the page that stands in place of a module the user's rights close. The
 * shell opens it by this path until the role and scope of a member reach the web app (ACC-10).
 */
export const NO_ACCESS_PATH = "/no-access";

export type Route =
  | { kind: "page"; section: SectionDef; page: PageDef }
  | { kind: "child"; section: SectionDef; child: ChildDef }
  | { kind: "unbuilt"; unbuilt: UnbuiltDef }
  | { kind: "settings" }
  | { kind: "profile" }
  | { kind: "spaceSettings" }
  | { kind: "categories" }
  | { kind: "importWizard"; batchId: string | null; step: ImportStep; fileId?: string; templateId?: string }
  | { kind: "gallery" }
  | { kind: "noAccess" }
  | { kind: "auth"; screen: AuthScreen }
  | { kind: "notFound" };

/**
 * ACC-01@PoC and ACC-04@PoC screens outside the app shell (focus mode, GRID-06): S-001, S-002, S-003 (with the link
 * page), S-004, S-007 «Відновлення пароля» and S-004b «Це був не я».
 */
export type AuthScreen = "signUp" | "checkEmail" | "verify" | "signIn" | "passwordReset" | "notMe";
export const AUTH_PATHS: Readonly<Record<string, AuthScreen>> = {
  "/signup": "signUp",
  "/signup/check-email": "checkEmail",
  "/verify": "verify",
  "/login": "signIn",
  "/password/reset": "passwordReset",
  "/not-me": "notMe",
};

export const sectionOf = (p: PageDef): SectionDef => SECTIONS.find((s) => s.id === p.sectionId)!;

const LEGACY_PATHS: Readonly<Record<string, string>> = {
  "/planning/budget/accounts": "/planning/budget/settings/accounts",
  "/planning/budget/general": "/planning/budget/settings/general",
};

/** The path a route is shown at: `/` and the bare section paths open their root page. */
export function canonicalPath(path: string): string {
  if (path === "/") return START_PATH;
  // BUD-02@PoC f) FR 17: the first addresses of «Налаштування бюджету» (before the screen map's) still open the page.
  const old = LEGACY_PATHS[path];
  if (old) return old;
  const section = SECTIONS.find((s) => s.path === path);
  return section ? rootOf(section).path : path;
}

export function resolveRoute(path: string): Route {
  if (path === GALLERY_TOKENS_PATH) return { kind: "gallery" };
  if (path === NO_ACCESS_PATH) return { kind: "noAccess" };
  if (path === SETTINGS_PATH) return { kind: "settings" };
  if (path === PROFILE_PATH) return { kind: "profile" };
  if (path === SPACE_SETTINGS_PATH) return { kind: "spaceSettings" };
  if (path === CATEGORIES_SETTINGS_PATH) return { kind: "categories" };
  if (path === IMPORT_WIZARD_PATH) return { kind: "importWizard", batchId: null, step: "files" };
  const importStep = IMPORT_STEP_PATH.exec(path);
  if (importStep)
    return {
      kind: "importWizard",
      batchId: importStep[1]!,
      step: importStep[3] ? "rules" : ((importStep[2] as ImportStep | undefined) ?? "files"),
      ...(importStep[3] ? { fileId: importStep[3] } : {}),
      ...(importStep[4] ? { templateId: importStep[4] } : {}),
    };
  const auth = AUTH_PATHS[path];
  if (auth) return { kind: "auth", screen: auth };
  const unbuilt = UNBUILT_PAGES.find((p) => p.path === path);
  if (unbuilt) return { kind: "unbuilt", unbuilt };
  // A child with an address of its own comes first: «Імпорт» is also a page of «Гроші», and its tabs render it.
  const exact = CHILDREN.find((c) => c.path === path);
  if (exact) return { kind: "child", section: sectionOf(exact.parent), child: exact };
  for (const section of SECTIONS) {
    const p = section.pages.find((x) => x.path === path);
    if (p) return { kind: "page", section, page: p };
  }
  const child =
    (ACCOUNT_SETTINGS_PATH.test(path) ? ACCOUNT_SETTINGS : undefined) ??
    (ACCOUNT_PATH.test(path) ? ACCOUNT : undefined) ??
    (ACCOUNT_MEMORY_PATH.test(path) ? ACCOUNT_MEMORY : undefined) ??
    (RECURRING_EDIT_PATH.test(path) ? RECURRING_EDIT : undefined) ??
    (HISTORY_REVIEW_PATH.test(path) ? HISTORY_REVIEW : undefined) ??
    (TRANSACTION_PATH.test(path) ? TRANSACTION : undefined) ??
    (TRANSACTION_HISTORY_PATH.test(path) ? TRANSACTION_HISTORY : undefined);
  if (child) return { kind: "child", section: sectionOf(child.parent), child };
  return { kind: "notFound" };
}
