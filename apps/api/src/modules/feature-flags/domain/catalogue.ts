import { z } from "zod";

/**
 * The flag catalogue (CICD-06 FR 1–2, ARC-01 FR 7): every function has a key in the feature catalogue
 * (plan-catalog) and a flag here, under the same key, that can switch it off in production without a
 * release. Each flag names its owner and a review date.
 *
 * - `release` — a temporary flag of a new function. It ships «off»; the owner rolls it out (test spaces →
 *   a share of spaces → all). It is removed from the code no later than 30 days after full rollout: the day
 *   the rollout reached «all» is written into `fullyEnabledOn` in the PR that records it, and `check:flags`
 *   (CI) fails after 30 days.
 * - `operational` — a permanent switch of a core function (the owner may switch it off in an incident). It
 *   is never removed, but it still has an owner and a review date.
 *
 * `check:flags` fails for a flag past its review date too (the owner re-decides and moves the date).
 */
export const FLAG_KINDS = ["release", "operational"] as const;
export type FlagKind = (typeof FLAG_KINDS)[number];

/** Days a release flag may stay fully enabled before it must be removed from the code (CICD-06 FR 2). */
export const FULL_ROLLOUT_MAX_DAYS = 30;

/**
 * The shape of a stored flag key: the CHECK on `feature_flags.flags.key` (migration 0002_flag_key_underscore.sql).
 * Keys are the plan-catalog feature keys from the requirements, dot-separated parts that may contain «-» and «_»
 * (`data.bulk_actions`). `check:flags` fails for a flag whose key the table would reject.
 */
export const FLAG_KEY_PATTERN = /^[a-z][a-z0-9_-]*(\.[a-z][a-z0-9_-]*)*$/;
export const FLAG_KEY_MAX_LENGTH = 100;

const isoDate = z.iso.date();

export const flagDefinition = z
  .object({
    kind: z.enum(FLAG_KINDS),
    /** Who decides about the flag: a role or team name, never a person's name or email. */
    owner: z.string().regex(/^[a-z][a-z0-9-]{1,62}$/),
    /** The owner reviews the flag by this day (YYYY-MM-DD, UTC). */
    reviewBy: isoDate,
    /** Release flags: the day the rollout reached «all» (YYYY-MM-DD, UTC); set in the PR that records it. */
    fullyEnabledOn: isoDate.optional(),
    /** A sub-function's flag: the flag of its function, which must be on too (as for a route's flags). */
    requires: z.string().min(1).optional(),
    /** Without a stored state the flag is at «all», not «off». Only by an owner's decision. */
    onByDefault: z.literal(true).optional(),
    description: z.string().min(1).max(300),
  })
  .strict()
  .refine((f) => f.kind === "release" || f.fullyEnabledOn === undefined, {
    message: "only release flags record fullyEnabledOn",
  });

export type FlagDefinition = z.infer<typeof flagDefinition>;

