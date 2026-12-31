import { normalizeDescription } from "../../merchants/index.ts";
import {
  UNCATEGORIZED,
  USUAL_DAYS,
  byShopKey,
  categoryAllowed,
  cellsAround,
  cityOfRow,
  countriesOfCurrency,
  isProtectedSource,
  keyOfBankCategory,
  keyOfMerchant,
  keyOfMcc,
  keyOfPlaces,
  namesForPlaces,
  pickCategory,
  placeOfPurchase,
  proposalApplies,
  shopKey,
  type Gazetteer,
  type City,
  type PlaceRow,
  type TransactionCategory,
} from "../domain/index.ts";
import type { PlacesPort } from "./places.ts";
import { categoryAudit, type RuleDeps, type RuleInputRow, type RulesTx } from "./rules.ts";
import { writeCategory, type CategorizationTx } from "./transaction-categories.ts";

/**
 * BUD-01@PoC FR 4, AC1, AC9–AC11 (wave 2 row 20, import part): the category of an imported transaction after the user's
 * rules (`applyRulesToNew`) — «остання ручна категорія цього мерчанта в просторі» («як раніше»), the category of the
 * bank (`bank_category` of the statement row, «з банку»), the built-in dictionary of MCC, known shops (BUD-14@main-flows) and keywords and then
 * the base of places (BUD-14@main-flows FR 11), all «за словником»;
 * none of them — «Без категорії». The first source that has an allowed category decides (`pickCategory`); a category
 * set by hand or by a higher source is never replaced (`proposalApplies`). Runs in the job of `transactions.created`.
 */

export interface ImportCategoryDeps extends Pick<
  RuleDeps,
  "categories" | "merchants" | "inputs" | "accounts"
> {
  /** BUD-14@main-flows FR 11: the base of places on this computer; absent — nothing is looked up. */
  readonly places?: PlacesPort;
  /**
   * The space's system categories by their stable key (module categories' directory): the category a merged one went
   * to for a merged one, none for a missing one. Absent — the bank's category and the dictionary give nothing.
   */
  readonly systemCategories?: (householdId: string) => Promise<ReadonlyMap<string, string>>;
}

/**
 * BUD-01 FR 4: the category of a row from the first source that has an allowed one — the file's, «як раніше», the
 * bank's label, the dictionary (the MCC, a known shop, a keyword, then the base of places); «Без категорії» — none. The
 * one place of this order: the
 * import (`applyImportCategories`) and the run over the uncategorized (BUD-14 FR 18, application/uncategorized.ts).
 */
export async function importChoice(
  row: Pick<RuleInputRow, "bankCategory" | "mcc" | "counterparty" | "amount">,
  from: {
    readonly file?: string | null;
    readonly merchant: string | null;
    /** IMP-01 FR 17: the bank's interest is a loan statement's operation — only an account of the kind «Кредит» has it. */
    readonly loan: boolean;
    /** The space's system categories by stable key. */
    readonly tree: ReadonlyMap<string, string>;
    /** The id when a transaction may take the category, else null. */
    readonly allowed: (id: string | null | undefined) => Promise<string | null>;
    /**
     * BUD-14@main-flows FR 11: the category key of the base of places; asked only when no source before it gave an
     * allowed category. Absent — no base.
     */
    readonly place?: () => Promise<string | null>;
  },
): Promise<TransactionCategory> {
  const file = from.file ?? null;
  if (file !== null || from.merchant !== null) return pickCategory({ file, merchant: from.merchant });
  const byKey = async (key: string | null) => (key === null ? null : from.allowed(from.tree.get(key)));
  const bank = await byKey(keyOfBankCategory(row.bankCategory ?? null));
  const known =
    (await byKey(keyOfMcc(row.mcc ?? null))) ??
    (await byKey(
      keyOfMerchant(
        normalizeDescription(row.counterparty ?? "")?.name,
        row.counterparty,
        row.amount,
        from.loan,
      ),
    ));
  const dictionary = known ?? (bank === null && from.place ? await byKey(await from.place()) : null);
  return pickCategory({ bank, dictionary });
}

/** The id when a transaction may take the category (BUD-01 FR 9), else null. */
export const allowedCategory =
  (deps: Pick<RuleDeps, "categories">, householdId: string) =>
  async (id: string | null | undefined): Promise<string | null> =>
    id !== null && id !== undefined && categoryAllowed(await deps.categories.category(householdId, id))
      ? id
      : null;

