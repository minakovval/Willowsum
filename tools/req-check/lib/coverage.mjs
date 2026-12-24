// --coverage: tests named by item («ACC-01 FR 12», «UX-09@PoC AC7», «BUD-16 EC2») mapped to the items of
// the release views, and coverage per release. An item of a source is one source line, so a test written
// against FR 3 of the PoC view also covers that item in every later view that keeps the line, whatever its
// number there. A line written twice only because its «(FR n)» differs between the releases is one item too (textKey).
import { MODEL_RELEASES, PLAN_KEYS_ALT, releaseIndex, canonicalRelease } from './config.mjs';
import { itemsOfSlice, untestableOf, frLinksOf, withoutFrLink, UNTESTABLE_TYPES, ITEMS_NONE_MARKER } from './items.mjs';
import { hashItem } from './fingerprints.mjs';

export { ITEMS_NONE_MARKER };

/** A requirement ID with an optional release: an old value or a key of docs/plans/releases.md (`ACC-01@accounts`). */
const REQ_RE = new RegExp(`(?<![\\p{L}\\p{N}_-])([A-Z][A-Z0-9]{1,4}-\\d{2}[a-z]?)(?:@(PoC v2|PoC|MVP|v1-mobile|v1|v2|${PLAN_KEYS_ALT}))?(?![A-Za-z0-9_])`, 'gu');
const KIND = { FR: 'FR', AC: 'AC', EC: 'EC', item: 'FR', criterion: 'AC', acceptance: 'AC' };
const REF_RE = /\b(FR|AC|EC|item|criterion|acceptance)\s?(\d+)(?:\s?[–-]\s?(?:(?:FR|AC|EC)\s?)?(\d+))?/g;

/**
 * A line with this marker (in a comment) is not read for mentions: the requirements checker's own tests hold
 * fixture texts that name made-up items of a real ID («BUD-16 FR 9»), which are neither coverage nor errors.
 */
export const IGNORE_MENTION = 'req-check-ignore-mention';

/**
 * Mentions of items in the text of test files.
 * @param {{rel: string, text: string}[]} files
 * @returns {{file: string, line: number, id: string, release: string|null, kind: string, n: number}[]}
 */
export function findMentions(files) {
  const out = [];
  for (const { rel, text } of files) {
    // A release named once for a requirement anywhere in the file applies to its plain mentions.
    const fileRelease = new Map();
    const lines = text.split('\n').map((l) => (l.includes(IGNORE_MENTION) ? '' : l));
    for (const m of lines.join('\n').matchAll(REQ_RE)) {
      if (!m[2]) continue;
      const r = canonicalRelease(m[2]); // `poc` is «PoC»
      const prev = fileRelease.get(m[1]);
      fileRelease.set(m[1], prev === undefined || prev === r ? r : null);
    }
    lines.forEach((line, i) => {
      const reqs = [...line.matchAll(REQ_RE)];
      reqs.forEach((m, k) => {
        const end = k + 1 < reqs.length ? reqs[k + 1].index : line.length;
        const tail = line.slice(m.index + m[0].length, end);
        for (const r of tail.matchAll(REF_RE)) {
          const kind = KIND[r[1]];
          const a = Number(r[2]);
          const b = r[3] ? Number(r[3]) : a;
          for (let n = a; n <= Math.min(b, a + 50); n++) out.push({ file: rel, line: i + 1, id: m[1], release: m[2] ? canonicalRelease(m[2]) : fileRelease.get(m[1]) ?? null, kind, n });
        }
      });
    });
  }
  return out;
}

/** The coverage key of an item of an explicit slice: its source line for a generated view, else slice + item. */
export function itemCoverageKey(s, it) {
  const g = s.doc.generated;
  return g ? `${g.sourceRel}:${g.lineMap[it.index] + 1}` : `${s.sid}:${it.kind}${it.n}`;
}

