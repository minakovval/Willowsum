// CICD-01 FR 4 (ADR-0008): which changed files make a PR sensitive, and which make it act on the cloud or
// production (FR 3: needs the owner's approval comment). One map, used by the PR label job and by the
// daily check, so both always agree.

/**
 * Glob → RegExp. `**` matches any number of path segments (also none), `*` anything inside one segment. A
 * trailing `/**` also matches the folder path itself (a symlink put in place of the folder). Any character,
 * a newline too, can be in a file name.
 */
export function globToRegExp(glob) {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '/' && glob.slice(i) === '/**') {
      re += '(?:/.*)?';
      break;
    }
    if (c === '*' && glob[i + 1] === '*') {
      // `**/` (or a trailing `**`) spans whole segments.
      if (glob[i + 2] === '/') {
        re += '(?:[^/]+/)*';
        i += 2;
      } else {
        re += '.*';
        i += 1;
      }
    } else if (c === '*') {
      re += '[^/]*';
    } else {
      re += c.replace(/[.+?^${}()|[\]\\]/g, '\\$&');
    }
  }
  return new RegExp(`^${re}$`, 's');
}

const MONEY_MODULES = [
  'accounts', 'transactions', 'ledger', 'fx-rates', 'net-worth', 'valuation', 'auto-valuation', 'holdings',
  'cost-basis', 'broker-events', 'crypto', 'liabilities', 'budget', 'cashflow', 'goals', 'debt-payoff',
  'billing', 'recurring', 'transfer-matching', 'duplicate-matching', 'usage-limits',
  'bulk-actions', // changes many operations (owner, 2026-12-23)
];

/**
 * Sensitive categories of CICD-01 FR 4 → path globs. A file in any of them makes the PR sensitive: it gets the
 * label `sensitive` (plus `sensitive:<category>`) and needs a security review with «Security verdict: Ready».
 */