export async function applyImportCategories(
  tx: CategorizationTx,
  rulesTx: Pick<RulesTx, "enqueueAudit">,
  deps: ImportCategoryDeps,
  householdId: string,
  transactionId: string,
  /**
   * BUD-01@main-flows FR 2, FR 4, AC1 (G6 part 2): the category of the space the user's own file names for the row
   * (`transactions.created`); it is the first source — above the rule, «як раніше», the bank and the dictionary — and
   * with `only` (the import-categories flag is off) the only one tried.
   */
  file?: { readonly categoryId: string; readonly only: boolean },
): Promise<"applied" | "none" | "conflict"> {
  const row = (await deps.inputs.inputs(householdId, [transactionId])).get(transactionId);
  // Only a row of a statement: a transaction entered by hand has the category the user chose (FR 4: «під час імпорту»).
  if (!row || !row.eligible || row.imported !== true) return "none";
  const current = (await tx.lock(householdId, transactionId)) ?? UNCATEGORIZED;
  // A rule's category stays under the later sources, but never over the file's (FR 2: «з файлу» is above «за правилом»).
  if (isProtectedSource(current.source) || (current.source === "rule" && !file)) return "none";

  const allowed = allowedCategory(deps, householdId);
  const fromFile = file ? await allowed(file.categoryId) : null;
  if (fromFile === null && file?.only) return "none";
  const tree = deps.systemCategories ? await deps.systemCategories(householdId) : new Map<string, string>();
  const loan = (await deps.accounts.kindOf?.(householdId, row.accountId)) === "loan";
  const merchant =
    fromFile !== null ? null : await lastManualOfMerchant(tx, deps, householdId, row.id, row.counterparty);
  const next = await importChoice(row, {
    file: fromFile,
    merchant,
    loan,
    tree,
    allowed,
    place: async () => (await placeKeys(deps, householdId, [{ row, loan }])).get(row.id) ?? null,
  });
  if (next.categoryId === null) return "none";
  if (
    !proposalApplies(current, next) ||
    (current.categoryId === next.categoryId && current.source === next.source)
  )
    return "none";
  const outcome = await writeCategory(tx, householdId, transactionId, next);
  if (outcome.kind === "conflict") return "conflict";
  if (outcome.kind === "unchanged") return "none";
  await rulesTx.enqueueAudit(householdId, categoryAudit(null, transactionId, outcome, next));
  return "applied";
}

/** The most rows of the account read on each side of a row that names no city. */
const AROUND = 100;
/** The rows whose neighbours are read by one query. */
export const AROUND_PAGE = 500;

interface Where {
  readonly countries: readonly string[];
  /** Absent: the whole of the countries. */
  readonly cells?: ReadonlySet<number>;
  /** The row's name without its city. */
  readonly names: readonly string[];
}

/** Where a row was bought. Used for this look-up only: never stored, logged or shown. */
function whereBought(
  row: RuleInputRow,
  own: ReturnType<typeof cityOfRow>,
  around: readonly PlaceRow[],
  gazetteer: Gazetteer,
  loan: boolean,
  cityNamed: (other: PlaceRow) => City | undefined,
): Where {
  if (own)
    return {
      countries: [own.city.country],
      cells: cellsAround(own.city.cell),
      names: namesForPlaces(normalizeDescription(own.name)?.name, own.name, row.amount, loan),
    };
  const cities = placeOfPurchase(row, around, gazetteer, cityNamed);
  if (cities.length === 0) return { countries: countriesOfCurrency(row.originalCurrency ?? ""), names: [] };
  return {
    countries: [...new Set(cities.map((city) => city.country))],
    cells: new Set(cities.flatMap((city) => [...cellsAround(city.cell)])),
    names: [],
  };
}

/**
 * BUD-14@main-flows FR 11: the category key the base of places gives each of these rows, by id; a row it says nothing of
 * is absent. A row is looked up among the places of the city of the purchase, else in the countries of the currency of
 * the operation; a base that cannot answer gives nothing. The one look-up of the import (one row) and of the run over
 * the uncategorized (its rows together): the expenses around the rows that name no city are read by one query for each
 * `AROUND_PAGE` of them, and an equal name in equal places is looked up once per call.
 */