/**
 * Items of an explicit slice with their coverage key and their «не тестується» marker (`untestable`: {type,
 * reason}, {error} for a malformed one, or null).
 */
export function sliceItemsOf(s) {
  return itemsOfSlice(s).map((it) => ({ ...it, key: itemCoverageKey(s, it), untestable: untestableOf(s.doc.lines.slice(it.index, it.end)), frLinks: it.kind === 'FR' ? [] : frLinksOf(s.doc.lines.slice(it.index, it.end)) }));
}

/**
 * The same item of one requirement in another release view: requirement, kind and the text without its number and
 * without the trailing «(FR n)». A source that keeps «[лише poc] … » next to «[лише accounts] … (FR 8)» holds one
 * criterion on two lines, and the test of the first checks the second.
 */
export const textKey = (s, it) => `${s.id}:${it.kind}:${hashItem(withoutFrLink(s.doc.lines.slice(it.index, it.end)))}`;

/** «Шкала стилів:» with a table or list below: that content is outside the item's lines, so equal headers prove nothing. */
const isHeader = (s, it) => /:\s*$/u.test(withoutFrLink(s.doc.lines.slice(it.index, it.end)).join('\n'));

/** A well-formed «не тестується» marker: the item is out of the coverage count. */
export const isUntestable = (it) => Boolean(it.untestable?.type);

/** «D1: 2, D4: 1» from a {type: count} map, in type order. */
export const untestableByTypeText = (byType) => UNTESTABLE_TYPES.filter((t) => byType[t]).map((t) => `${t}: ${byType[t]}`).join(', ');

/**
 * The marker without a type D1–D4 or a reason is a check error (owner decision 2026-12-03, SP standard, PR A1),
 * reported once per source line (at the source, through the findings' redirect).
 * @param {ReturnType<import('./model.mjs').buildModel>} model
 * @param {import('./findings.mjs').Findings} out
 */
export function checkUntestable(model, out) {
  const seen = new Set();
  for (const s of model.slices.values()) {
    if (!s.explicit) continue;
    for (const it of sliceItemsOf(s)) {
      if (!it.untestable?.error || seen.has(it.key)) continue;
      seen.add(it.key);
      out.add({ check: 'criteria', rule: 'untestable-marker', file: s.doc.rel, line: it.index + 1, key: `${it.kind}${it.n}`, message: `${it.kind} ${it.n}: ${it.untestable.error}` });
    }
  }
}

/**
 * AC and EC (by coverage key) whose «(FR n)» names different FR in different release views of the same source: the
 * link is by number, and an FR added or removed before FR n shifts the numbers, so the link cannot be trusted in any
 * view. An FR replaced by its own variant at the same number («[лише poc]» line, then «[ds]» line) is not a shift:
 * the link names the variant of its view. So a link is ambiguous when its FR in one view is missing in the other
 * view, or is there under a different number.
 * @param {ReturnType<import('./model.mjs').buildModel>} model
 * @returns {Map<string, {rel: string, line: number, item: string, sids: string[]}>}
 */
export function ambiguousFrLinks(model) {
  const seen = new Map();
  const out = new Map();
  // FR n of view a, read in view b: missing there, or the same FR line under another number in b. A link to an FR
  // that view a does not have is fr-link-no-item, not a shift.
  const shifted = (a, b, n) => {
    const k = a.frKey.get(n);
    if (k === undefined) return false;
    if (!b.frKey.has(n)) return true;
    return k !== b.frKey.get(n) && b.frNum.has(k);
  };
  for (const s of model.slices.values()) {
    if (!s.explicit) continue;
    const items = sliceItemsOf(s);
    const frs = items.filter((x) => x.kind === 'FR');
    const view = { sid: s.sid, frKey: new Map(frs.map((x) => [x.n, x.key])), frNum: new Map(frs.map((x) => [x.key, x.n])) };
    for (const it of items) {
      if (it.kind === 'FR' || !it.frLinks.length) continue;
      const v = { ...view, rel: s.doc.rel, line: it.index + 1, item: `${it.kind} ${it.n}`, links: it.frLinks };
      const prev = seen.get(it.key) ?? [];
      if (!out.has(it.key)) {
        // One source line: the same links in every view.
        const f = prev.find((p) => v.links.some((n) => shifted(p, v, n) || shifted(v, p, n)));
        if (f) out.set(it.key, { rel: f.rel, line: f.line, item: f.item, sids: [f.sid, v.sid] });
      }
      seen.set(it.key, [...prev, v]);
    }
  }
  return out;
}

