// Static rules of the requirements checker. Product facts live in ../facts.json.

/**
 * The release keys of docs/plans/releases.md, in its row order (a test keeps this list equal to the file). They are
 * accepted next to the old release values until the migration (tools/req-check/migrate-releases.mjs) has run; `poc` is
 * the key of the release the old value «PoC» names.
 */
export const PLAN_RELEASE_KEYS = [
  'poc', 'main-flows', 'cloud', 'admin', 'engine', 'accounts', 'import', 'ui-base', 'ds', 'screens', 'budget', 'family', 'shop-orders', 'web-mobile',
  'capital-1', 'capital-2', 'capital-3', 'capital-4', 'capital-5', 'analytics', 'beta', 'ocr-ltr', 'ocr-rtl-cjk', 'aggregators',
  'billing', 'vault', 'billing-2', 'mobile-apps', 'vault-2', 'ai', 'web-2', 'capital-6', 'reports-2', 'advisors', 'planning',
  'doc-ai', 'open-api', 'languages',
];

/** The plan keys, longest first (for alternations and prefix matches). */
function planKeysLongestFirst() {
  return [...PLAN_RELEASE_KEYS].sort((a, b) => b.length - a.length);
}

/** The plan keys, longest first, escaped for a RegExp alternation (as fingerprints.mjs escapes its releases). */
export const PLAN_KEYS_ALT = planKeysLongestFirst().map((k) => k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');

/** Valid main release values, longest first so that `v1-mobile` wins over `v1` and `PoC v2` over `PoC`. */
export const RELEASES = ['PoC v2', 'PoC', 'v1-mobile', 'MVP', 'Сейф', 'v1', 'v2', ...planKeysLongestFirst()];

/** Valid priority values. */
export const PRIORITIES = ['M', 'S', 'C'];

/** A folder must carry a field when at least this share of its requirement files has it. */
export const FOLDER_MAJORITY = 0.5;

/** Requirement file name / ID shape. */
export const ID_FILE_RE = /^([A-Z][A-Z0-9]{1,4})-(\d{2})([a-z])?\.md$/;

/**
 * Anything that looks like a requirement ID. The look-behind keeps `SHA-256`, `X-FOO-01`
 * and the like out; the look-ahead stops at a digit or a Latin letter after the suffix.
 */
export const ID_LIKE_RE = /(?<![\p{L}\p{N}_-])([A-Z][A-Z0-9]{1,4})-(\d{2})([a-z])?(?![A-Za-z0-9_])/gu;

/**
 * Technical identifiers that have the shape of a requirement ID but are not one.
 * Add a term here only when it is a well-known external standard.
 */
export const TECHNICAL_TERMS = ['UTF-16', 'UTF-32', 'ERC-20', 'BIP-32', 'BIP-39', 'BIP-44'];

/**
 * Words that must not appear in requirement files: links to tools and documents outside
 * the repository, foreign-currency examples, and cross-references.
 */
export const FORBIDDEN_WORDS = [
  { word: 'KAN-', re: /(?<![\p{L}\p{N}])KAN-/gu },
  { word: 'BR-', re: /(?<![\p{L}\p{N}-])BR-/gu },
  { word: 'Confluence', re: /(?<![\p{L}])Confluence(?![\p{L}])/giu },
  { word: 'Jira', re: /(?<![\p{L}])Jira(?![\p{L}])/giu },
  { word: 'PRD', re: /(?<![\p{L}])PRD(?![\p{L}])/gu },
  { word: 'ADR-', re: /(?<![\p{L}\p{N}])ADR-/gu },
  { word: '«див.»', re: /(?<![\p{L}])[Дд]ив\./gu },
  { word: 'USD', re: /(?<![\p{L}])USD(?![\p{L}])/gu },
];

/** Bold section headers the checker understands. */
export const SECTION = {
  criteria: 'Критерії приймання',
  functional: 'Функціональні вимоги',
};

/**
 * Lines that start a new block and therefore end a numbered section: a heading, a bold
 * label (except a stray unnumbered Given/When/Then/And label, which is a criterion error),
 * or an «Припущення:» paragraph.
 */
export const SECTION_END_RE = /^(#|\*\*(?!(Given|When|Then|And)\*\*)|Припущення:)/u;

// ---------------------------------------------------------------------------------------------
// Release slices and link headers (docs/requirements/README.md, «Релізні зрізи і зв'язки»).

/** Releases that have slices, in build order. «Сейф» is part of MVP, not a release of its own. */
export const SLICE_RELEASES = ['PoC', 'PoC v2', 'MVP', 'v1-mobile', 'v1', 'v2'];

/** Release → file-name key: BUD-16.poc.md, BUD-16.poc-v2.md … */
export const RELEASE_KEY = {
  PoC: 'poc', 'PoC v2': 'poc-v2', MVP: 'mvp', 'v1-mobile': 'v1-mobile', v1: 'v1', v2: 'v2',
  // plan keys (the key is the release); `poc` stays the key of «PoC»
  ...Object.fromEntries(PLAN_RELEASE_KEYS.filter((k) => k !== 'poc').map((k) => [k, k])),
};

/**
 * Slice file name of the old release keys: `<ID>.<release key>.md`. migrate-releases.mjs tells the files it still has to
 * rename (this) from the ones already renamed (`SLICE_FILE_KEYS_RE` without this), so it keeps the old keys only.
 */
export const SLICE_FILE_RE = /^([A-Z][A-Z0-9]{1,4}-\d{2}[a-z]?)\.(poc|poc-v2|mvp|v1-mobile|v1|v2)\.md$/;

/** Slice file name with an old key or a key of docs/plans/releases.md (`BUD-16.accounts.md`); what the checker reads. */
export const SLICE_FILE_KEYS_RE = new RegExp(
  `^([A-Z][A-Z0-9]{1,4}-\\d{2}[a-z]?)\\.(${['poc-v2', 'mvp', 'v1-mobile', 'v1', 'v2', ...planKeysLongestFirst()].map((k) => k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})\\.md$`,
);

/**
 * Plan keys built between «PoC» and the old value «PoC v2» (owner decision 2026-12-11: main-flows is № 2 of the plan, cloud № 3
 * (owner decision 2026-12-11), admin № 4 (owner decision 2026-12-19), engine № 5 (2026-12-24), before accounts, which takes the slices of «PoC v2»). A slice can carry such a key before the migration, next to
 * old values; the other plan keys follow the old values (the migration maps old values onto them in plan order).
 */
export const KEYS_BEFORE_POC_V2 = ['main-flows', 'cloud', 'admin', 'engine'];

/**
 * Every release a slice of the model can have, in build order: PoC, the keys of KEYS_BEFORE_POC_V2, the other old
 * values, then the other plan keys. What the per-release lists (coverage, traceability) iterate.
 */
export const MODEL_RELEASES = [
  SLICE_RELEASES[0], ...KEYS_BEFORE_POC_V2, ...SLICE_RELEASES.slice(1),
  ...PLAN_RELEASE_KEYS.filter((k) => k !== 'poc' && !KEYS_BEFORE_POC_V2.includes(k)),
];

/**
 * Order of a requirement slice release in SLICE_RELEASES («Сейф» counts as MVP); -1 when unknown. The order of the
 * plan releases (poc, accounts, …) is `releaseIndex` of release-plan.mjs, read from docs/plans/releases.md.
 */
export function releaseIndex(r) {
  if (r === 'poc') return 0; // poc is PoC
  return MODEL_RELEASES.indexOf(r === 'Сейф' ? 'MVP' : r);
}

/**
 * The release a value names in the checker's model: the key `poc` is the release «PoC» (a migrated tree writes
 * `poc`, the model keeps «PoC», as the slice file `BUD-16.poc.md` always did); every other value is itself.
 */
export const canonicalRelease = (r) => (r === 'poc' ? 'PoC' : r);

/** A slice reference in the model's form: `BUD-16@poc` → `BUD-16@PoC`; anything else unchanged. */
export const canonicalSid = (v) => v.replace(/@poc$/u, '@PoC');

/**
 * A release as a requirement writes it: «PoC» is written `poc` in a requirement whose card names plan keys (a migrated
 * requirement, `keyed` true); used in the expected text of a finding.
 */
export const writtenRelease = (r, keyed) => (keyed && r === 'PoC' ? 'poc' : r);

/** A slice reference as a requirement writes it (`BUD-16@PoC` → `BUD-16@poc` when `keyed`). */
export const writtenSid = (sid, keyed) => (keyed ? sid.replace(/@PoC$/u, '@poc') : sid);

/** Label of the link header block. The apostrophe may be ' or ʼ or ’. */
export const LINK_BLOCK_RE = /^\*\*Зв['ʼ’]язки\*\*\s*$/u;

/** Fixed fields of a slice link header, in this order. */
export const SLICE_FIELDS = ['Розширює', 'Залежить від', 'Дизайн', 'Спільні правила', 'Сценарії', 'Модуль', 'Перевіряється'];

/** Fixed fields of a card link header, in this order. */
export const CARD_FIELDS = ['Зрізи', 'Модуль'];

/** The empty value of a link field. */
export const EMPTY_VALUE = '—';

/**
 * Areas whose requirements are shared rules that a slice may cite in «Спільні правила»
 * (design system, components, layout, charts, architecture, NFR, delivery, process, localisation, screens).
 */
export const SHARED_AREAS = ['DS', 'CMP', 'GRID', 'CHT', 'ARC', 'NFR', 'CICD', 'PRC', 'L10N', 'SCR'];

/** Where the cross-reference registries live, relative to the repository root. */
export const REGISTRY_PATHS = {
  screenMap: 'docs/ux/screen-map.md',
  useCases: 'docs/ux/use-cases',
};

/** Shapes of the IDs a link header may hold. */
export const REF_RE = {
  slice: new RegExp(`^([A-Z][A-Z0-9]{1,4}-\\d{2}[a-z]?)@(PoC v2|PoC|MVP|v1-mobile|v1|v2|${PLAN_KEYS_ALT})$`),
  requirement: /^[A-Z][A-Z0-9]{1,4}-\d{2}[a-z]?$/,
  rule: /^П-(\d+)$/u,
  screen: /^S-\d{3}[a-z]?$/,
  useCase: /^UC-[A-Z0-9]+-\d{2,3}[a-z]?$/,
  module: /^[a-z][a-z0-9-]*$/,
  board: /^[A-Z][A-Za-z0-9]+$/,
};
