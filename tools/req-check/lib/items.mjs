// Items of a requirement text: functional requirements (FR n), acceptance criteria (AC n) and edge cases
// (EC n, the n-th bullet of «Граничні випадки»). Used by --move and --coverage.
import { SECTION, SECTION_END_RE } from './config.mjs';
import { findSection } from './markdown.mjs';
import { parseLinkBlock } from './links.mjs';

export const EDGE_CASES = 'Граничні випадки';

/**
 * Header line of a requirement that tests cannot check (legal, launch-gate and Definition-of-Done documents; owner,
 * 2026-12-01): «**Пункти для тестів:** немає». Such a requirement has no items, so it reads «немає пунктів для
 * підрахунку» on the board, and a test that names one of its items is reported by --check-mentions.
 */
export const ITEMS_NONE_MARKER = /^\*\*Пункти для тестів:\*\*\s*немає\s*$/u;

/** Items of a slice: none when its requirement's source carries the marker (a view does not copy it). */
export function itemsOfSlice(s) {
  return s.feature.doc.lines.some((l) => ITEMS_NONE_MARKER.test(l.trim())) ? [] : itemsOf(s.doc.lines);
}

/** Item kinds and the section each one lives in. */
export const ITEM_KINDS = { FR: SECTION.functional, AC: SECTION.criteria, EC: EDGE_CASES };

/**
 * Items of one text (a view or a plain requirement file).
 * @param {string[]} lines
 * @returns {{kind: string, n: number, index: number, end: number}[]}  `index` is the item's line (0-based),
 *   `end` the line after its block (the item line and its indented continuation lines)
 */
export function itemsOf(lines) {
  const out = [];
  const criteria = findSection(lines, ITEM_KINDS.AC);
  for (const [kind, label] of Object.entries(ITEM_KINDS)) {
    let sec = findSection(lines, label);
    if (!sec && kind === 'FR') {
      sec = firstList(lines);
      // The first list is the «Критерії приймання» list (a card with no FR section): it counts once, as AC.
      if (sec && criteria && criteria.lines.some((l) => l.index === sec.lines[0].index)) sec = null;
    }
    if (!sec) continue;
    let ordinal = 0;
    const body = sec.lines;
    body.forEach(({ index, text }, k) => {
      const num = /^(\d+)\.\s/.exec(text);
      const bullet = kind === 'EC' && /^[-*+]\s/.test(text);
      if (!(kind === 'EC' ? bullet : num)) return;
      ordinal++;
      let end = index + 1;
      for (let q = k + 1; q < body.length; q++) {
        const t = body[q].text;
        if (t.trim() === '') continue;
        if (!/^\s/.test(t)) break;
        end = body[q].index + 1;
      }
      out.push({ kind, n: kind === 'EC' ? ordinal : Number(num[1]), index, end });
    });
  }
  return out;
}

/**
 * Without a «Функціональні вимоги» label (architecture, NFR and delivery requirements), FR n is item n of
 * the first numbered list after the link header, up to the next heading or bold label. When that list is the
 * «Критерії приймання» list, it is not FR (it counts once, as AC).
 */
function firstList(lines) {
  const from = parseLinkBlock(lines)?.end ?? 1;
  const start = lines.findIndex((l, i) => i >= from && /^\d+\.\s/.test(l));
  if (start < 0) return null;
  const body = [];
  for (let i = start; i < lines.length && !SECTION_END_RE.test(lines[i]); i++) body.push({ index: i, text: lines[i] });
  return { start: start - 1, lines: body };
}

/** Parse `FR4`, `AC 5`, `EC2` into {kind, n}; null when the shape is wrong. */
export function parseItemRef(ref) {
  const m = /^(FR|AC|EC)\s?(\d+)$/.exec(ref.trim());
  return m ? { kind: m[1], n: Number(m[2]) } : null;
}

/**
 * Types of an item that tests do not check (owner decision 2026-12-03, SP standard: «лічильник «не тестується» з
 * типом D1–D4»; docs/decisions/log/2026-12-03-owner-sp-standard-and-tracking.md). The meaning of each type is in
 * the Step 0 decision records; the checker only needs the label.
 */
export const UNTESTABLE_TYPES = ['D1', 'D2', 'D3', 'D4'];

