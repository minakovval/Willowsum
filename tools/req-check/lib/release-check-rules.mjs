// Створено: 2026-12-18
// `--release <ключ>` (docs/plans/release-dev-rules.md, ПРЛ-10…ПРЛ-12): check 6 (a number needs a unit), check 9 (evaluative
// words after «Then») and check 13 (the section «Права доступу») over the views of one release. Pure functions.
import { itemsOf } from './items.mjs';
import { SOURCE_LINK_RE, DIR, sourceLineOf, stripData, wordRe } from './release-check.mjs';

/** Units of check 6: exact short forms. A number followed by one of them (or by a stem of `UNIT_STEMS`) has its unit. */
export const UNITS = ['€', '$', '₴', '%', 'грн', 'с', 'сек', 'хв', 'год', 'мс', 'px', 'пкс', 'pt', 'em', 'rem', 'dp', 'Гц', 'кБ', 'КБ', 'МБ', 'ГБ', 'ТБ', 'Б', 'MB', 'GB', 'KB', 'kB', 'ms', 'EUR', 'USD', 'UAH', 'PLN', 'CZK'];
/** Unit words by stem (Ukrainian inflections: «день, дні, днів»). */
export const UNIT_STEMS = [
  'секунд', 'хвилин', 'годин', 'доб', 'ден', 'дні', 'дня', 'днів', 'тиж', 'місяц', 'міс', 'рок', 'рік', 'років', 'роки',
  'символ', 'знак', 'рядк', 'рядок', 'стовпц', 'колонк', 'слів', 'слов', 'байт', 'піксел', 'відсот', 'гривн', 'євро', 'долар', 'злот', 'крон',
  'запит', 'запис', 'елемент', 'штук', 'раз', 'пункт', 'крок', 'сторін', 'файл', 'вкладен', 'рівн', 'позиц', 'кроків', 'спроб', 'учасник',
  'користувач', 'транзакц', 'рахунк', 'категор', 'підкатегор', 'мітк', 'тег', 'бюджет', 'простор', 'пристр', 'сесі', 'токен', 'ряд', 'клітин', 'карт', 'блок', 'кадр',
];
const unitRe = new RegExp(`^\\s?(?:(?:${UNITS.map((u) => u.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})(?![\\p{L}\\p{N}])|(?:${UNIT_STEMS.join('|')})[\\p{L}]*)`, 'iu');
/** A ratio after the number («4,5 : 1», «3:1»): the number has its unit. */
const RATIO_RE = /^\s?:\s?\d/u;
/** Words that make a number a bound; «до N» and «більше N» without ≤, < and a unit are blocked. */
const BOUND_WORDS = ['понад', 'більше', 'менше', 'до'];
const NUM = '\\d+(?:[.,]\\d+)?(?:\\s?[–-]\\s?\\d+(?:[.,]\\d+)?)?';
const boundRe = new RegExp(`(?<![\\p{L}\\p{N}])(${BOUND_WORDS.join('|').replace(/ /g, '[ \\u00a0]+')})[ \\u00a0]+(?!\\d{4}-\\d{2})(${NUM})(?![\\p{L}\\p{N}])(?![.,]\\d)(?!-\\d)`, 'giu');

/** Bound phrases of one text without a unit: `[{phrase}]`. «≤ N» and «< N» are not matched (the symbol stands between). */
export function numbersWithoutUnit(text) {
  const out = [];
  for (const m of text.matchAll(boundRe)) {
    const rest = text.slice(m.index + m[0].length);
    // «5-го» is an ordinal; «4,5 : 1» is a ratio (contrast), its unit is «: N».
    if (/^-[\p{L}]/u.test(rest) || RATIO_RE.test(rest) || unitRe.test(rest)) continue;
    out.push(m[0]);
  }
  return out;
}

const EVAL_WORDS = ['коректно', 'правильно', 'зрозуміло', 'належним чином'].map((w) => ({ w, re: wordRe(w) }));
const THEN_RE = /(?<![\p{L}\p{N}])Then(?![\p{L}\p{N}])/u;
const NOT_APPLICABLE_RE = /^не стосується\s*(?:[—–:-]\s*)?\.?$/iu;
const RIGHTS_RE = /^(?:\[[^\]]*\]\s*)?\*\*Права доступу\.?\*\*\.?\s*(.*)$/u;
const NEXT_HEADING_RE = /^(?:\[[^\]]*\]\s*)?\*\*[^*]+\*\*\s*$|^#{1,6}\s/u;

/** The text of «Права доступу» of a view (same line after the heading, or the lines up to the next heading); null when none. */
export function rightsText(lines) {
  for (let i = 0; i < lines.length; i++) {
    const m = RIGHTS_RE.exec(lines[i].trim());
    if (!m) continue;
    const parts = [m[1]];
    for (let j = i + 1; j < lines.length && !NEXT_HEADING_RE.test(lines[j].trim()); j++) parts.push(lines[j]);
    return parts.join(' ').replace(/\s+/g, ' ').trim();
  }
  return null;
}

/**
 * Errors of checks 6, 9 and 13.
 * @param {{views: {rel: string, text: string}[], sources?: Map<string, string>}} input
 * @returns {{file: string, line: number, criterion: number, message: string}[]}
 */
export function releaseRuleErrors({ views, sources = new Map() }) {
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
    for (const it of itemsOf(lines)) {
      let afterThen = false;
      for (let i = it.index; i < it.end; i++) {
        const text = stripData(lines[i]);
        // ПРЛ-10: a bound («понад 3») needs a unit, ≤ or <.
        for (const phrase of numbersWithoutUnit(text)) out.push({ ...at(i), criterion: 6, message: `число без одиниці: «${phrase}»` });
        // ПРЛ-11: whole evaluative words after Then in an AC.
        if (it.kind !== 'AC') continue;
        let from = 0;
        if (!afterThen) {
          const t = THEN_RE.exec(text);
          if (!t) continue;
          afterThen = true;
          from = t.index + t[0].length;
        }
        const tail = text.slice(from);
        for (const { w, re } of EVAL_WORDS) if (re.test(tail)) out.push({ ...at(i), criterion: 9, message: `«${w}» в Then` });
      }
    }
    // ПРЛ-12: the section «Права доступу» with a text or «не стосується — причина».
    const rights = rightsText(lines);
    const file = srcPath ?? v.rel;
    if (rights === null || rights === '') out.push({ file, line: 1, criterion: 13, message: 'немає «Права доступу»' });
    else if (NOT_APPLICABLE_RE.test(rights)) out.push({ file, line: 1, criterion: 13, message: '«не стосується» без причини' });
  }
  return out;
}
