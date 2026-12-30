// The brand source folder `brand/` (DS-02): brand.json and the mark files.
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { parseMark } from './svg.mjs';

const TEXT_KEYS = ['name', 'workingName', 'senderName'];
// The name goes into code, HTML and mail headers: no quotes, shell or markup characters, line breaks, controls or
// invisible characters (a text-direction mark would make a letter's subject look different from the source).
const UNSAFE = /["'`$<>&{}();|\\\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{DI}]/u;
// The address goes into shell scripts and server configuration: a host name of at least two labels and nothing else.
const HOST = /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/;

const outline = (mark) => JSON.stringify([mark.viewBox, mark.shapes.map((s) => [s.d, s.transform ?? ''])]);

/** `{ brand, viewBox, shapes: [{ d, transform? }], light: [colour], dark: [colour], mono: [colour] }` */
export function loadSource(root) {
  const dir = path.join(root, 'brand');
  const brand = JSON.parse(readFileSync(path.join(dir, 'brand.json'), 'utf8'));
  for (const key of TEXT_KEYS)
    if (typeof brand[key] !== 'string' || !brand[key].trim() || UNSAFE.test(brand[key]))
      throw new Error(`brand/brand.json: «${key}» must be a non-empty string without quotes, \` $ < > & { } ( ) ; | \\, line breaks or invisible characters`);
  if (typeof brand.appHost !== 'string' || !HOST.test(brand.appHost))
    throw new Error('brand/brand.json: «appHost» must be a host name (lower-case letters, digits, dots, hyphens)');
  if (!/^\S+$/.test(brand.name)) throw new Error('brand/brand.json: «name» is one word');
  const { background, radius, markScale, fullBleedScale } = brand.icon ?? {};
  const share = (n) => n > 0 && n <= 1;
  if (!/^#[0-9A-F]{6}$/i.test(background) || !(radius >= 0 && radius <= 32) || !share(markScale) || !share(fullBleedScale))
    throw new Error('brand/brand.json: «icon» needs background #RRGGBB, radius 0–32, markScale and fullBleedScale 0–1');
  const read = (name) => parseMark(readFileSync(path.join(dir, name), 'utf8'), `brand/${name}`);
  const light = read('mark-light.svg');
  const dark = read('mark-dark.svg');
  const mono = existsSync(path.join(dir, 'mark-mono.svg')) ? read('mark-mono.svg') : undefined;
  for (const [name, other] of [['mark-dark.svg', dark], ['mark-mono.svg', mono]])
    if (other && outline(other) !== outline(light))
      throw new Error(`brand/${name}: its shapes differ from brand/mark-light.svg (only the colours may differ)`);
  const fills = (mark) => mark.shapes.map((s) => s.fill);
  return {
    brand,
    viewBox: light.viewBox,
    shapes: light.shapes.map(({ d, transform }) => ({ d, ...(transform ? { transform } : {}) })),
    light: fills(light),
    dark: fills(dark),
    mono: mono ? fills(mono) : light.shapes.map(() => light.shapes[0].fill),
  };
}
