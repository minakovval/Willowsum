// Check 8: hex colours and px sizes in requirements are written as token roles (`ink-muted`, `space-4`, `body-sm`),
// not as literal values. A literal is allowed only in a token table of the design-system module (the rows that give a
// token its value) and for screen widths («на ширині 1280 px»). Values that were in the requirements when the rule
// came in are listed in the baseline «file|value» (tools/req-check/token-baseline.txt); the list only shrinks: a
// listed pair that is no longer found is an error until it is removed, and `--check-token-baseline <base>` fails when
// the list gains a pair the base branch does not have. Release ds, row A1 (docs/plans/release-ds.md).
import fs from 'node:fs';

const CHECK = 'tokens';

/** Module folder whose tables give tokens their values. */
export const TOKEN_TABLE_FOLDER = 'ds';
/**
 * First header cell of a token table: colour tokens and spacing/radius scales («Токен»), the type scale («Стиль»),
 * the shadow levels («Рівень»).
 */
export const TOKEN_TABLE_HEADS = ['Токен', 'Стиль', 'Рівень'];
/**
 * Screen widths (window classes, their bounds and the widths the checks run at): a requirement may name them in px.
 * Lead decision 2026-12-19 (docs/decisions/log/2026-12-19-ds-a1-token-values-rule.md).
 */
export const SCREEN_WIDTHS = [320, 360, 375, 390, 599, 600, 768, 1023, 1024, 1279, 1280, 1439, 1440];

/**
 * `#RGB`, `#RRGGBB`, `#RRGGBBAA`. `#123` of digits only is an issue or PR number, not a colour, unless it is a grey
 * shorthand of one repeated digit (`#000`, `#333`) or written in backticks (`` `#123` ``) — see `isShortDigitColour`.
 */
export const HEX_RE = /(?<![\p{L}\p{N}_&#/])#(?:[0-9A-Fa-f]{8}|[0-9A-Fa-f]{6}|[0-9A-Fa-f]{3})(?![\p{L}\p{N}_-])/gu;
/** A number with the unit px: `16 px`, `16px`, `1,5 px`. */
export const PX_RE = /(?<![\p{L}\p{N}_.,])(\d+(?:[.,]\d+)?)\s?px(?![\p{L}\p{N}_])/gu;

export const BASELINE_HEADER = [
  '# Hex and px values in requirement files accepted when the req-check rule «tokens» came in (release ds, row A1).',
  '# One line per pair «file|value». The list only shrinks: write the value as a token role and remove its line;',
  '# never add a line (CI: node tools/req-check/index.mjs --check-token-baseline origin/main).',
  '# Regenerate after removing values: node tools/req-check/index.mjs --update-token-baseline',
];

/** A digits-only `#NNN` at `index` is a colour: one repeated digit (`#000`, `#333`) or wrapped in backticks. */
export function isShortDigitColour(line, index) {
  const hex = line.slice(index, index + 4);
  if (hex[1] === hex[2] && hex[2] === hex[3]) return true;
  return line[index - 1] === '`' && line[index + 4] === '`';
}

/** The literal values of one line: [{value, index}] (hex upper-cased, px as «N px»), screen widths left out. */
export function lineValues(line) {
  const found = [];
  for (const m of line.matchAll(HEX_RE)) {
    if (/^#\d{3}$/.test(m[0]) && !isShortDigitColour(line, m.index)) continue;
    found.push({ value: m[0].toUpperCase(), index: m.index });
  }
  for (const m of line.matchAll(PX_RE)) {
    if (SCREEN_WIDTHS.includes(Number(m[1].replace(',', '.')))) continue;
    found.push({ value: `${m[1]} px`, index: m.index });
  }
  return found.sort((a, b) => a.index - b.index);
}

/** First cell of a table row without its release tag, or null for a line that is not a table row. */
function firstCell(text) {
  if (!text.startsWith('|')) return null;
  return text.split('|')[1].replace(/^\s*\[[^\]]*\]\s*/u, '').trim();
}

/**
 * The checked lines of a requirement file as [{text, line}]: a source gives its card part and its body (release tags
 * removed, original line numbers); a card or a hand-written slice gives its lines. Generated views are not checked:
 * their lines come from the source.
 */
function checkedLines(d) {
  if (d.source) {
    const card = d.source.cardLines.slice(0, -1).map((text, i) => ({ text, line: i + 1 }));
    return [...card, ...d.source.body.map((l) => ({ text: l.text, line: l.index + 1 }))];
  }
  return d.lines.map((text, i) => ({ text, line: i + 1 }));
}

/** [{file, line, value}] of every literal outside token tables, in every requirement file of the corpus. */
export function collectValues(corpus) {
  const out = [];
  for (const d of corpus.docs) {
    if ((d.kind !== 'requirement' && d.kind !== 'slice') || d.generated) continue;
    let inTable = false;
    for (const { text, line } of checkedLines(d)) {
      const t = text.replace(/^\[[^\]]*\]\s*/u, '');
      const cell = firstCell(t);
      if (cell === null) inTable = false;
      else if (!inTable && d.folder === TOKEN_TABLE_FOLDER && TOKEN_TABLE_HEADS.includes(cell)) inTable = true;
      if (inTable) continue;
      for (const v of lineValues(text)) out.push({ file: d.rel, line, value: v.value });
    }
  }
  return out;
}

/** «file|value» pairs of the baseline file (missing file: empty). */
export function readTokenBaseline(file) {
  if (!file || !fs.existsSync(file)) return new Set();
  return parseTokenBaseline(fs.readFileSync(file, 'utf8'));
}

export function parseTokenBaseline(text) {
  return new Set(
    text
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith('# ') && l !== '#'),
  );
}

/** The baseline text for the given values: sorted unique «file|value» lines under the header. */
export function renderTokenBaseline(values) {
  const pairs = [...new Set(values.map((v) => `${v.file}|${v.value}`))].sort();
  return `${[...BASELINE_HEADER, ...pairs].join('\n')}\n`;
}

/**
 * @param {ReturnType<import('../corpus.mjs').buildCorpus>} corpus
 * @param {import('../findings.mjs').Findings} out
 * @param {{pairs: Set<string>, file: string}} baseline  `file`: repository-relative path, for stale entries
 */
export function checkTokenValues(corpus, out, baseline) {
  const found = new Set();
  for (const v of collectValues(corpus)) {
    const pair = `${v.file}|${v.value}`;
    found.add(pair);
    if (baseline.pairs.has(pair)) continue;
    const kind = v.value.startsWith('#') ? 'hex colour' : 'px size';
    out.add({
      check: CHECK,
      rule: 'token-literal',
      file: v.file,
      line: v.line,
      key: v.value,
      message: `${kind} ${v.value} outside a token table; name the token role instead (colours: DS-06, DS-07; type: DS-08; spacing and radii: DS-09). The baseline ${baseline.file} only shrinks`,
    });
  }
  for (const pair of [...baseline.pairs].sort()) {
    if (found.has(pair)) continue;
    out.add({ check: CHECK, rule: 'token-baseline-stale', file: baseline.file, key: pair, message: `baseline line «${pair}» is no longer found; remove it (node tools/req-check/index.mjs --update-token-baseline)` });
  }
}

/** Pairs of `head` that `base` does not have: the baseline must only shrink. */
export function grownPairs(base, head) {
  return [...head].filter((p) => !base.has(p)).sort();
}
