import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { readBoards } from "./board-map-lib.mjs";

/**
 * B1 (docs/plans/release-ui-base.md): the register of a batch of design changes (canvas-process.md §5, rules 19-22 and
 * 12б). Pure functions plus the readers of the repository files; no network, no token, no browser.
 *
 * Sources: the boards of `design/canvas-proposals/<batch>/canvas.json` (an approved board is a register item; the
 * overview board is none), the optional state file `design/canvas-proposals/<batch>/register.json` (status, PR link and
 * library components per item, the requirement IDs that carry a rule, items without a board) and the file names of
 * `docs/requirements/` (which IDs exist). The S1л `manifest.json` is optional and only read. Nothing is written back.
 */

export const STATUSES = ["не почато", "у PR", "злито", "перевірено на знімку"];
const CLOSED = new Set(["злито", "перевірено на знімку"]);
const OVERVIEW = /^Огляд/u;
const RULE_BOARD = /^П-\d/u;
const SCREEN_BOARD = /^Е-\d/u;
const REQUIREMENT_FILE = /^([A-ZА-ЯІЇЄҐ]+-\d+[а-яa-z]?)\./u;

/** Raised for input the script cannot work with; the CLI prints the message and exits with 2. */
export class RegisterError extends Error {
  constructor(problems) {
    super(problems.join("\n"));
    this.problems = problems;
  }
}

const byText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const cell = (s) => String(s).replace(/\|/g, "\\|");

/** Remark numbers after «№» in a board title: «№ 5, 15–20, 32» -> [5, 15, 16, …, 20, 32]; none -> []. */
export function remarkNumbers(title) {
  const i = String(title).indexOf("№");
  if (i < 0) return [];
  const out = new Set();
  for (const part of String(title).slice(i + 1).split(",")) {
    const m = /^\s*(\d+)\s*(?:[–-]\s*(\d+))?\s*$/u.exec(part);
    if (!m) continue;
    const [a, b] = [Number(m[1]), Number(m[2] ?? m[1])];
    for (let n = a; n <= b && n - a < 200; n++) out.add(n);
  }
  return [...out].sort((x, y) => x - y);
}

/** IDs of the requirement files under `docs/requirements/` (`BUD-03.poc.md` -> `BUD-03`), sorted. */
export function readRequirementIds(root) {
  const dir = path.join(root, "docs/requirements");
  if (!existsSync(dir)) return [];
  const ids = new Set();
  for (const f of readdirSync(dir, { recursive: true })) {
    const m = REQUIREMENT_FILE.exec(path.basename(String(f)));
    if (m) ids.add(m[1]);
  }
  return [...ids].sort(byText);
}

const LOG_SECTION = /^##\s+Що змінено в вимогах/mu;
const REQUIREMENT_REF = /\b[A-ZА-ЯІЇЄҐ]+-\d+[а-яa-z]?\b/gu;

/**
 * Requirement IDs per board prefix from the decision log of the batch: a file of `docs/decisions/log/` that links the
 * batch folder (`design/canvas-proposals/<batch>/`) and has the section «Що змінено в вимогах (правило → вимоги)», whose
 * bullets read `- П-1 «Кнопки»: CMP-01, DS-06 (…), …` (a bullet may continue on the next indented lines). Returns
 * `{ "П-1": ["CMP-01", …], … }`; IDs without a requirement file (`STANDARD.md`, prose) are dropped by the caller.
 */