export async function placeKeys(
  deps: Pick<ImportCategoryDeps, "places" | "inputs">,
  householdId: string,
  rows: readonly { readonly row: RuleInputRow; readonly loan: boolean }[],
): Promise<ReadonlyMap<string, string>> {
  const keys = new Map<string, string>();
  const places = deps.places;
  if (!places) return keys;
  const named = rows.flatMap(({ row, loan }) => {
    const cleaned = normalizeDescription(row.counterparty ?? "")?.name;
    const names = namesForPlaces(cleaned, row.counterparty, row.amount, loan, row);
    return names.length === 0 ? [] : [{ row, loan, names }];
  });
  if (named.length === 0) return keys;
  const gazetteer = await places.cities().catch(() => null);
  if (!gazetteer) return keys;
  const asked = new Map<string, ReturnType<PlacesPort["find"]>>();
  // Reading a city from a text is CPU work, and one expense is a neighbour of many rows of a large run.
  const read = new Map<string, City | undefined>();
  const cityNamed = (other: PlaceRow) => {
    const { counterparty, bankDescription, amount, currency, originalCurrency, mcc } = other;
    const at = JSON.stringify([counterparty, bankDescription, amount, currency, originalCurrency, mcc]);
    if (!read.has(at)) read.set(at, cityOfRow(other, gazetteer)?.city);
    return read.get(at);
  };
  for (let i = 0; i < named.length; i += AROUND_PAGE) {
    const page = named
      .slice(i, i + AROUND_PAGE)
      .map((one) => ({ ...one, own: cityOfRow(one.row, gazetteer) }));
    const bare = page.flatMap((one) => (one.own ? [] : [one.row]));
    const around =
      bare.length > 0 ? await deps.inputs.around?.(householdId, bare, USUAL_DAYS, AROUND) : undefined;
    for (const { row, loan, names, own } of page) {
      const where = whereBought(row, own, around?.get(row.id) ?? [], gazetteer, loan, cityNamed);
      if (where.countries.length === 0) continue;
      const cells = where.cells ? [...where.cells].sort((a, b) => a - b) : null;
      for (const name of byShopKey([...names, ...where.names])) {
        const at = JSON.stringify([shopKey(name), where.countries, cells]);
        let answer = asked.get(at);
        if (!answer) asked.set(at, (answer = places.find(name, where.countries, where.cells)));
        const found = await answer;
        if (found === null) break;
        if (found.length === 0) continue;
        const key = keyOfPlaces(found);
        if (key !== null) keys.set(row.id, key);
        break;
      }
    }
  }
  return keys;
}

/**
 * FR 4, AC10 «остання ручна категорія цього мерчанта в просторі»: the transactions of the shown merchant are found by
 * their counterparties (the index of the counterparty), whatever number of other manual changes lie after them; of
 * their manual categories the latest (not this transaction's) whose category is still allowed and not hidden; null —
 * none.
 */
async function lastManualOfMerchant(
  tx: CategorizationTx,
  deps: ImportCategoryDeps,
  householdId: string,
  transactionId: string,
  counterparty: string | null,
): Promise<string | null> {
  if (counterparty === null || !deps.inputs.counterparties || !deps.inputs.idsOfCounterparties) return null;
  const merchant = (await deps.merchants.names(householdId, [counterparty])).get(counterparty);
  if (merchant === undefined) return null;
  const all = await deps.inputs.counterparties(householdId);
  const names =
    all.length === 0 ? new Map<string, string>() : await deps.merchants.knownNames(householdId, all);
  const own = all.filter((c) => names.get(c) === merchant);
  const ids = (await deps.inputs.idsOfCounterparties(householdId, own)).filter((id) => id !== transactionId);
  return firstUsable(
    deps,
    householdId,
    await latestFirst(deps, householdId, await tx.manualAmong(householdId, ids)),
  );
}

/** The category of the first of these decisions a transaction may still take and that is not hidden; null — none. */
async function firstUsable(
  deps: Pick<ImportCategoryDeps, "categories">,
  householdId: string,
  decisions: readonly { readonly categoryId: string }[],
): Promise<string | null> {
  for (const r of decisions) {
    const facts = await deps.categories.category(householdId, r.categoryId);
    if (categoryAllowed(facts) && facts!.state !== "hidden") return r.categoryId;
  }
  return null;
}

