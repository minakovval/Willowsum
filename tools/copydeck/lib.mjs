// Pure functions of the copydeck (README.md): catalogues are flat { key: text } objects.
import { SECTIONS } from './sections.mjs';

const FORMS = ['one', 'few', 'many', 'other'];
const FILE = 'tools/copydeck/sections.mjs';
const PLACES = new Map(SECTIONS.map(([group, prefix, name]) => [prefix, { group, name }]));
const ORDER = SECTIONS.map(([group, , name]) => group + name);

// The gallery is an internal showcase of components, people never see it.
const keysOf = (uk, en) =>
  [...new Set([...Object.keys(uk), ...Object.keys(en)])].filter((key) => !key.startsWith('gallery.'));

/** The section prefix of a key: two parts when such a section exists, else one; undefined when unnamed. */
function prefixOf(key) {
  const parts = key.split('.');
  return [parts.slice(0, 2).join('.'), parts[0]].find((prefix) => PLACES.has(prefix));
}

/** One row per text, plural forms merged, in the order of SECTIONS. */
export function buildRows(uk, en) {
  const rows = new Map();
  for (const key of keysOf(uk, en)) {
    const parts = key.split('.');
    const base = parts.slice(0, -1).join('.');
    // Plural only when the key really has both forms, "goal.other" alone is a word.
    const plural =
      FORMS.includes(parts.at(-1)) &&
      [uk, en].some((c) => c[`${base}.one`] && (c[`${base}.other`] || c[`${base}.many`]));
    const id = plural ? `${base}.*` : key;
    const { group, name } = PLACES.get(prefixOf(key)) ?? { group: 'Інше', name: parts[0] };
    const row = rows.get(id) ?? { group, name, key: id, uk: new Set(), en: new Set() };
    if (uk[key]) row.uk.add(uk[key]);
    if (en[key]) row.en.add(en[key]);
    rows.set(id, row);
  }
  const at = (row) => {
    const i = ORDER.indexOf(row.group + row.name);
    return i < 0 ? ORDER.length : i;
  };
  // The sort is stable: inside a section the rows keep the catalogue order.
  return [...rows.values()]
    .sort((a, b) => at(a) - at(b))
    .map((row) => ({ ...row, uk: [...row.uk].join('\n'), en: [...row.en].join('\n') }));
}

/** Key prefixes without a section, and sections without a key. */
export function problems(uk, en) {
  const used = new Set();
  const unnamed = new Map();
  // "planning" has only two-part sections, so a new "planning.x" is named by two parts.
  const nested = new Set([...PLACES.keys()].filter((p) => p.includes('.')).map((p) => p.split('.')[0]));
  for (const key of keysOf(uk, en)) {
    const found = prefixOf(key);
    if (found) {
      used.add(found);
      continue;
    }
    const parts = key.split('.');
    const prefix = parts.slice(0, nested.has(parts[0]) ? 2 : 1).join('.');
    if (!unnamed.has(prefix)) unnamed.set(prefix, key);
  }
  return [
    ...[...unnamed].map(
      ([prefix, key]) => `no section for the prefix "${prefix}" (e.g. "${key}"): add it to ${FILE}`,
    ),
    ...[...PLACES.keys()]
      .filter((prefix) => !used.has(prefix))
      .map((prefix) => `the section "${prefix}" has no texts left: remove it from ${FILE}`),
  ];
}

/** Rows added, changed (in the order of `after`) and removed between two pairs of catalogues. */
export function changes(before, after) {
  const old = new Map(buildRows(before.uk, before.en).map((row) => [row.key, row]));
  const out = [];
  const texts = ({ uk, en }) => ({ uk, en });
  for (const row of buildRows(after.uk, after.en)) {
    const was = old.get(row.key);
    old.delete(row.key);
    const { name, key } = row;
    if (!was) out.push({ kind: 'added', name, key, new: texts(row) });
    else if (was.uk !== row.uk || was.en !== row.en)
      out.push({ kind: 'changed', name, key, old: texts(was), new: texts(row) });
  }
  for (const row of old.values())
    out.push({ kind: 'removed', name: row.name, key: row.key, old: texts(row) });
  return out;
}
