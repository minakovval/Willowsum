// A strict reader of the designer's mark files (DS-02): only <svg>, <g> and <path> with transforms and fills. Editor
// metadata (<metadata>, c2pa) and <title>/<desc> are dropped; anything else (scripts, styles, links, events) is refused.

const ALLOWED = {
  svg: new Set(['viewBox', 'role', 'aria-label', 'version', 'width', 'height', 'fill', 'id']),
  g: new Set(['transform', 'fill', 'id']),
  path: new Set(['d', 'transform', 'fill', 'id']),
};
const TAG = /<(\/?)([A-Za-z][\w:.-]*)((?:\s+[\w:.-]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>/y;
const ATTRIBUTE = /([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
const PATH_DATA = /^[MmLlHhVvCcSsQqTtAaZz0-9\s,.+\-eE]+$/;
// Each part can start in only one way, so a malformed list is refused in linear time.
const FUNCTION = String.raw`(?:matrix|translate|scale|rotate|skewX|skewY)\([-+0-9.eE\s,]+\)`;
const TRANSFORM = new RegExp(String.raw`^\s*${FUNCTION}(?:\s*(?:,\s*)?${FUNCTION})*\s*$`);

/** The text without the parts that draw nothing. */
export function stripMetadata(text) {
  return text
    .replace(/^\uFEFF/, '')
    .replace(/<\?[\s\S]*?\?>/g, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(metadata|title|desc)\b[^>]*?\/>/g, '')
    .replace(/<(metadata|title|desc|c2pa:[\w-]+)\b[^>]*>[\s\S]*?<\/\1>/g, '')
    .replace(/<c2pa:[\w-]+\b[^>]*?\/>/g, '')
    .replace(/\s+xmlns:c2pa\s*=\s*(?:"[^"]*"|'[^']*')/g, '');
}

const colour = (value, file) => {
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(value);
  if (!m) throw new Error(`${file}: fill «${value}» is not a #RRGGBB colour`);
  const hex = m[1].length === 3 ? [...m[1]].map((c) => c + c).join('') : m[1];
  return `#${hex.toUpperCase()}`;
};

/** `{ viewBox: [x, y, size, size], shapes: [{ d, transform?, fill }] }` of one mark file. */
export function parseMark(text, file = 'mark.svg') {
  const source = stripMetadata(text).trim();
  const fail = (why) => {
    throw new Error(`${file}: ${why}`);
  };
  const stack = [];
  const shapes = [];
  let viewBox;
  let at = 0;
  while (at < source.length) {
    const space = /\s*/y;
    space.lastIndex = at;
    space.exec(source);
    at = space.lastIndex;
    TAG.lastIndex = at;
    const m = TAG.exec(source);
    if (!m) fail(`unexpected content «${source.slice(at, at + 40)}»`);
    at = TAG.lastIndex;
    const [, closing, name, rawAttributes, selfClosing] = m;
    if (closing) {
      if (stack.pop()?.name !== name) fail(`</${name}> closes nothing`);
      continue;
    }
    if (!Object.hasOwn(ALLOWED, name)) fail(`<${name}> is not allowed (only svg, g and path)`);
    if ((name === 'svg') !== (stack.length === 0)) fail(`<${name}> is in the wrong place`);
    if (stack.at(-1)?.name === 'path') fail('a <path> has no children');
    const attributes = {};
    for (const [, key, double, single] of rawAttributes.matchAll(ATTRIBUTE)) {
      if (key === 'xmlns' || key.startsWith('xmlns:')) continue;
      if (!ALLOWED[name].has(key)) fail(`attribute «${key}» of <${name}> is not allowed`);
      attributes[key] = double ?? single;
    }
    const { transform } = attributes;
    if (transform !== undefined && !TRANSFORM.test(transform)) fail(`transform «${transform}» is not allowed`);
    const parent = stack.at(-1);
    const transforms = [...(parent?.transforms ?? []), ...(transform ? [transform.trim()] : [])];
    const fill = attributes.fill === undefined ? parent?.fill : colour(attributes.fill, file);
    if (name === 'svg') {
      const box = (attributes.viewBox ?? '').trim().split(/[\s,]+/).map(Number);
      if (box.length !== 4 || box.some((n) => !Number.isFinite(n)) || box[2] <= 0 || box[2] !== box[3])
        fail('a square viewBox is required');
      viewBox = box;
    }
    if (name === 'path') {
      const d = (attributes.d ?? '').trim().replace(/\s+/g, ' ');
      if (!d || !PATH_DATA.test(d)) fail('a <path> needs plain path data');
      if (!fill) fail('every shape needs a fill');
      shapes.push({ d, ...(transforms.length ? { transform: transforms.join(' ') } : {}), fill });
    }
    if (!selfClosing) stack.push({ name, transforms, fill });
  }
  if (stack.length) fail(`<${stack.at(-1).name}> is not closed`);
  if (!shapes.length) fail('no shape');
  return { viewBox, shapes };
}