/**
 * A «(FR n)» at the end of an AC or EC that names an FR the slice does not have: the link guards nothing, and the
 * FR it should cover would silently stay uncovered. Reported once per source line, under the criteria check.
 * @param {ReturnType<import('./model.mjs').buildModel>} model
 * @param {import('./findings.mjs').Findings} out
 */
export function checkFrLinks(model, out) {
  const seen = new Set();
  for (const [key, a] of ambiguousFrLinks(model)) {
    seen.add(key);
    out.add({ check: 'criteria', rule: 'fr-link-ambiguous', file: a.rel, line: a.line, key: a.item, message: `${a.item}: «(FR …)» names different FR in ${a.sids.join(' and ')} (the FR numbers differ between the release views); put new FR after the existing ones so every view keeps the numbers` });
  }
  for (const s of model.slices.values()) {
    if (!s.explicit) continue;
    const items = sliceItemsOf(s);
    const frs = new Set(items.filter((x) => x.kind === 'FR').map((x) => x.n));
    for (const it of items) {
      if (seen.has(it.key)) continue;
      const bad = it.frLinks.filter((n) => !frs.has(n));
      if (!bad.length) continue;
      seen.add(it.key);
      out.add({ check: 'criteria', rule: 'fr-link-no-item', file: s.doc.rel, line: it.index + 1, key: `${it.kind}${it.n}`, message: `${it.kind} ${it.n}: «(FR ${bad.join(', ')})» names ${bad.length > 1 ? 'items' : 'an item'} the requirement does not have` });
    }
  }
}

/**
 * Map mentions to items and count coverage per release.
 * @param {ReturnType<import('./model.mjs').buildModel>} model
 * @param {ReturnType<typeof findMentions>} mentions
 */