export const SENSITIVE_PATHS = {
  auth: [
    'apps/api/src/modules/identity/**',
    '**/auth/**',
    'apps/api/src/platform/http/cookies.ts',
    'apps/api/src/platform/http/origin.ts',
    'apps/api/src/platform/http/rate-limit.ts',
    // No light PR for these (CICD-01 FR 4): ending sessions, sign-in protections, the keys of Cloudflare Access.
    'apps/api/src/end-sessions.ts',
    'apps/api/src/platform/adapters/password-breach/**',
    'apps/api/src/platform/adapters/captcha/**',
    'apps/api/src/platform/adapters/access-keys.ts',
  ],
  permissions: [
    'apps/api/src/modules/access-scope/**',
    'apps/api/src/modules/household/**',
    'apps/api/src/modules/plan-catalog/**',
    'apps/api/src/modules/staff-admin/**',
    'apps/api/src/modules/vault-sharing/**',
    'apps/api/src/modules/vault-emergency-access/**',
    'apps/api/src/platform/http/**',
    'apps/api/src/api.ts',
    'apps/api/src/account-creation-gate.ts', // IMP-08 FR 8: the gate of «Створити рахунок»
    'apps/api/src/main.ts', // rate limits on/off, allowed origins
    'apps/api/src/platform/process/**', // security headers
    'apps/api/src/platform/config/**', // secrets and security switches
    'apps/api/module-rules.json',
    'apps/api/src/platform/modules/**', // module roles and isolation
    'apps/api/src/modules/audit/**', // every data change writes an audit entry
    'apps/api/src/platform/telemetry/**', // no personal data in logs (redaction)
    '!apps/api/src/modules/audit/**/migrations/**', // `schema`
    '!apps/api/src/platform/telemetry/**/*.test.ts',
  ],
  encryption: [
    'apps/api/src/modules/vault-items/**',
    'apps/api/src/modules/file-storage/**',
    'apps/api/src/platform/adapters/object-storage/**',
    // `crypt` covers encrypt, decrypt, crypto and vault-crypto (the `crypto` money module too: harmless).
    '**/*crypt*',
    '**/*cipher*',
    '**/*kms*',
    '**/*crypt*/**',
    '**/*cipher*/**',
    '**/*kms*/**',
  ],
  money: [
    'packages/domain-kernel/**',
    ...MONEY_MODULES.map((m) => `apps/api/src/modules/${m}/**`),
  ],
  // Import (owner, 2026-12-23): the full process, as money.
  import: [...['import-sessions', 'import-recipes', 'file-parsers'].map((m) => `apps/api/src/modules/${m}/**`), 'apps/api/import-library/templates/**'],
  schema: [
    '**/migrations/**',
    'apps/api/src/platform/db/**',
    'apps/api/src/platform/adapters/erasure-log/**',
    'apps/api/src/modules/data-erasure/**', // irreversible deletion of data across tables (owner, 2026-12-23)
    'apps/api/src/platform/queue/**', // job queue and outbox tables, claim and retry (ARC-04; owner, 2026-11-16)
    'apps/api/src/platform/events/**', // module events: catalogue, outbox contract (ARC-04; owner, 2026-11-16, item 5а)
    'apps/api/src/modules/*/adapters/queue/**', // queue adapters of the modules (owner, 2026-11-16, item 5а)
    'apps/api/schema-exemptions.json',
    'apps/api/scripts/check-schema.ts',
    'apps/api/scripts/check-migrations.ts',
    'apps/api/scripts/migrate.ts',
    'apps/api/scripts/db-bootstrap.ts',
    'apps/api/scripts/lib/migration-compat.ts',
  ],
  pipeline: [
    '.github/**',
    '**/Dockerfile',
    '**/Dockerfile.*',
    '**/dockerfile',
    '**/*.dockerfile',
    '**/*.Dockerfile',
    '**/Containerfile*',
    '.dockerignore',
    // Supply chain: the scripts CI runs, the workspace, the registry and the locked dependency tree.
    'package.json',
    '**/package.json', // each workspace package defines the gate commands its CI job runs
    '**/tsconfig*.json', // the strictness of the typecheck gate
    'packages/api-contract/scripts/**', // `contract:check`
    'packages/*/scripts/**', // package build and check scripts (e.g. the `pnpm build` gate)
    '**/vite.config.*', // Vitest falls back to it when a package has no vitest config
    '**/.prettierrc*', // Prettier takes the nearest config of each file
    '**/prettier.config.*',
    '.prettierignore',
    'pnpm-workspace.yaml',
    'pnpm-lock.yaml',
    '.npmrc',
    '.gitleaksignore',
    '.gitleaks.toml',
    // Everything the required CI jobs run as a gate.
    'tools/pr-rules/**',
    'tools/req-check/**',
    'tools/test-guards/**',
    'tools/local-env/**',
    'tools/infra-check/**',
    'tools/observability/**',
    // DS-24 FR 5 (ui-base R7): the UI guard of the web job and the codemod detection it imports. A PR that edits
    // them decides what the ratchet counts; the baseline itself is not listed (every fix shrinks it; --against
    // stops it growing).
    'tools/ui-guards/**',
    '!tools/ui-guards/baseline.json',
    '!tools/ui-guards/**/*.test.mjs',
    'tools/codemods/**',
    '!tools/codemods/**/*.test.mjs',
    'tools/security-scan/**', // the `security` job: Semgrep rules, allowlist, decision code, pinned Semgrep (CICD-02)
    '**/.semgrepignore', // Semgrep honours a .semgrepignore in any folder: one line hides a folder from the scan
    'apps/api/scripts/**',
    '!apps/api/scripts/**/*.test.ts', // a test of a gate script is not itself a gate
    'apps/api/provider-sdks.json',
    'apps/web/e2e/playwright.config.ts', // the e2e gate's browsers, retries and servers (#597)
    'tools/test-balance/**', // decides which specs and integration files each CI part runs (CICD-02)
    '!tools/test-balance/**/*.test.mjs',
    'apps/api/test/balanced-sequencer.ts', // the same, for the integration shards
    '**/eslint.config.*', // ESLint 10 takes the nearest config of each linted file: a nested one replaces the root rules
    '**/vitest*.config.*',
    // Claude Code settings: hooks run commands in every agent session.
    '.claude/settings*.json',
    'tools/lead/**', // merges PRs
    'tools/housekeeping/**', // deletes branches
    'tools/pr-cycle/**', // the reviewer's brief
    'tools/release-build/**', // verifies and names the production image
    'tools/ci-gates/**',
    '!tools/ci-gates/coverage-baseline.json',
    'tools/lead-hooks/**', // the scripts those hooks run (owner, 2026-11-15, #178)
    // Git hooks (core.hooksPath .githooks, set by `prepare`): run commands on every commit in every worktree.
    '.githooks/**',
  ],
  infrastructure: ['infra/**', 'tools/infra-check/**', 'tools/observability/**'],
};

