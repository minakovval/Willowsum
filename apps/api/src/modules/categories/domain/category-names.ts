/**
 * BUD-21@PoC FR 7 (owner decision 2026-11-30): the known names of category notions in Ukrainian, English and Russian —
 * a history file's label written in another language matches the space's category of the same notion. Each standard
 * category of the system tree is a notion (its Ukrainian name comes from the catalogue); a few common words of
 * categories are notions of their own, each with the wider standard notion it falls back to. Data of the product,
 * versioned: a change of these lists raises the version. No external service (FR 11).
 */
import { SYSTEM_TREE } from "./catalogue.ts";

export const CATEGORY_NAMES_VERSION = 1;

export interface CategoryNotion {
  /** A system key, or `word:<name>` for a word of the synonym list. */
  readonly id: string;
  readonly kind: "expense" | "income";
  /** Names in uk, en and ru; compared without case, diacritics, spaces and punctuation. */
  readonly names: readonly string[];
  /** The standard notion this word falls back to when no category of its own names is in the space. */
  readonly wider?: string;
  /** A generic word («Other»): only a file category without subcategories matches it — «Авто · Інше» stays its own. */
  readonly generic?: true;
}

/** The standard categories' names in English and Russian, by system key (Ukrainian: the catalogue). */
const STANDARD: Readonly<Record<string, readonly string[]>> = {
  rent: ["Rent", "Аренда"],
  utilities: ["Utilities", "Коммунальные", "Коммунальные услуги"],
  repairs: ["Repairs", "Ремонт"],
  home: ["Home", "Дом"],
  "household-supplies": ["Household supplies", "Бытовая химия"],
  garden: ["Garden", "Сад"],
  "home-insurance": ["Home insurance", "Страхование жилья"],
  groceries: ["Groceries", "Продукты"],
  cafes: ["Cafes and restaurants", "Кафе и рестораны"],
  "food-delivery": ["Food delivery", "Доставка еды"],
  transport: ["Transport", "Транспорт", "Public transport", "Общественный транспорт"],
  fuel: ["Fuel", "Топливо", "Бензин"],
  "car-service": ["Car service", "Обслуживание авто"],
  "car-insurance": ["Car insurance", "Страхование авто"],
  "parking-roads": ["Parking and roads", "Парковка и дороги"],
  mobile: ["Mobile", "Связь", "Мобильная связь"],
  internet: ["Internet", "Интернет"],
  subscriptions: ["Subscriptions", "Подписки"],
  healthcare: ["Health care", "Health", "Здоровье"],
  pharmacy: ["Pharmacy", "Аптека"],
  "health-insurance": ["Health insurance", "Страхование здоровья"],
  sport: ["Sport", "Sports", "Спорт"],
  beauty: ["Beauty", "Красота и уход"],
  education: ["Education", "Образование"],
  children: ["Children", "Kids", "Дети"],
  clothing: ["Clothing", "Clothes", "Одежда"],
  pets: ["Pets", "Домашние животные"],
  gifts: ["Gifts", "Подарки"],
  charity: ["Charity", "Благотворительность"],
  entertainment: ["Entertainment", "Развлечения"],
  travel: ["Travel", "Путешествия"],
  hobbies: ["Hobbies", "Hobby", "Хобби"],
  taxes: ["Taxes", "Налоги"],
  "bank-fees": ["Bank fees", "Комиссии банка"],
  "loan-interest": ["Loan interest", "Проценты по кредитам"],
  "life-insurance": ["Life insurance", "Страхование жизни"],
  fines: ["Fines", "Штрафы"],
  "other-expenses": ["Other expenses", "Прочие расходы", "Другие расходы"],
  salary: ["Salary", "Wages", "Зарплата"],
  bonuses: ["Bonuses", "Премии"],
  business: ["Business", "Предпринимательство"],
  freelance: ["Freelance", "Фриланс"],
  "rental-income": ["Rental income", "Доход от аренды"],
  "dividends-interest": ["Dividends and interest", "Дивиденды и проценты"],
  cashback: ["Cashback", "Кэшбэк"],
  "gifts-received": ["Gifts received", "Полученные подарки"],
  "social-benefits": ["Social benefits", "Социальные выплаты"],
  "asset-sales": ["Asset sales", "Продажа имущества"],
  "other-income": ["Other income", "Прочие доходы", "Другие доходы"],
};

/** Common words of categories (lead decision 2026-11-30): each a notion, with the standard one it falls back to. */
const WORDS: readonly CategoryNotion[] = [
  { id: "word:cafe", kind: "expense", names: ["Cafe", "Cafes", "Кафе"], wider: "cafes" },
  {
    id: "word:restaurants",
    kind: "expense",
    names: ["Restaurants", "Restaurant", "Ресторани", "Ресторан", "Рестораны"],
    wider: "cafes",
  },
  {
    id: "word:supermarkets",
    kind: "expense",
    names: ["Supermarkets", "Supermarket", "Супермаркети", "Супермаркет", "Супермаркеты"],
    wider: "groceries",
  },
  { id: "word:taxi", kind: "expense", names: ["Taxi", "Таксі", "Такси"], wider: "transport" },
  { id: "word:delivery", kind: "expense", names: ["Delivery", "Доставка"], wider: "food-delivery" },
  { id: "word:medicine", kind: "expense", names: ["Medicine", "Медицина"], wider: "healthcare" },
  { id: "word:shopping", kind: "expense", names: ["Shopping", "Покупки", "Шопінг", "Шопинг"] },
  {
    id: "word:credit",
    kind: "expense",
    names: ["Credit", "Loan", "Кредит", "Кредити", "Кредиты", "Позика"],
  },
  {
    id: "word:other-expense",
    kind: "expense",
    names: ["Other", "Інше", "Другое", "Прочее"],
    wider: "other-expenses",
    generic: true,
  },
  {
    id: "word:other-income",
    kind: "income",
    names: ["Other", "Інше", "Другое", "Прочее"],
    wider: "other-income",
    generic: true,
  },
];

/** Every notion: the standard categories (catalogue name first), then the words. */
export const CATEGORY_NOTIONS: readonly CategoryNotion[] = [
  ...SYSTEM_TREE.filter((g) => g.kind !== "service").flatMap((g) =>
    g.categories.map((c) => ({
      id: c.key,
      kind: g.kind as "expense" | "income",
      names: [c.name, ...(STANDARD[c.key] ?? [])],
    })),
  ),
  ...WORDS,
];