export function computeCoverage(model, mentions) {
  // Items of every explicit slice; key = source line for a generated view, else slice + item.
  const sliceItems = new Map();
  for (const s of model.slices.values()) {
    if (!s.explicit) continue;
    sliceItems.set(s.sid, sliceItemsOf(s));
  }
  const covered = new Map();
  // Stable keys of the covered items (history.json v2, owner decision 2026-12-03): «<ID>:<fingerprint>», the item's
  // text hash as in <ID>.fingerprints.json, so a renumbered or moved item keeps its key and a reworded one gets a new one.
  const itemKeys = new Set();
  const unresolved = [];
  // A test that names an item marked «не тестується»: the marker and the test contradict each other.
  const contradictions = [];
  for (const m of mentions) {
    const f = model.features.get(m.id);
    if (!f) continue;
    const explicit = f.slices.filter((s) => s.explicit);
    if (!explicit.length) continue;
    const want = m.release ?? explicit[0].release;
    const s = explicit.filter((x) => releaseIndex(x.release) <= releaseIndex(want)).pop() ?? explicit[0];
    const it = sliceItems.get(s.sid).find((x) => x.kind === m.kind && x.n === m.n);
    if (!it) {
      unresolved.push({ ...m, sid: s.sid });
      continue;
    }
    if (isUntestable(it)) {
      contradictions.push({ ...m, sid: s.sid, type: it.untestable.type, reason: it.untestable.reason });
      continue;
    }
    if (!covered.has(it.key)) covered.set(it.key, []);
    covered.get(it.key).push(`${m.file}:${m.line}`);
    itemKeys.add(`${s.id}:${hashItem(s.doc.lines.slice(it.index, it.end))}`);
  }
  // An item whose text (without «(FR n)») a covered item of the same requirement has is covered too. Such items are
  // NOT put in `covered`, like the derived FR below: the fingerprint of the item the test names guards the text, and
  // a reworded twin has another text key, so it stops being covered.
  const coveredTexts = new Set();
  for (const [sid, items] of sliceItems) for (const it of items) if (covered.has(it.key) && !isHeader(model.slices.get(sid), it)) coveredTexts.add(textKey(model.slices.get(sid), it));
  const rows = [];
  const ambiguous = ambiguousFrLinks(model);
  for (const [sid, items] of sliceItems) {
    const s = model.slices.get(sid);
    // Owner decision 2026-12-18 (docs/decisions/log/2026-12-18-fr-coverage-from-ac.md): an FR no test names is
    // covered when it has AC/EC that name it in their trailing «(FR n)», every such AC/EC that tests can check is
    // covered, and at least one is. Derived items are NOT put in `covered` (the map that fingerprints read): no
    // fingerprint is required for a derived-only FR, since the fingerprints of its AC/EC already guard the text.
    // A link whose FR numbers name different FR in different views (ambiguousFrLinks) derives nothing.
    const texts = new Map(items.map((x) => [x, textKey(s, x)]));
    const named = (x) => covered.has(x.key) || coveredTexts.has(texts.get(x));
    const linked = (fr) => items.filter((x) => x.kind !== 'FR' && x.frLinks.includes(fr.n) && !isUntestable(x));
    const derivedFR = new Set(items.filter((x) => x.kind === 'FR' && !isUntestable(x) && !named(x)).filter((fr) => {
      const ls = linked(fr);
      return ls.length > 0 && ls.every((x) => named(x) && !ambiguous.has(x.key));
    }).map((x) => x.key));
    const count = (kind) => {
      const xs = items.filter((x) => x.kind === kind && !isUntestable(x));
      const isCov = (x) => named(x) || derivedFR.has(x.key);
      return { total: xs.length, covered: xs.filter(isCov).length, missing: xs.filter((x) => !isCov(x)).map((x) => `${kind}${x.n}`) };
    };
    const untestable = items.filter(isUntestable).map((x) => ({ item: `${x.kind}${x.n}`, ...x.untestable }));
    rows.push({ sid, id: s.id, release: s.release, FR: count('FR'), frDerived: derivedFR.size, AC: count('AC'), EC: count('EC'), untestable });
  }
  rows.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : releaseIndex(a.release) - releaseIndex(b.release)));
  return { rows, unresolved, contradictions, covered, itemKeys, mentions: mentions.length, items: covered.size };
}

/**
 * Mentions in test files that name an item the requirement does not have (`CICD-06@PoC has no AC3`): a wrong
 * number makes coverage silently wrong, so `--check-mentions` (CI, job `requirements`) fails on any of them.
 * @param {ReturnType<typeof computeCoverage>} cov
 * @returns {{file: string, line: number, rule: string, message: string}[]} one per distinct file, line and item
 */
export function danglingMentions(cov) {
  const seen = new Set();
  const out = [];
  for (const m of cov.unresolved) {
    const message = `${m.sid} has no ${m.kind}${m.n}: name an item of that view («${m.id}@<release> FR 3», «AC 2», «EC 1»), or a table criterion by its words («criterion «…»»)`;
    const key = `${m.file}:${m.line}:${message}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ file: m.file, line: m.line, rule: 'mention-no-item', message });
  }
  return out;
}

/**
 * Mentions in test files that name an item marked «не тестується»: the marker says no test checks it, so one of
 * the two is wrong (owner decision 2026-12-03, SP standard, PR A1). `--check-mentions` fails on any of them.
 * @param {ReturnType<typeof computeCoverage>} cov
 */
export function untestableMentions(cov) {
  const seen = new Set();
  const out = [];
  for (const m of cov.contradictions ?? []) {
    const message = `${m.sid} ${m.kind}${m.n} is marked «не тестується» (${m.type}: ${m.reason}), but this test names it: drop the item from the test name, or remove the marker from the requirement source (change-requirement)`;
    const key = `${m.file}:${m.line}:${message}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ file: m.file, line: m.line, rule: 'mention-untestable', message });
  }
  return out;
}

