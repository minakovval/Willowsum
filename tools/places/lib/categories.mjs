// Створено: 2026-12-31
// A source's type of place → our category code (categories.json). The keys are those of the directory of known shops
// (CATEGORY_OF_TYPE); `other` is a place whose purchases we cannot name, which still makes a name ambiguous.
import fs from 'node:fs';
import { CATEGORY_OF_TYPE } from '../../../apps/api/scripts/lib/known-shops.ts';

export const CODES = ['other', ...[...new Set(CATEGORY_OF_TYPE.values())].sort()];

export function readCategories(data = JSON.parse(fs.readFileSync(new URL('./categories.json', import.meta.url)))) {
  const maps = {};
  for (const [source, groups] of Object.entries(data)) {
    const map = (maps[source] = new Map());
    for (const [key, types] of Object.entries(groups)) {
      const code = CODES.indexOf(key);
      if (code < 0) throw new Error(`categories.json: unknown category ${key}`);
      for (const type of types) {
        if (map.has(type)) throw new Error(`categories.json: ${source} «${type}» is listed twice`);
        map.set(type, code);
      }
    }
  }
  return maps;
}

/**
 * The code of a type, or null when the file does not know it. A type written as a path («A > B > C») is looked up
 * itself, then as the subtree of each of its parts, the longest first («A > B > *», then «A > *»).
 */
export function codeOfType(map, type) {
  const exact = map.get(type);
  if (exact !== undefined) return exact;
  for (const parts = type.split(' > '); parts.length > 0; parts.pop()) {
    const code = map.get(`${parts.join(' > ')} > *`);
    if (code !== undefined) return code;
  }
  return null;
}
