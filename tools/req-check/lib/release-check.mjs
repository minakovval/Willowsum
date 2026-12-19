// Створено: 2026-12-18
// `--release <ключ>` (docs/plans/release-dev-rules.md, ПРЛ-5…ПРЛ-9): quality checks 1 (source), 4 (vague words),
// 5 («не вживати» of the glossary) and 17 (TBD, «уточнити») over the requirements of one release only: its views
// `*.<key>.md`, with the errors pointed at the source file line when the view line comes from a source.
// Text inside «…» and `…` is data and is never blocked. Pure functions; the caller reads the files.
import { itemsOf } from './items.mjs';
import { SOURCE_MARKER, splitTag } from './source.mjs';

/** Vague words of check 4 (whole words, any case). «швидкого» is a different form and is not matched. */
export const VAGUE_WORDS = ['тощо', 'і т. д.', 'за потреби', 'якщо можливо', 'зазвичай', 'швидко', 'зручно', 'інтуїтивно', 'достатньо'];

const WORD_L = '(?<![\\p{L}\\p{N}])';
const WORD_R = '(?![\\p{L}\\p{N}])';
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** A whole-word matcher; spaces in a phrase match any run of spaces (including a non-breaking one). */
export const wordRe = (w, flags = 'iu') => new RegExp(`${WORD_L}${escapeRe(w).replace(/ /g, '[ \\u00a0]+')}${WORD_R}`, flags);