/** Untestable items of the rows of one release: their number and the number per type. */
export function untestableCount(rows) {
  const byType = {};
  for (const r of rows) for (const u of r.untestable ?? []) byType[u.type] = (byType[u.type] ?? 0) + 1;
  return { total: Object.values(byType).reduce((a, n) => a + n, 0), byType };
}

/** Markdown report of the coverage. */
export function renderCoverage(cov) {
  const pct = (c, t) => (t ? `${Math.round((100 * c) / t)} %` : '—');
  const L = ['# Item coverage by tests', ''];
  L.push(`${cov.mentions} item mentions in test files, ${cov.items} distinct items covered. A test names an item as «<ID> FR 3», «<ID>@PoC AC7», «<ID> EC2» (also «item n» = FR, «criterion n» = AC); a plain ID means the release named for it elsewhere in the file, else its first slice.`, '');
  L.push('## Per release', '', '| Release | Slices | FR covered | AC covered | EC covered |', '| --- | ---: | ---: | ---: | ---: |');
  for (const r of MODEL_RELEASES) {
    const rs = cov.rows.filter((x) => x.release === r);
    if (!rs.length) continue;
    const sum = (k, f) => rs.reduce((a, x) => a + x[k][f], 0);
    L.push(`| ${r} | ${rs.length} | ${sum('FR', 'covered')} / ${sum('FR', 'total')} (${pct(sum('FR', 'covered'), sum('FR', 'total'))}) | ${sum('AC', 'covered')} / ${sum('AC', 'total')} (${pct(sum('AC', 'covered'), sum('AC', 'total'))}) | ${sum('EC', 'covered')} / ${sum('EC', 'total')} (${pct(sum('EC', 'covered'), sum('EC', 'total'))}) |`);
  }
  // Items marked «не тестується» are not in the counts above; their own counter is a separate line, so the table
  // rows keep their format for the readers that parse them.
  L.push('');
  for (const r of MODEL_RELEASES) {
    const rs = cov.rows.filter((x) => x.release === r);
    if (!rs.length) continue;
    const u = untestableCount(rs);
    L.push(`${r} — не тестується: ${u.total}${u.total ? ` (${untestableByTypeText(u.byType)})` : ''}`);
  }
  // FR counted as covered through the AC and EC that name them «(FR n)» (included in the FR column above); only when there are some.
  L.push('');
  for (const r of MODEL_RELEASES) {
    const rs = cov.rows.filter((x) => x.release === r);
    if (!rs.length) continue;
    const d = rs.reduce((a, x) => a + x.frDerived, 0);
    if (d) L.push(`${r} — FR покрито через AC/EC: ${d}`);
  }
  L.push('', '## Slices with tests', '', '| Slice | FR | AC | EC | Not covered |', '| --- | ---: | ---: | ---: | --- |');
  for (const x of cov.rows.filter((y) => y.FR.covered + y.AC.covered + y.EC.covered > 0)) {
    L.push(`| ${x.sid} | ${x.FR.covered}/${x.FR.total} | ${x.AC.covered}/${x.AC.total} | ${x.EC.covered}/${x.EC.total} | ${[...x.FR.missing, ...x.AC.missing, ...x.EC.missing].join(', ') || '—'} |`);
  }
  // A slice no test names is the one a reader looks for: list it with its totals, not only by its absence above.
  const untested = cov.rows.filter((y) => y.FR.covered + y.AC.covered + y.EC.covered === 0);
  L.push('', `## Slices without tests (${untested.length})`, '');
  if (untested.length) {
    L.push('| Slice | FR | AC | EC |', '| --- | ---: | ---: | ---: |');
    for (const x of untested) L.push(`| ${x.sid} | 0/${x.FR.total} | 0/${x.AC.total} | 0/${x.EC.total} |`);
  } else L.push('None.');
  const marked = cov.rows.flatMap((x) => (x.untestable ?? []).map((u) => ({ sid: x.sid, ...u })));
  L.push('', `## Items marked «не тестується» (${marked.length})`, '');
  if (marked.length) {
    L.push('Not counted above as covered or not covered; a test that names one fails --check-mentions.', '', '| Slice | Item | Type | Reason |', '| --- | --- | --- | --- |');
    for (const u of marked) L.push(`| ${u.sid} | ${u.item} | ${u.type} | ${u.reason.replace(/\|/g, '\\|')} |`);
  } else L.push('None.');
  L.push('', `## Mentions that name no item (${cov.unresolved.length})`, '');
  L.push(cov.unresolved.length ? cov.unresolved.map((m) => `- ${m.file}:${m.line} — ${m.sid} has no ${m.kind}${m.n}`).join('\n') : 'None.');
  L.push('');
  return L.join('\n');
}