/**
 * BUD-14 FR 18: «як раніше» of many merchants at once — what `lastManualOfMerchant` gives for each of `merchants` (shown
 * names), by merchant. The number of reads does not grow with the merchants or the transactions without a category:
 * the counterparties, their names, the ids and the manual categories once, the inputs of the latter in pages of 500.
 * Writes nothing (`knownNames`).
 */
export async function lastManualByMerchant(
  deps: Pick<ImportCategoryDeps, "categories" | "merchants" | "inputs">,
  manualAmong: ManualAmong,
  householdId: string,
  merchants: ReadonlySet<string>,
): Promise<ReadonlyMap<string, string>> {
  const last = new Map<string, string>();
  if (merchants.size === 0 || !deps.inputs.counterparties || !deps.inputs.idsOfCounterparties) return last;
  const all = await deps.inputs.counterparties(householdId);
  if (all.length === 0) return last;
  const names = await deps.merchants.knownNames(householdId, all);
  const merchantOf = (counterparty: string | null | undefined) =>
    counterparty === null || counterparty === undefined ? undefined : names.get(counterparty);
  const own = all.filter((c) => merchants.has(merchantOf(c) ?? ""));
  const decisions = await manualAmong(await deps.inputs.idsOfCounterparties(householdId, own));
  const inputs = await inputsOf(
    deps,
    householdId,
    decisions.map((d) => d.transactionId),
  );
  const byMerchant = new Map<string, ManualDecision[]>();
  for (const decision of decisions) {
    const merchant = merchantOf(inputs.get(decision.transactionId)?.counterparty);
    if (merchant === undefined) continue;
    const list = byMerchant.get(merchant);
    if (list) list.push(decision);
    else byMerchant.set(merchant, [decision]);
  }
  for (const [merchant, list] of byMerchant) {
    const categoryId = await firstUsable(deps, householdId, [...list].sort(laterFirst(inputs)));
    if (categoryId !== null) last.set(merchant, categoryId);
  }
  return last;
}

type ManualDecision = Awaited<ReturnType<CategorizationTx["manualAmong"]>>[number];
/** Of these transactions of the space, the categories set by hand or «з файлу» (`CategorizationTx.manualAmong`). */
export type ManualAmong = (ids: readonly string[]) => Promise<readonly ManualDecision[]>;

/** The inputs of these transactions, read in pages of 500. */
async function inputsOf(
  deps: Pick<ImportCategoryDeps, "inputs">,
  householdId: string,
  ids: readonly string[],
): Promise<ReadonlyMap<string, RuleInputRow>> {
  const found = new Map<string, RuleInputRow>();
  for (let i = 0; i < ids.length; i += 500)
    for (const [id, input] of await deps.inputs.inputs(householdId, ids.slice(i, i + 500)))
      found.set(id, input);
  return found;
}

/**
 * BUD-01@main-flows AC4: the latest decision first — by the time the category was set (a manual change: its time; a
 * category «з файлу»: the time its import was applied); among rows set at the same instant (one import) the later
 * transaction date, then the id.
 */
const laterFirst =
  (inputs: ReadonlyMap<string, Pick<RuleInputRow, "date">>) =>
  (a: ManualDecision, b: ManualDecision): number =>
    b.setAt - a.setAt ||
    (inputs.get(b.transactionId)?.date ?? "").localeCompare(inputs.get(a.transactionId)?.date ?? "") ||
    a.transactionId.localeCompare(b.transactionId);

/** The decisions in the order of `laterFirst`; only the dates of those set at the same instant are read. */
async function latestFirst(
  deps: Pick<ImportCategoryDeps, "inputs">,
  householdId: string,
  rows: readonly ManualDecision[],
): Promise<readonly ManualDecision[]> {
  const sizes = new Map<number, number>();
  for (const r of rows) sizes.set(r.setAt, (sizes.get(r.setAt) ?? 0) + 1);
  const tied = rows.filter((r) => (sizes.get(r.setAt) ?? 0) > 1).map((r) => r.transactionId);
  return [...rows].sort(laterFirst(await inputsOf(deps, householdId, tied)));
}