export const FLAGS = {
  "accounts.manual": {
    kind: "release",
    owner: "product-owner",
    reviewBy: "2027-02-14",
    fullyEnabledOn: "2027-01-01",
    description:
      "Ручні рахунки (FIN-01@PoC): створення рахунку з початковим залишком, картка рахунку, перевірка дубля; маршрути /v1/accounts",
  },
  "accounts.snapshots": {
    kind: "release",
    owner: "product-owner",
    reviewBy: "2027-02-20",
    fullyEnabledOn: "2027-01-01",
    requires: "accounts.manual",
    description:
      "Знімки net worth (ARC-10@accounts FR 2): поточне значення і кінці 12 місяців; маршрути /v1/net-worth",
  },
  "data-erasure.clear-data": {
    kind: "release",
    owner: "product-owner",
    reviewBy: "2027-03-05",
    fullyEnabledOn: "2027-01-01",
    requires: "household.core",
    description:
      "Очистити всі дані простору, лишивши акаунт (NFR-12 / ACC-07, рішення власника 2026-12-05); маршрути /v1/space/clear-data",
  },
  "household.core": {
    kind: "operational",
    owner: "product-owner",
    reviewBy: "2027-02-04",
    description:
      "Робота з власним простором через API; вимикає всі маршрути простору з ключем household.core",
  },
  "household.space-settings": {
    kind: "release",
    owner: "product-owner",
    reviewBy: "2027-02-13",
    fullyEnabledOn: "2027-01-01",
    requires: "household.core",
    description:
      "Налаштування простору (ACC-08@PoC): назва простору для профілю і перейменування Owner; маршрути /v1/space",
  },
  "household.spaces": {
    kind: "release",
    owner: "product-owner",
    reviewBy: "2027-03-20",
    fullyEnabledOn: "2027-01-01",
    requires: "household.core",
    description:
      "Кілька власних просторів (ACC-08@accounts): перелік і «Створити простір»; маршрути /v1/spaces",
  },
  "identity.sign-in": {
    kind: "release",
    owner: "product-owner",
    reviewBy: "2027-02-12",
    fullyEnabledOn: "2027-01-01",
    description:
      "Реєстрація, підтвердження email, вхід і вихід (ACC-01); до входу простору немає, тож діє лише етап «all»",
  },
  "identity.profile": {
    kind: "release",
    owner: "product-owner",
    reviewBy: "2027-02-14",
    fullyEnabledOn: "2027-01-01",
    requires: "identity.sign-in",
    description:
      "Профіль і зміна пароля зі step-up (ACC-05@PoC): /v1/profile, /v1/session/step-up; маршрути без простору, тож діє лише етап «all»",
  },
  "transactions.manual": {
    kind: "release",
    owner: "product-owner",
    reviewBy: "2027-02-14",
    fullyEnabledOn: "2027-01-01",
    requires: "accounts.manual",
    description:
      "Ручні транзакції (FIN-03@PoC a): створення, зміна і видалення через журнал, список з підсумками; маршрути /v1/transactions",
  },
  "transactions.states": {
    kind: "release",
    owner: "product-owner",
    reviewBy: "2027-02-15",
    fullyEnabledOn: "2027-01-01",
    requires: "transactions.manual",
    description:
      "Стан «Очікує» і приховані транзакції (FIN-03@PoC b): «Статус» форми, /v1/transactions/{id}/hide і /show",
  },
  "transactions.transfers": {
    kind: "release",
    owner: "product-owner",
    reviewBy: "2027-02-15",
    fullyEnabledOn: "2027-01-01",
    requires: "transactions.manual",
    description:
      "Перекази між власними рахунками (FIN-03@PoC b, IMP-03@PoC): /v1/transactions/{id}/transfer, /not-transfer і /one-sided-transfer, пропозиції /v1/transfer-proposals, /v1/one-sided-transfers, /v1/transfer-pairs",
  },
  "transactions.obvious-pairs": {
    kind: "release",
    owner: "product-owner",
    reviewBy: "2027-02-15",
    fullyEnabledOn: "2027-01-01",
    requires: "transactions.transfers",
    description:
      "«Очевидна пара» (IMP-03@PoC FR 25–30): пошук пар сам підтверджує очевидні пари, часткова чи неоднозначна пропозиція не «висока»; вмикати разом з екраном, що показує позначку і «Роз'єднати»",
  },
  "transactions.duplicates": {
    kind: "release",
    owner: "product-owner",
    reviewBy: "2027-02-15",
    fullyEnabledOn: "2027-01-01",
    requires: "transactions.manual",
    description:
      "Дублі транзакцій (FIN-03@PoC b): «Можливий дубль» /v1/duplicate-proposals, /v1/transactions/{id}/merge і /not-duplicate",
  },
  "transactions.attributes": {
    kind: "release",
    owner: "product-owner",
    reviewBy: "2027-02-15",
    fullyEnabledOn: "2027-01-01",
    requires: "transactions.manual",
    description:
      "Розділення транзакції (BUD-13@PoC, FIN-03@PoC b): за категоріями і на кілька місяців; /v1/transactions/{id}/split",
  },
  "transactions.one-off": {
    kind: "release",
    owner: "product-owner",
    reviewBy: "2027-02-21",
    fullyEnabledOn: "2027-01-01",
    requires: "transactions.manual",
    description:
      "«Одноразова витрата» (BUD-06@PoC п. 8): позначка витрати в деталях транзакції — лишається у факті свого періоду, але виключається з середніх «Порівняння», шаблону «Створити за моїми витратами» і середніх витрат «Подушки безпеки»; /v1/transactions/{id}/one-off",
  },
  "transactions.review": {
    kind: "release",
    owner: "product-owner",
    reviewBy: "2027-02-16",
    fullyEnabledOn: "2027-01-01",
    requires: "transactions.manual",
    description:
      "Розбір транзакцій (BUD-12@PoC a): черга «До розбору», «Підтвердити» і «Відмінити», лічильник; /v1/transaction-review, /v1/transactions/{id}/review/confirm, /reopen, масова дія «Підтвердити категорії»",
  },
  "transactions.history": {
    kind: "release",
    owner: "product-owner",
    reviewBy: "2027-02-17",
    fullyEnabledOn: "2027-01-01",
    requires: "transactions.manual",
    description:
      "«Історія змін» транзакції (FIN-03@PoC п. 27): записи журналу аудиту транзакції і її категорії; /v1/transactions/{id}/history",
  },
  "categories.tree": {
    kind: "release",
    owner: "product-owner",
    reviewBy: "2027-02-15",
    fullyEnabledOn: "2027-01-01",
    description:
      "Дерево категорій простору (BUD-01@PoC a): системне дерево, власні групи й категорії, перейменування, приховування, об'єднання; маршрути /v1/categories, /v1/category-groups",
  },
  "data.bulk_actions": {
    kind: "release",
    owner: "product-owner",
    reviewBy: "2027-02-15",
    fullyEnabledOn: "2027-01-01",
    description:
      "Масові дії (DAT-03@PoC a): підсумок, до 500 записів, фонове виконання, «Відмінити» 24 год; маршрути /v1/bulk-actions",
  },
  "data.saved_views": {
    kind: "release",
    owner: "product-owner",
    reviewBy: "2027-03-04",
    fullyEnabledOn: "2027-01-01",
    description:
      "Збережені вигляди списків (DAT-01@PoC v2 FR 7, FR 9): вигляди користувача з фільтрами, сортуванням, колонками й режимом показу, типовий вигляд; власні колонки й ширини списку; маршрути /v1/saved-views, /v1/list-columns",
  },
  "transactions.merchants": {
    kind: "release",
    owner: "product-owner",
    reviewBy: "2027-02-15",
    fullyEnabledOn: "2027-01-01",
    requires: "transactions.manual",
    description:
      "Мерчанти (BUD-14@PoC a): мерчант транзакції з опису банку, «Оригінальний опис», «Канал», перейменування, «Об'єднати з…», «Роз'єднати»; маршрути /v1/merchants, /v1/transactions/{id}/merchant",
  },
  "merchants.review-groups": {
    kind: "release",
    owner: "product-owner",
    reviewBy: "2027-02-17",
    fullyEnabledOn: "2027-01-01",
    requires: "transactions.review",
    description:
      "Режим «Мерчанти» черги «До розбору» (BUD-12@PoC FR 14–16, серверна частина): групи за мерчантом — кількість, сума, запропонована категорія — й ідентифікатори транзакцій групи; маршрути /v1/transaction-review/merchant-groups",
  },
  "categorization.rules": {
    kind: "release",
    owner: "product-owner",
    reviewBy: "2027-02-15",
    fullyEnabledOn: "2027-01-01",
    requires: "transactions.merchants",
    description:
      "Правила категорій (BUD-14@PoC b): умови, пріоритет, «Увімкнено», «Потребує уваги», «Показати»; нові транзакції проходять правила; маршрути /v1/category-rules",
  },
  "categorization.import-categories": {
    kind: "release",
    owner: "product-owner",
    reviewBy: "2027-02-28",
    fullyEnabledOn: "2027-01-01",
    requires: "categories.tree",
    description:
      "Категорія імпортованої транзакції (BUD-01@PoC FR 4, AC1, AC9–AC11): «як раніше», категорія банку з виписки, словник ключових слів і MCC; крок задачі transactions.created після правил",
  },
  "categorization.suggestions": {
    kind: "release",
    owner: "product-owner",
    reviewBy: "2027-02-17",
    fullyEnabledOn: "2027-01-01",
    requires: "categorization.rules",
    description:
      "Підказки категорії форми «Нова транзакція» (FIN-03@PoC FR 31, FR 32): категорія за правилом або «як раніше», «Часто для <мерчанта>», «Нещодавні»; маршрут /v1/category-suggestions",
  },
  "recurring.payments": {
    kind: "release",
    owner: "product-owner",
    reviewBy: "2027-02-15",
    fullyEnabledOn: "2027-01-01",
    requires: "transactions.manual",
    description:
      "Регулярні платежі (BUD-07@PoC a): пропозиції регулярних платежів із транзакцій за 430 днів — частота, очікувана сума, наступна дата; підтвердження з правками, «Не регулярний», ручне додавання; маршрути /v1/recurring/proposals, /v1/recurring/payments",
  },
  "goals.savings": {
    kind: "release",
    owner: "product-owner",
    reviewBy: "2027-02-15",
    fullyEnabledOn: "2027-01-01",
    description:
      "Цілі накопичення (BUD-05@PoC a): ціль з однією частиною, «Внести», потрібний щомісячний внесок, прогрес, темп; маршрути /v1/goals",
  },
  "budget.period": {
    kind: "release",
    owner: "product-owner",
    reviewBy: "2027-02-15",
    fullyEnabledOn: "2027-01-01",
    description:
      "Бюджет періоду (BUD-02@PoC a): один бюджет простору, ліміти, «Поза планом», рахунки бюджету, знімок завершеного періоду; маршрути /v1/budget",
  },
  "budget.trend": {
    kind: "release",
    owner: "product-owner",
    reviewBy: "2027-02-19",
    fullyEnabledOn: "2027-01-01",
    requires: "budget.period",
    description:
      "Тренд бюджету (BUD-16@PoC a): «План місяця» = сума лімітів місяця (завершений — зі знімка), витрати й дохід за місяцями, фільтр категорії; метод лише «Ліміти»; маршрут /v1/budget/trend",
  },
  "budget.plan": {
    kind: "release",
    owner: "product-owner",
    reviewBy: "2027-02-19",
    fullyEnabledOn: "2027-01-01",
    requires: "budget.period",
    description:
      "Вкладка «План» бюджету (BUD-17@PoC a): сітка на поточний і 11 наступних місяців — надходження, ліміти, внески в цілі й «Заощадження без цілі», погашення боргів, «Не розподілено / Дефіцит»; зміна клітинки на один місяць з версією; маршрути /v1/budget/plan-grid",
  },
  "budget.compare": {
    kind: "release",
    owner: "product-owner",
    reviewBy: "2027-02-19",
    fullyEnabledOn: "2027-01-01",
    requires: "budget.period",
    description:
      "Порівняння періодів (BUD-06@PoC a): витрати й дохід за категоріями проти бази (попередній період на ту саму дату, минулий рік, середнє за 3 / 6 / 12 міс.) і плану зі знімка, три найбільші зміни, «Рік: план і факт»; маршрути /v1/budget/compare",
  },
  "budget.spendable": {
    kind: "release",
    owner: "product-owner",
    reviewBy: "2027-02-20",
    fullyEnabledOn: "2027-01-01",
    requires: "budget.period",
    description:
      "«Можна витратити» (BUD-03@PoC c): сума до кінця поточного періоду, денний ліміт, перевитрата, 5 рядків картки і повна розбивка — регулярні платежі, внески в цілі за «Планом», заплановані витрати, обов'язкові категорії; маршрут /v1/budget/periods/{period}/spendable",
  },
  "budget.summary": {
    kind: "release",
    owner: "product-owner",
    reviewBy: "2027-02-20",
    fullyEnabledOn: "2027-01-01",
    requires: "budget.period",
    description:
      "«Підсумок періоду» (FLW-38@PoC, S-135): завершений місяць — дохід і витрати проти плану зі знімка, чистий потік, норма заощаджень, регулярні платежі місяця зі статусами; маршрут /v1/budget/periods/{period}/summary",
  },
  "budget.cashflow": {
    kind: "release",
    owner: "product-owner",
    reviewBy: "2027-02-15",
    fullyEnabledOn: "2027-01-01",
    description:
      "Грошовий потік (BUD-08@PoC a): дохід, витрати, чистий потік і норма заощаджень місяця і місяців періоду, «Перекази без пари»; маршрут /v1/cashflow",
  },
  "data.import": {
    kind: "release",
    owner: "product-owner",
    reviewBy: "2027-02-19",
    fullyEnabledOn: "2027-01-01",
    description:
      "Імпорт виписок (IMP-01@PoC b): партії, завантаження файлів, оригінали у сховищі, підписані посилання, стани партії; рецепти розбору простору (IMP-06@PoC a); маршрути /v1/import/batches, /v1/import/recipes",
  },
  "categorization.history-rules": {
    kind: "release",
    owner: "product-owner",
    reviewBy: "2027-02-27",
    fullyEnabledOn: "2027-01-01",
    requires: "data.import",
    description:
      "Правила з історії розбору (BUD-21@PoC a): файл історії з розбором користувача — завантаження, ролі колонок, перевірка розпізнавання, виправлення, підтвердження, «Видалити файл»; маршрути /v1/import/history-files; виведення пропозицій правил (BUD-21@PoC c) — /v1/category-rule-derivations",
  },
  "import.reading-engine": {
    // A permanent switch while the old engine is the fallback; on by default (owner, 2026-12-29).
    kind: "operational",
    owner: "product-owner",
    reviewBy: "2027-03-29",
    requires: "data.import",
    onByDefault: true,
    description:
      "ENG-08@engine FR 16: statement files are read by the new reading engine (on by default; off: the old one)",
  },
  "import.legacy-currencies": {
    kind: "release",
    owner: "product-owner",
    reviewBy: "2027-03-15",
    fullyEnabledOn: "2027-01-01",
    requires: "data.import",
    description:
      "Застарілі валюти в розборі виписок (IMP-02@PoC v2 FR 9, FR 10): локальні назви валют, застарілі коди (HRK, BGN) із позначкою «наступник», RUR як RUB, валюта в заголовку суми; вимкнено — розбір PoC",
  },
  "fx.frequency": {
    kind: "operational",
    owner: "product-owner",
    reviewBy: "2027-03-21",
    description:
      "Ключ плану частоти курсів і цін (INV-02@accounts FR 8). Маршрутів не має: щоденне оновлення платформне, цей прапорець його не вимикає",
  },
  "debts.payoff": {
    kind: "release",
    owner: "product-owner",
    reviewBy: "2027-02-15",
    fullyEnabledOn: "2027-01-01",
    description:
      "Погашення боргів (BUD-19@PoC a): борги з розрахунком, сценарій з додатковим і разовим платежем, Avalanche / Snowball, збережені плани, прогрес; маршрути /v1/debts",
  },
} as const satisfies Record<string, FlagDefinition>;

export type FlagKey = keyof typeof FLAGS;
export const FLAG_KEYS = Object.keys(FLAGS) as FlagKey[];

export function isFlagKey(key: string): key is FlagKey {
  return Object.hasOwn(FLAGS, key);
}