/**
 * Coverage per release as JSON for the progress dashboard (PRC-02, owner decision 2026-11-19): FR, AC and EC
 * covered / total per release, the time it was computed and the main commit it was computed on. The page shows
 * only these numbers; it never estimates one that is missing.
 * @param {ReturnType<typeof computeCoverage>} cov
 * @param {{sha?: string|null, generatedAt?: string, features?: {titles: Map<string, string>, fingerprintErrors: Map<string, number>, blocks?: object}}} [meta]
 *   features: the title of every requirement and the fingerprint errors per requirement ID; given, the JSON also
 *   lists the PoC features (version 2, `featuresSummary`) and the next release (`next`, `nextReleaseSummary`; null
 *   without `next` in blocks.json)
 */
export function coverageSummary(cov, { sha = null, generatedAt = new Date().toISOString(), features = null } = {}) {
  const releases = [];
  const untestable = [];
  for (const release of MODEL_RELEASES) {
    const rs = cov.rows.filter((x) => x.release === release);
    if (!rs.length) continue;
    const sum = (k) => ({ covered: rs.reduce((a, x) => a + x[k].covered, 0), total: rs.reduce((a, x) => a + x[k].total, 0) });
    const FR = sum('FR');
    const AC = sum('AC');
    const EC = sum('EC');
    releases.push({ release, slices: rs.length, FR, AC, EC, items: { covered: FR.covered + AC.covered + EC.covered, total: FR.total + AC.total + EC.total } });
    // Kept out of `releases`, whose rows keep their shape for the progress page: a list of its own.
    untestable.push({ release, ...untestableCount(rs) });
  }
  // distinct: items named by tests in any release (the «distinct items covered» of --coverage); the progress page's
  // history adds one point of it per merge (tools/progress-dashboard/history.mjs).
  // itemKeys: the stable keys of the covered items, sorted; history.mjs records the ones new at each merge.
  return { schema: 1, version: 2, generatedAt, sha, releases, untestable, distinct: { covered: cov.items, mentions: cov.mentions }, itemKeys: [...(cov.itemKeys ?? [])].sort(), ...(features ? { blocks: (features.blocks?.blocks ?? []).map((b) => ({ id: b.id, name: b.name, note: b.note })), features: featuresSummary(cov, features), next: nextReleaseSummary(cov, features) } : {}) };
}