/** The line with «…» and `…` spans blanked (same length, so offsets stay). */
export function stripData(line) {
  return line.replace(/«[^»]*»|`[^`]*`/gu, (m) => ' '.repeat(m.length));
}

/**
 * Glossary pairs from the section «0.6 Глосарій» of 00-general.md: the table column «Не вживати» (empty today).
 * A missing section, table or column throws: check 5 must not pass silently.
 * @returns {{bad: string, use: string}[]}
 */
export function glossaryBanned(generalText) {
  const lines = (generalText ?? '').replace(/\r\n?/g, '\n').split('\n');
  const start = lines.findIndex((l) => /^##\s+0\.6\b/u.test(l));
  if (start < 0) throw new Error('00-general.md: no section «0.6 Глосарій» (check 5)');
  const out = [];
  let col = -1;
  for (let i = start + 1; i < lines.length; i++) {
    const l = lines[i].trim();
    if (/^##\s/.test(l)) break;
    if (!l.startsWith('|')) continue;
    const cells = l.replace(/^\|/, '').replace(/\|\s*$/, '').split('|').map((c) => c.trim());
    if (col < 0) {
      col = cells.findIndex((c) => /^Не вживати$/iu.test(c));
      if (col < 0) throw new Error('00-general.md 0.6: the glossary table has no column «Не вживати» (check 5)');
      continue;
    }
    if (cells.every((c) => /^:?-+:?$/.test(c))) continue;
    const use = cells[0].replace(/\s*\([^)]*\)\s*/g, ' ').replace(/[«»]/g, '').trim().toLowerCase();
    for (const bad of (cells[col] ?? '').split(/[;,]/).map((x) => x.replace(/[«»]/g, '').trim()).filter(Boolean)) out.push({ bad, use });
  }
  if (col < 0) throw new Error('00-general.md 0.6: no glossary table (check 5)');
  return out;
}

export const SOURCE_LINK_RE = /^>\s*Згенеровано з \[([^\]]+\.md)\]/u;
export const DIR = (rel) => rel.slice(0, rel.lastIndexOf('/') + 1);
const bare = (l) => l.replace(/^\s*(?:\d+\.|#\.|[-*+]) /u, '').trim();

/** Source line number (1-based) whose untagged text is the view line; null when not found. */
export function sourceLineOf(sourceLines, viewLine) {
  const want = bare(viewLine);
  if (!want) return null;
  const i = sourceLines.findIndex((l) => bare(splitTag(l).text) === want);
  return i < 0 ? null : i + 1;
}

const HAS_SOURCE = [
  /^-\s*(?:\[[^\]]*\]\s*)?Сценарії:\s*(?!—\s*$)\S/mu,
  // «Рішення власника» and «Джерело:» stand alone (bold or not) or as an item of «Зв'язки» (TEMPLATE.md: `- Джерело: …`).
  /^(?:-\s*)?(?:\[[^\]]*\]\s*)?\*{0,2}Рішення власника(?!\p{L})/mu,
  /^-\s*(?:\[[^\]]*\]\s*)?Спільні правила:[^\n]*(?:П-\d+|NFR-\d+)/mu,
  /^(?:-\s*)?(?:\[[^\]]*\]\s*)?\*{0,2}Джерело(?:\*\*)?:/mu,
];

/**
 * Errors of one release.
 * @param {{views: {rel: string, text: string}[], sources?: Map<string, string>, general?: string}} input
 *   `sources`: rel path → text of the source files named by the views' header line
 * @returns {{file: string, line: number, criterion: number, message: string}[]}
 */
export function releaseErrors({ views, sources = new Map(), general }) {
  const banned = glossaryBanned(general).map((b) => ({ ...b, re: wordRe(b.bad) }));
  const vague = VAGUE_WORDS.map((w) => ({ w, re: wordRe(w) }));
  const tbd = [{ w: 'TBD', re: wordRe('TBD', 'u') }, { w: 'уточнити', re: wordRe('уточнити') }];
  const out = [];
  for (const v of views) {
    const lines = v.text.replace(/\r\n?/g, '\n').split('\n');
    const srcRel = SOURCE_LINK_RE.exec(lines[1] ?? '')?.[1];
    const srcPath = srcRel ? DIR(v.rel) + srcRel : null;
    const srcLines = srcPath && sources.has(srcPath) ? sources.get(srcPath).replace(/\r\n?/g, '\n').split('\n') : null;
    const at = (index) => {
      const n = srcLines ? sourceLineOf(srcLines, lines[index]) : null;
      return n ? { file: srcPath, line: n } : { file: v.rel, line: index + 1 };
    };
    // The card part of the source (before «## Джерело зрізів») holds «Рішення власника» and «Джерело»; the view holds the rest.
    const card = srcLines ? srcLines.slice(0, Math.max(0, srcLines.findIndex((l) => l.startsWith(SOURCE_MARKER)))).join('\n') : '';
    const body = `${lines.join('\n')}\n${card}`;
    if (!HAS_SOURCE.some((re) => re.test(body))) {
      out.push({ file: srcPath ?? v.rel, line: 1, criterion: 1, message: 'немає джерела (потрібні «Сценарії», «Рішення власника», П-правило чи NFR у «Спільні правила» або рядок «Джерело»)' });
    }
    for (const it of itemsOf(lines)) {
      for (let i = it.index; i < it.end; i++) {
        const text = stripData(lines[i]);
        const where = () => at(i);
        for (const { w, re } of vague) if (re.test(text)) out.push({ ...where(), criterion: 4, message: `«${w}»` });
        for (const b of banned) if (b.re.test(text)) out.push({ ...where(), criterion: 5, message: `«${b.bad}» → «${b.use}»` });
      }
    }
    // ПРЛ-9: check 17 covers the whole text of the requirement (not only FR, AC, EC), outside «…», `…` and fenced code.
    let fence = false;
    lines.forEach((l, i) => {
      if (/^\s*```/.test(l)) fence = !fence;
      if (fence || i === 1) return;
      const text = stripData(l);
      for (const { w, re } of tbd) if (re.test(text)) out.push({ ...at(i), criterion: 17, message: `«${w}»` });
    });
  }
  return out;
}

/** `файл:рядок критерій N: що не так`. */
export const formatError = (e) => `${e.file}:${e.line} критерій ${e.criterion}: ${e.message}`;