/**
 * Rule and requirement files (CICD-01 FR 3, AGENTS.md step 7): a PR that changes them is merged only when its
 * body records the owner's decision it implements. They get the label `owner-decision` (not `sensitive`).
 * `docs/plans/**` is left out: plans are the lead's working notes, not rules or requirements.
 */
// Compared without letter case and in any folder (a nested rule file is loaded by Claude Code too, #597), as the
// reviewer-patch helper does.
// evaluator/README.md: the rules of the evaluator's scenario folder (owner, 2026-12-04; check:modules lets it change with
// code, so changing it needs the owner's decision).
export const OWNER_DECISION_PATHS = ['**/agents.md', '**/claude.md', '**/claude.local.md', '**/.claude/**', 'docs/requirements/**', 'evaluator/readme.md'];
export const OWNER_DECISION_LABEL = 'owner-decision';

/** Compile a glob list; entries starting with `!` exclude what the others match. */
function matcher(globs) {
  const include = globs.filter((g) => !g.startsWith('!')).map(globToRegExp);
  const exclude = globs.filter((g) => g.startsWith('!')).map((g) => globToRegExp(g.slice(1)));
  return (path) => include.some((re) => re.test(path)) && !exclude.some((re) => re.test(path));
}

const COMPILED = Object.entries(SENSITIVE_PATHS).map(([category, globs]) => [category, matcher(globs)]);
const ownerDecisionPath = matcher(OWNER_DECISION_PATHS);
const OWNER_DECISION = (name) => ownerDecisionPath(String(name).toLowerCase());

/** Both names of every changed file (a rename is classified by where it came from and where it went). */
export const changedPaths = (files) => files.flatMap((f) => [f.filename, f.previous_filename].filter(Boolean));