export function readLogRequirements(root, batch) {
  const dir = path.join(root, "docs/decisions/log");
  if (!existsSync(dir)) return {};
  const out = {};
  for (const f of readdirSync(dir).filter((n) => n.endsWith(".md")).sort(byText)) {
    const text = readFileSync(path.join(dir, f), "utf8");
    if (!text.includes(`design/canvas-proposals/${batch}/`)) continue;
    const head = LOG_SECTION.exec(text);
    if (!head) continue;
    const body = text.slice(head.index + head[0].length).split(/^## /mu)[0];
    for (const bullet of body.split(/^- /mu).slice(1)) {
      const m = /^((?:П|Е)-\d+)[^:]*:([\s\S]*)$/u.exec(bullet);
      if (m) out[m[1]] = [...new Set([...(out[m[1]] ?? []), ...(m[2].match(REQUIREMENT_REF) ?? [])])];
    }
  }
  return out;
}

/**
 * @param {{batch: string, boards: object[], state?: object|null, requirementIds: string[], manifest?: object|null, logRequirements?: object}} input
 * `logRequirements`: `readLogRequirements` — a board's rules count as carried into the requirements by the batch decision log.
 * `boards`: the boards of this batch as `readBoards` gives them. Throws `RegisterError` with every problem found.
 */
export function buildRegister({ batch, boards, state = null, requirementIds, manifest = null, logRequirements = {} }) {
  const problems = [];
  const st = state ?? {};
  const known = new Set(requirementIds);
  const libraryIds = new Set((manifest?.library?.entries ?? []).flatMap((e) => e.components ?? []));
  if (st.batch !== undefined && st.batch !== batch) problems.push(`register.json: batch "${st.batch}" is not "${batch}"`);

  const approved = boards.filter((b) => b.state === "approved" && !OVERVIEW.test(b.title)).sort((a, b) => byText(a.file, b.file));
  const skippedProposals = boards.filter((b) => b.state !== "approved").length;
  const files = new Set(approved.map((b) => b.file.split("/").pop()));
  for (const f of Object.keys(st.items ?? {})) if (!files.has(f)) problems.push(`register.json: item "${f}" is not a board of the batch`);

  const items = [];
  const rules = [];
  approved.forEach((b, i) => {
    const name = b.file.split("/").pop();
    const prefix = /^\S+/u.exec(b.title)?.[0] ?? "";
    const id = `${batch}-${String(i + 1).padStart(2, "0")}`;
    const s = st.items?.[name] ?? {};
    const status = s.status ?? STATUSES[0];
    if (!STATUSES.includes(status)) problems.push(`register.json: item "${name}": unknown status "${status}" (${STATUSES.join(" / ")})`);
    const kind = RULE_BOARD.test(b.title) ? "правило/компонент" : SCREEN_BOARD.test(b.title) ? "компоновка екрана" : "правило/компонент";
    const components = [...(s.components ?? [])].sort(byText);
    const library = components.map((c) => ({ component: c, sheet: libraryIds.has(c) }));
    for (const n of remarkNumbers(b.title)) {
      const key = `${prefix}#${n}`;
      const fromLog = (logRequirements[prefix] ?? []).filter((r) => known.has(r));
      const reqs = [...new Set([...(st.rules?.[key]?.requirements ?? []), ...fromLog])].sort(byText);
      for (const r of reqs) if (!known.has(r)) problems.push(`register.json: rule "${key}": requirement "${r}" has no file in docs/requirements/`);
      rules.push({ key, remark: n, item: id, board: b.file, title: b.title, requirements: reqs, updated: reqs.length > 0 });
    }
    items.push({ id, kind, board: b.file, title: b.title, status, link: s.link ?? null, components: library, open: !CLOSED.has(status) });
  });
  for (const key of Object.keys(st.rules ?? {})) if (!rules.some((r) => r.key === key)) problems.push(`register.json: rule "${key}" is on no board of the batch`);

  for (const [i, x] of (st.extra ?? []).entries()) {
    const where = `register.json: extra[${i}]`;
    if (typeof x.id !== "string" || !x.id.startsWith(`${batch}-`)) problems.push(`${where}: id must start with "${batch}-"`);
    else if (items.some((it) => it.id === x.id)) problems.push(`${where}: id "${x.id}" is taken`);
    if (!x.kind || !x.link) problems.push(`${where}: kind and link (the PR) are required`);
    const status = x.status ?? STATUSES[0];
    if (!STATUSES.includes(status)) problems.push(`${where}: unknown status "${status}"`);
    items.push({ id: x.id, kind: x.kind ?? "", board: null, title: x.title ?? x.kind ?? "", status, link: x.link ?? null, components: [], open: !CLOSED.has(status) });
  }
  if (problems.length) throw new RegisterError(problems);

  items.sort((a, b) => byText(a.id, b.id));
  return {
    version: 1,
    batch,
    counts: {
      items: items.length,
      openItems: items.filter((x) => x.open).length,
      rules: rules.length,
      rulesUpdated: rules.filter((r) => r.updated).length,
      rulesNotUpdated: rules.filter((r) => !r.updated).length,
      skippedProposals,
    },
    items,
    rules,
    missing: {
      rulesNotInRequirements: rules.filter((r) => !r.updated).map((r) => r.key),
      openItems: items.filter((x) => x.open).map((x) => x.id),
      componentsNotOnLibrarySheet: items.flatMap((x) => x.components.filter((c) => !c.sheet).map((c) => `${x.id}: ${c.component}`)),
    },
  };
}

const list = (xs, f) => (xs.length ? xs.map(f) : ["—"]);

export function renderRegisterMarkdown(reg) {
  const c = reg.counts;
  return [
    `# Реєстр партії ${reg.batch}`,
    "",
    `Пунктів: ${c.items} (відкритих: ${c.openItems}); правил дошок: ${c.rules}, вимогу оновлено: ${c.rulesUpdated}, ще ні: ${c.rulesNotUpdated}.`,
    "",
    "## Пункти",
    "",
    "| ID | Вид | Дошка | Статус | PR | Бібліотека |",
    "| --- | --- | --- | --- | --- | --- |",
    ...reg.items.map(
      (x) =>
        `| ${x.id} | ${x.kind} | ${x.board ? `${cell(x.title)} (\`${x.board}\`)` : cell(x.title)} | ${x.status} | ${x.link ? cell(x.link) : "—"} | ${x.components.length ? x.components.map((k) => `${k.component}${k.sheet ? "" : " (немає на аркуші)"}`).join(", ") : "—"} |`,
    ),
    "",
    "## Правила дошок",
    "",
    "| Правило | Пункт | Вимогу оновлено: так/ні | Вимоги |",
    "| --- | --- | --- | --- |",
    ...reg.rules.map((r) => `| ${r.key} | ${r.item} | ${r.updated ? "так" : "ні"} | ${r.requirements.length ? r.requirements.join(", ") : "—"} |`),
    "",
    "## Бракує",
    "",
    `### Правила, ще не перенесені у вимоги, 12б (${reg.missing.rulesNotInRequirements.length})`,
    "",
    ...list(reg.missing.rulesNotInRequirements, (k) => `- ${k}`),
    "",
    `### Відкриті пункти (${reg.missing.openItems.length})`,
    "",
    ...list(reg.missing.openItems, (k) => `- ${k}`),
    "",
    `### Компоненти без картинки на аркуші «бібліотека» (${reg.missing.componentsNotOnLibrarySheet.length})`,
    "",
    ...list(reg.missing.componentsNotOnLibrarySheet, (k) => `- ${k}`),
    "",
  ].join("\n");
}

/** Reads the batch from `root`. Throws `RegisterError` when the batch, a JSON file or the state file is unusable. */
export function loadRegister({ root, batch, manifestPath }) {
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(batch ?? "")) throw new RegisterError([`--batch must be a date YYYY-MM-DD, got "${batch ?? ""}"`]);
  const dir = path.join(root, "design/canvas-proposals", batch);
  if (!existsSync(path.join(dir, "canvas.json"))) {
    const pdir = path.join(root, "design/canvas-proposals");
    const have = existsSync(pdir) ? readdirSync(pdir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort(byText) : [];
    throw new RegisterError([`no batch "${batch}": design/canvas-proposals/${batch}/canvas.json is missing (batches: ${have.join(", ") || "none"})`]);
  }
  const readJson = (file) => {
    try {
      return JSON.parse(readFileSync(file, "utf8"));
    } catch (e) {
      throw new RegisterError([`${file}: ${e.message}`]);
    }
  };
  const statePath = path.join(dir, "register.json");
  const state = existsSync(statePath) ? readJson(statePath) : null;
  const manifest = manifestPath && existsSync(manifestPath) ? readJson(manifestPath) : null;
  const boards = readBoards(root).filter((b) => b.source === "proposal" && b.batch === batch);
  return buildRegister({ batch, boards, state, requirementIds: readRequirementIds(root), manifest, logRequirements: readLogRequirements(root, batch) });
}