/** An italic note that starts with «Не тестується» (Step 0 wording), anywhere in the item's text. */
const UNTESTABLE_NOTE_RE = /(?<![*\p{L}])\*(?!\*)\s*(Не тестується(?![\p{L}])[^*]*)\*(?!\*)/gu;
const UNTESTABLE_FORM_RE = /^Не тестується\s*(?:\(([^)]*)\))?\s*(:?)\s*([\s\S]*)$/u;
const UNTESTABLE_FORM = '«*Не тестується (Dn): причина. …*»';

/**
 * The «не тестується» marker of one item: an italic note `*Не тестується (D1): причина. Рішення власника (…): …*`
 * at the end of the item's first line (or at its start, before the item's text). The reason is the note's first
 * sentence; what follows it (the owner's decision) is not read.
 * @param {string[]} lines  the item's lines (its first line and its continuation lines)
 * @returns {{type: string, reason: string}|{error: string}|null}  null: the item carries no marker
 */
export function untestableOf(lines) {
  const notes = [...lines.join('\n').matchAll(UNTESTABLE_NOTE_RE)].map((m) => m[1].replace(/\s+/g, ' ').trim());
  if (!notes.length) return null;
  if (notes.length > 1) return { error: `more than one «не тестується» note in one item; keep one ${UNTESTABLE_FORM}` };
  const m = UNTESTABLE_FORM_RE.exec(notes[0]);
  const type = (m[1] ?? '').trim();
  if (!UNTESTABLE_TYPES.includes(type)) return { error: `the «не тестується» note needs a type D1, D2, D3 or D4 in brackets, ${UNTESTABLE_FORM}; found ${m[1] === undefined ? 'none' : `«${m[1]}»`}` };
  if (!m[2]) return { error: `the «не тестується» note must read ${UNTESTABLE_FORM} (a colon after the type)` };
  // The first sentence: up to the first «. » (a full stop and a space), else the whole note.
  const cut = m[3].search(/\.\s/u);
  const reason = (cut < 0 ? m[3] : m[3].slice(0, cut + 1)).trim();
  if (!/[\p{L}\p{N}]/u.test(reason)) return { error: `the «не тестується» note needs a reason after «(${type}):», ${UNTESTABLE_FORM}` };
  return { type, reason };
}

/** The trailing «(FR n, …)» of an AC or EC: «(FR 1)», «(FR 1, 2)», «(FR 1, FR 3)», «(FR 2–4)»; before it only text, after it at most the «не тестується» note. */
const FR_LINK_RE = /\(\s*FR\s?(\d+(?:\s*[–-]\s*(?:FR\s?)?\d+)?(?:\s*,\s*(?:FR\s?)?\d+(?:\s*[–-]\s*(?:FR\s?)?\d+)?)*)\s*\)(?:\s*\.)?\s*$/u;

/**
 * The item's lines without the trailing «(FR n, …)»: the link names a number of its view, it is not part of what the
 * criterion asks for. A «не тестується» note and its text stay.
 * @param {string[]} lines
 * @returns {string[]}
 */
export function withoutFrLink(lines) {
  const end = lines.reduce((last, l, i) => (l.trim() === '' ? last : i + 1), 0);
  if (!end) return lines;
  const last = lines[end - 1].trimEnd();
  // «Текст. (FR 1)» and «Текст (FR 1).» both read «Текст.».
  const cut = last.replace(FR_LINK_RE, (m) => (/\.\s*$/u.test(m) ? '.' : '')).trimEnd().replace(/\s+\.$/u, '.');
  return cut === last ? lines : [...lines.slice(0, end - 1), cut];
}

/**
 * The FR numbers an AC or EC names in its trailing «(FR n, …)» (the format of TEMPLATE.md: every AC and EC ends with it).
 * A link elsewhere in the text is not read. Ranges are expanded (at most 50 numbers).
 * @param {string[]} lines  the item's lines (first line and continuation lines)
 * @returns {number[]}  empty when the item has no trailing link
 */
export function frLinksOf(lines) {
  let last = '';
  for (let i = lines.length - 1; i >= 0; i--) if (lines[i].trim() !== '') { last = lines[i]; break; }
  // The «не тестується» note may follow the link: it is not part of the link position.
  const text = last.replace(UNTESTABLE_NOTE_RE, '').trimEnd();
  const m = FR_LINK_RE.exec(text);
  if (!m) return [];
  const out = new Set();
  for (const part of m[1].split(',')) {
    const nums = part.match(/\d+/g).map(Number);
    const [a, b] = [nums[0], nums[1] ?? nums[0]];
    for (let n = a; n <= Math.min(b, a + 50); n++) out.add(n);
  }
  return [...out];
}