/** File names are attacker-chosen: no control characters, no `::` and no legacy `##[` workflow commands in logs. */
export const safeName = (text) =>
  String(text).replace(/[\u0000-\u001f\u007f\u2028\u2029]/g, '?').replace(/::/g, ': :').replace(/##\[/g, '# #[');

/** Documentation (Markdown, also the PR template) changes no behaviour, so it is never sensitive by itself. */
const isDoc = (path) => /\.md$/i.test(path);

/** The sensitive categories of one path (empty when the path is not sensitive). */
export function categoriesOf(path) {
  if (isDoc(path)) return [];
  return COMPILED.filter(([, matches]) => matches(path)).map(([category]) => category);
}

/**
 * The release keys of docs/plans/releases.md (`main-flows`), as tools/req-check/lib/config.mjs `PLAN_RELEASE_KEYS`; a
 * test keeps the two equal. Not imported: the daily check loads this file from the base commit on its own.
 */
export const PLAN_RELEASE_KEYS = [
  'poc', 'main-flows', 'cloud', 'admin', 'engine', 'accounts', 'import', 'ui-base', 'ds', 'screens', 'budget', 'family', 'shop-orders', 'web-mobile',
  'capital-1', 'capital-2', 'capital-3', 'capital-4', 'capital-5', 'analytics', 'beta', 'ocr-ltr', 'ocr-rtl-cjk', 'aggregators',
  'billing', 'vault', 'billing-2', 'mobile-apps', 'vault-2', 'ai', 'web-2', 'capital-6', 'reports-2', 'advisors', 'planning',
  'doc-ai', 'open-api', 'languages',
];
/** One release term of a tag: `PoC`, `лише MVP`, `PoC–PoC v2`, `v1-mobile`, `main-flows` (tools/req-check/lib/source.mjs `parseTag`). */
const RELEASE = `(?:PoC v2|PoC|MVP|v1-mobile|v1|v2|${[...PLAN_RELEASE_KEYS].sort((a, b) => b.length - a.length).join('|')})`;
/**
 * The «Перевіряється» field line, untagged or with a release tag only. Free text in the brackets would be
 * requirement prose added without the owner decision, so anything else in them is a requirement change.
 */
const TESTS_LINE_RE = new RegExp(`^[+-]- (?:\\[(?:лише )?${RELEASE}(?:–${RELEASE})?\\] )?Перевіряється:`, 'u');

/** A requirement-file diff that only rewrites the «Перевіряється» line (test paths) is no requirement change. */
const onlyTestPathsLine = (patch) =>
  Boolean(patch) &&
  patch
    .split('\n')
    .filter((l) => /^[+-]/.test(l) && !/^(?:\+\+\+|---) /.test(l))
    .every((l) => TESTS_LINE_RE.test(l));

/**
 * A requirement's text fingerprints (`docs/requirements/<area>/<ID>.fingerprints.json`; owner decision 2026-11-16,
 * items 6–8). They record when tests and code were last checked against the text, not the text itself, so they
 * need no owner decision; a PR that changes them without tests or code explains the re-check (description.mjs).
 */
export const isFingerprintFile = (name) => /^docs\/requirements\/[^/]+\/[A-Z][A-Z0-9]{1,4}-\d{2}[a-z]?\.fingerprints\.json$/.test(name);

/**
 * Changed rule or requirement files that need a recorded owner decision. `files`: `{ filename,
 * previous_filename?, patch? }`; a requirement file whose patch only touches «Перевіряється» does not count, nor
 * does a fingerprints file.
 */
export function ownerDecisionFiles(files) {
  const out = [];
  for (const f of files) {
    const names = [f.filename, f.previous_filename].filter(Boolean).filter(OWNER_DECISION).filter((n) => !isFingerprintFile(n));
    if (!names.length) continue;
    if (names.every((n) => n.startsWith('docs/requirements/')) && !f.previous_filename && onlyTestPathsLine(f.patch)) continue;
    out.push(...names);
  }
  return [...new Set(out)];
}

/**
 * Classify a PR by its changed paths (for a renamed file pass both names). `truncated`: the API listed fewer
 * files than the PR changes (it stops at 3000), so the unlisted files are taken as sensitive.
 * @returns {{ sensitive: boolean, categories: string[], files: Record<string, string[]> }}
 */
export function classifyPaths(paths, { truncated = false } = {}) {
  const files = {};
  for (const path of paths) {
    for (const category of categoriesOf(path)) (files[category] ??= []).push(path);
  }
  const categories = Object.keys(SENSITIVE_PATHS).filter((c) => files[c]);
  if (truncated) {
    files.unlisted = ['(files beyond the API limit)'];
    categories.push('unlisted');
  }
  return { sensitive: categories.length > 0, categories, files };
}

/** Classify changed files (`{ filename, previous_filename? }`) by both names. */
export const classifyFiles = (files, opts) => classifyPaths(changedPaths(files), opts);

/** Union of two classifications (a PR that edits this map is judged by the old and the new one). */
export function unionClassification(a, b) {
  if (!b) return a;
  const files = { ...a.files };
  for (const [c, list] of Object.entries(b.files ?? {})) files[c] = [...new Set([...(files[c] ?? []), ...list])];
  const order = [...Object.keys(SENSITIVE_PATHS), 'unlisted'];
  const categories = order.filter((c) => a.categories.includes(c) || b.categories.includes(c));
  return { sensitive: categories.length > 0, categories, files };
}

/** Labels for a classification: `sensitive` and one `sensitive:<category>` per category. */
export function labelsFor(classification) {
  if (!classification.sensitive) return [];
  return ['sensitive', ...classification.categories.map((c) => `sensitive:${c}`)];
}

// ---------------------------------------------------------------------------------------------------------
// Cloud or production (CICD-01 FR 3, AGENTS.md step 7): what acts on the cloud or production automatically on merge or
// push needs the owner's approval on the PR — a workflow that applies infrastructure, deploys, releases, publishes an
// image or takes cloud trust (OIDC, secrets) and has a trigger other than workflow_dispatch. Owner decision 2026-12-19
// («Лише при запуску»): a workflow started only by hand and infrastructure code (applied only by hand: workflow_dispatch
// with apply, or the owner's own tofu apply) need no approval on the PR; the owner's manual start is the approval.
// Except infra/start/** (AUTO_RUN_PATHS): infra.yml plans it with cloud credentials on push. Backed by tests: no
// workflow applies on a push (nfr11-environments); only ci-tags.yml holds `actions: write` and it dispatches only
// tag-notes.yml (owner-approval-at-run).

/** A workflow acts on the cloud or production when its text has one of these. */
const WORKFLOW_SIGNALS = [
  [/\bid-token:\s*write\b/, 'requests an OIDC token (id-token: write)'],
  [/\b(?:tofu|terraform)\s+(?:-chdir=\S+\s+)?apply\b/, 'applies infrastructure'],
  // Environment names and expression contexts are case-insensitive in GitHub Actions.
  [/^[+\- ]?\s*environment:\s*['"]?production\b/im, 'uses the production environment'],
  [/^[+\- ]?\s*environment:\s*\{[^}\n]*\bname:\s*['"]?production\b/im, 'uses the production environment'],
  [productionEnvironmentBlock, 'uses the production environment'],
  [/\b(?:docker|podman)\s+push\b|\bcosign\s+sign\b/, 'publishes or signs an image'],
  [pushingBuildAction, 'publishes an image (docker/build-push-action with push: true)'],
  [usesSecret, 'uses a secret other than GITHUB_TOKEN'],
];

/** `environment:` as a block whose `name:` (in any position) is production. */
function productionEnvironmentBlock(text) {
  const lines = text.split('\n').map((l) => l.replace(/^[+-]/, '')); // diff lines too
  for (let i = 0; i < lines.length; i++) {
    const m = /^(\s*)environment:\s*(?:#.*)?$/.exec(lines[i]);
    if (!m) continue;
    for (let j = i + 1; j < lines.length; j++) {
      if (!lines[j].trim() || /^\s*#/.test(lines[j])) continue;
      if (/^(\s*)/.exec(lines[j])[1].length <= m[1].length) break;
      if (/^\s*name:\s*['"]?production\b/i.test(lines[j])) return true;
    }
  }
  return false;
}

/**
 * The `secrets` context in any expression (`secrets.X`, `secrets['X']`, `toJSON(secrets)`, any letter case) other
 * than the job token, or `secrets: inherit`.
 */
function usesSecret(text) {
  if (/^[+\- ]?\s*secrets:\s*['"]?inherit\b/m.test(text)) return true;
  for (const [, expr] of text.matchAll(/\$\{\{([\s\S]*?)\}\}/g)) {
    if (/\bsecrets\b(?!\s*\.\s*GITHUB_TOKEN\b)/i.test(expr.replace(/'(?:[^']|'')*'/g, "''"))) return true;
  }
  return false;
}

/** docker/build-push-action (or a fork of it) with `push:` true or an expression. */
function pushingBuildAction(text) {
  return /\buses:\s*['"]?[\w.-]+\/build-push-action@/.test(text) && /^[+\- ]?\s*push:\s*['"]?(?:true|\$\{\{)/m.test(text);
}
const signal = (re, text) => (typeof re === 'function' ? re(text) : re.test(text));
/** A workflow file whose name says it deploys, releases, applies or promotes. */
const WORKFLOW_NAME = /^\.github\/workflows\/[^/]*(?:deploy|release|apply|promote|production)[^/]*\.ya?ml$/i;

/**
 * The events of a workflow's top-level `on:` (also `"on":`, `true:` as YAML 1.1 reads it), or null when they cannot be
 * read (no `on:`, two of them, a flow mapping, an expression): the caller fails closed.
 * @returns {string[] | null}
 */
export function workflowTriggers(text) {
  const lines = String(text).split('\n');
  // Every top-level line must be a plain key, a comment or blank: a quoted, escaped, tagged, complex or merge key, or a
  // multi-line scalar running into column 0, could hide the real `on` key behind a decoy line (fail closed).
  const TOP = /^(?:[A-Za-z_][\w-]*|(['"])on\1)\s*:(?:\s|$)/;
  if (lines.some((l) => /^\S/.test(l) && !/^#/.test(l) && !TOP.test(l))) return null;
  const KEY = /^(?:['"]?on['"]?|true)\s*:(.*)$/;
  const at = lines.flatMap((l, i) => (KEY.test(l) ? [i] : []));
  if (at.length !== 1) return null;
  const rest = KEY.exec(lines[at[0]])[1].replace(/\s+#.*$/, '').trim();
  const NAME = /^['"]?([a-z_]+)['"]?$/;
  if (rest) {
    const items = /^\[(.*)\]$/.exec(rest)?.[1].split(',') ?? [rest];
    const names = items.map((x) => NAME.exec(x.trim())?.[1]);
    return names.length && names.every(Boolean) ? names : null;
  }
  const names = [];
  let indent;
  for (const line of lines.slice(at[0] + 1)) {
    if (!line.trim() || /^\s*#/.test(line)) continue;
    const width = /^ */.exec(line)[0].length;
    if (width === 0) break;
    indent ??= width;
    if (width < indent) return null;
    if (width > indent) continue;
    const m = /^\s*(?:-\s*)?['"]?([a-z_]+)['"]?\s*(?::.*)?$/.exec(line.replace(/\s+#.*$/, ''));
    if (!m) return null;
    names.push(m[1]);
  }
  return names.length ? names : null;
}

/** Started only by hand: every trigger is workflow_dispatch (read from the whole text; unknown is not manual). */
const manualOnly = (content) => {
  const t = content ? workflowTriggers(content) : null;
  return Boolean(t) && t.every((x) => x === 'workflow_dispatch');
};

/**
 * Paths whose change runs with cloud credentials on merge: infra.yml runs `plan` on a push to main touching
 * infra/start/** (OIDC token, exchange secret, state keys, environment production), executing tofu-run.sh, the
 * providers and any data source of that root. Kept equal to infra.yml's push `paths:` by a test.
 */
export const AUTO_RUN_PATHS = ['infra/start/'];

/**
 * Does a PR act on the cloud or production automatically on merge or push? `files`: `{ filename, previous_filename?,
 * patch?, content?, unreadable? }` where `content` is the full text of a changed workflow (the patch shows only the
 * changed lines; without it the triggers are unknown and a cloud signal counts) and `unreadable` marks a workflow
 * change GitHub did not return (a large diff): it fails closed. `truncated`: the file list itself is incomplete.
 * @returns {{ required: boolean, reasons: string[] }}
 */
export function ownerApprovalNeeded(files, { truncated = false } = {}) {
  const reasons = truncated ? ['more files than the API lists: not all changes could be read'] : [];
  for (const f of files) {
    const names = [f.filename, f.previous_filename].filter(Boolean);
    const text = [f.patch, f.content].filter(Boolean).join('\n');
    for (const name of names) {
      if (AUTO_RUN_PATHS.some((p) => name.startsWith(p)) && !/\.md$/i.test(name)) {
        reasons.push(`${name}: runs with cloud credentials on merge (infra.yml plan on push)`);
      }
      if (!name.startsWith('.github/workflows/')) continue;
      if (f.unreadable && !text) reasons.push(`${name}: the change could not be read`);
      if (manualOnly(f.content)) continue; // the owner starts it by hand: that start is the approval
      if (WORKFLOW_NAME.test(name)) reasons.push(`${name}: a deploy/release/apply workflow`);
      for (const [re, why] of WORKFLOW_SIGNALS) if (signal(re, text)) reasons.push(`${name}: ${why}`);
    }
  }
  const unique = [...new Set(reasons)];
  return { required: unique.length > 0, reasons: unique };
}

/**
 * Documents that still need a review (owner, 2026-12-23: every other document PR is nearly free): merge rules, security
 * and access rights. A subset of OWNER_DECISION_PATHS; `*` also covers the per-release views (ARC-06.beta.md).
 */
export const REVIEWED_DOC_PATHS = [
  '**/agents.md', '**/claude.md', '**/claude.local.md', '**/.claude/**', 'evaluator/readme.md',
  'docs/requirements/00-general.md', // roles
  'docs/requirements/acc/**', 'docs/requirements/vlt/**', 'docs/requirements/cicd/**',
  'docs/requirements/prc/prc-02*', // merge automations
  'docs/requirements/arc/arc-03*', 'docs/requirements/arc/arc-06*', // space isolation; keys and secrets
  'docs/requirements/adm/adm-05*', // admin roles and security
  'docs/requirements/adv/adv-03*', 'docs/requirements/adv/adv-04*', // invitations, access control
  'docs/requirements/ai/ai-04*', 'docs/requirements/int/int-01*', // data protection in AI; API access tokens
  'docs/requirements/leg/leg-01*', // consent and privacy
  // encryption, HTTP protection and rate limits, mandatory protections, retention, data residency
  ...['01', '02', '12', '14', '15', '17'].map((n) => `docs/requirements/nfr/nfr-${n}*`),
  // flows: sign-up, sign-in, invite, account security, emergency, advisor, external API, vault, sharing, identity
  ...['01', '02', '03', '04', '30', '32', '48', '50', '56', '57', '58'].map((n) => `docs/requirements/flw/flw-${n}*`),
];
const reviewedDocPath = matcher(REVIEWED_DOC_PATHS);
/** Reviewed too, but no owner decision is asked: accepted ADRs on isolation, protection, merging, sign-in, keys, erasure, delivery; agents' access. */
export const REVIEWED_NOTE_PATHS = [...['0002', '0007', '0008', '0009', '0012', '0013', '0016', '0017'].map((n) => `docs/adr/${n}-*`), 'docs/ops/agent-access.md'];
const reviewedNotePath = matcher(REVIEWED_NOTE_PATHS);

/** The changed names that need a review although they are documents (both names of a rename). */
export const reviewedDocFiles = (files) => [
  ...ownerDecisionFiles(files).filter((n) => reviewedDocPath(n.toLowerCase())),
  ...new Set(changedPaths(files).filter((n) => reviewedNotePath(n.toLowerCase()))),
];

/** A document: Markdown, a requirement's text fingerprints, or an image or JSON Lines log among docs, design and rules; test data is not one. */
const isDocumentName = (n) =>
  !/(^|\/)(test|tests|__tests__|fixtures|e2e)\//i.test(n) &&
  (/\.md$/i.test(n) || isFingerprintFile(n) || /^(docs|design|\.claude)\/.*\.(png|jpe?g|gif|svg|webp)$/i.test(n) || /^docs\/.*\.jsonl$/i.test(n));

/** Every changed file (both names) is a document. Unknown, truncated or empty list: false. */
export function isDocumentsOnly(files, { truncated = false } = {}) {
  if (truncated || !files?.length) return false;
  return files.flatMap((f) => [f.filename, f.previous_filename].filter(Boolean)).every(isDocumentName);
}