/** Ukrainian names of the requirement sections (ID prefix = folder of docs/requirements). An unknown prefix shows as itself. */
export const SECTION_NAMES = {
  ACC: 'Рахунки', ADM: 'Адмін-панель', ADV: 'Поради та аналітика', AI: 'ШІ-помічник', ARC: 'Архітектура', AST: 'Активи', BUD: 'Бюджет',
  CHT: 'Графіки', CICD: 'Поставка та CI/CD', CMP: 'Компоненти інтерфейсу', CRY: 'Криптоактиви', DAT: 'Дані', DOC: 'Документи', DS: 'Дизайн-система', ENG: 'Рушій розпізнавання',
  FCS: 'Прогнози', FIN: 'Фінанси', FLW: 'Потоки', GRID: 'Таблиці', IMP: 'Імпорт', INS: 'Страхування', INT: 'Інтеграції', INV: 'Інвестиції',
  JRN: 'Подорожі користувача', L10N: 'Локалізація', LEG: 'Юридичні вимоги', NFR: 'Нефункціональні вимоги', NOT: 'Сповіщення', PLN: 'Плани', PLT: 'Платформа',
  PRC: 'Процес вимог', RPT: 'Звіти', SCR: 'Екрани', SUB: 'Підписки', SUP: 'Підтримка', UX: 'Взаємодія', VAL: 'Валідація', VLT: 'Сейф', WGT: 'Віджети',
};

/**
 * Block of every requirement ID from the blocks config (tools/progress-dashboard/blocks.json).
 * @param {{blocks: {id: string, ids: string[]}[]}} config
 * @param {string[]} ids  the PoC requirement IDs
 * @returns {{block: Map<string, string>, unmapped: string[], duplicated: string[], stale: string[]}}
 */
export function assignBlocks(config, ids) {
  const block = new Map();
  const duplicated = new Set();
  for (const b of config.blocks) for (const id of b.ids) {
    if (block.has(id)) duplicated.add(id);
    else block.set(id, b.id);
  }
  return { block, unmapped: ids.filter((id) => !block.has(id)), duplicated: [...duplicated], stale: [...block.keys()].filter((id) => !ids.includes(id)) };
}

/** Status of a PoC feature whose view has no numbered FR, AC or EC: readiness is not measured (owner, 2026-11-27). */
export const NO_ITEMS = 'немає пунктів для підрахунку';

/**
 * The features of the PoC release for the progress page: one per requirement that has a PoC view. Status:
 * «готово» — every FR, AC and EC named by a test and no fingerprint error; «у роботі» — some covered (an open PR
 * that names the ID is added by the page, from the GitHub API); «не почато» — none covered; «немає пунктів для
 * підрахунку» — the view has no numbered FR, AC or EC (items.total = 0), so readiness is not measured (owner,
 * 2026-11-27). A requirement that is not in the PoC release is not listed.
 * @param {ReturnType<typeof computeCoverage>} cov
 * @param {{titles: Map<string, string>, fingerprintErrors: Map<string, number>, blocks?: {blocks: {id: string, ids: string[]}[]}|null}} meta
 * @param {string} [release]  the requirement slice to list (default PoC; nextReleaseSummary passes the next release's)
 * @param {Map<string, string>|null} [map]  block of every ID; default: the PoC blocks of meta.blocks
 */
export function featuresSummary(cov, { titles, fingerprintErrors, blocks = null }, release = 'PoC', map = null) {
  const out = [];
  if (!map) map = blocks ? assignBlocks(blocks, cov.rows.filter((x) => x.release === 'PoC').map((x) => x.id)).block : new Map();
  for (const r of cov.rows.filter((x) => x.release === release)) {
    const covered = r.FR.covered + r.AC.covered + r.EC.covered;
    const total = r.FR.total + r.AC.total + r.EC.total;
    const fp = fingerprintErrors.get(r.id) ?? 0;
    const status = total === 0 ? NO_ITEMS : covered === total && fp === 0 ? 'готово' : covered > 0 ? 'у роботі' : 'не почато';
    const prefix = r.id.slice(0, r.id.indexOf('-'));
    out.push({ id: r.id, title: titles.get(r.id) ?? '', section: prefix, sectionName: SECTION_NAMES[prefix] ?? prefix, block: map.get(r.id) ?? 'other', FR: { covered: r.FR.covered, total: r.FR.total }, AC: { covered: r.AC.covered, total: r.AC.total }, EC: { covered: r.EC.covered, total: r.EC.total }, items: { covered, total }, fingerprintErrors: fp, status });
  }
  return out;
}

/**
 * Block of every requirement of the next release (blocks.json `next`, owner decision 2026-12-04): the PoC block of the
 * ID when blocks.json maps it there, else the block `next.ids` gives it. The PoC mapping is reused as is; `next.ids`
 * holds only the IDs the PoC blocks do not have.
 * @param {{blocks: {id: string, ids: string[]}[], next?: {ids?: Record<string, string[]>}}} config
 * @param {string[]} ids  the requirement IDs of the next release
 * @returns {{block: Map<string, string>, unmapped: string[], duplicated: string[], stale: string[], unknownBlocks: string[]}}
 *   duplicated: an ID of `next.ids` that a PoC block or another `next.ids` block already has; stale: an ID of
 *   `next.ids` that is not in the next release; unknownBlocks: a key of `next.ids` that is not a PoC block
 */
export function assignNextBlocks(config, ids) {
  const poc = new Map();
  for (const b of config.blocks) for (const id of b.ids) if (!poc.has(id)) poc.set(id, b.id);
  const known = new Set(config.blocks.map((b) => b.id));
  const extra = new Map();
  const duplicated = new Set();
  const extraIds = config.next?.ids ?? {};
  for (const [blockId, list] of Object.entries(extraIds)) for (const id of list) {
    if (poc.has(id) || extra.has(id)) duplicated.add(id);
    else extra.set(id, blockId);
  }
  const block = new Map();
  for (const id of ids) {
    const b = poc.get(id) ?? extra.get(id);
    if (b) block.set(id, b);
  }
  return {
    block,
    unmapped: ids.filter((id) => !block.has(id)),
    duplicated: [...duplicated],
    stale: [...extra.keys()].filter((id) => !ids.includes(id)),
    unknownBlocks: Object.keys(extraIds).filter((k) => !known.has(k)),
  };
}

/**
 * The next release for the progress page (owner decision 2026-12-04, option а: a block of its own, computed in the
 * same --coverage-json run): its key and name from blocks.json `next`, the requirement slice it is counted from — the
 * first of `next.slices` that has requirements (`accounts` once the `--move` batch after the PoC has tagged items with
 * the key, «PoC v2» until then) —, FR, AC and EC covered / total of that slice and its features, with the statuses and
 * blocks of the PoC list. null without `next` in blocks.json or when no slice of `next.slices` has requirements.
 * @param {ReturnType<typeof computeCoverage>} cov
 * @param {{titles: Map<string, string>, fingerprintErrors: Map<string, number>, blocks?: object|null}} meta
 */
export function nextReleaseSummary(cov, meta) {
  const next = meta.blocks?.next;
  if (!next || !Array.isArray(next.slices)) return null;
  const slice = next.slices.find((s) => cov.rows.some((x) => x.release === s));
  if (!slice) return null;
  const rs = cov.rows.filter((x) => x.release === slice);
  const sum = (k) => ({ covered: rs.reduce((a, x) => a + x[k].covered, 0), total: rs.reduce((a, x) => a + x[k].total, 0) });
  const FR = sum('FR');
  const AC = sum('AC');
  const EC = sum('EC');
  const map = assignNextBlocks(meta.blocks, rs.map((x) => x.id)).block;
  return {
    key: next.key, name: next.name, slice, slices: rs.length, FR, AC, EC,
    items: { covered: FR.covered + AC.covered + EC.covered, total: FR.total + AC.total + EC.total },
    features: featuresSummary(cov, meta, slice, map),
  };
}
