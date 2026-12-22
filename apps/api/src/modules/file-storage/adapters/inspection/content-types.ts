import { reject } from "../../domain/index.ts";

/**
 * The list of types of a package, `[Content_Types].xml`, read as OPC defines it (ISO/IEC 29500-2) for the type check
 * of a book (IMP-01@PoC FR 3, FR 14). This is a security boundary: the list is read strictly, and whatever could be
 * read in two ways is refused — markup other than `Types` with its `Default` and `Override` elements, an attribute
 * twice, two entries for one extension or part, references (`&`), percent-encoding in a part's name.
 */
export interface ContentTypes {
  /** The type of each `Override`, also of one that names no part of the package. Keys are `partKey`s. */
  readonly overrides: ReadonlyMap<string, string>;
  /** The effective type of a part: its `Override`, else the `Default` of its extension, else none. */
  typeOf(partName: string): string | undefined;
}

const NAMESPACE = "http://schemas.openxmlformats.org/package/2006/content-types";

/** Part names and extensions are equivalent without regard to the case of ASCII letters only. */
export const partKey = (name: string): string => name.replace(/[A-Z]/g, (c) => c.toLowerCase());

const extensionOf = (partName: string): string | undefined => {
  const last = partName.slice(partName.lastIndexOf("/") + 1);
  const dot = last.lastIndexOf(".");
  return dot < 0 ? undefined : last.slice(dot + 1);
};

interface Tag {
  readonly closing: boolean;
  readonly name: string;
  readonly empty: boolean;
  readonly attributes: ReadonlyMap<string, string>;
}

const NAME = "[A-Za-z_][\\w.:-]*";
const VALUE = `(?:"[^"<]*"|'[^'<]*')`;
const SKIPPED_RE = /[ \t\r\n]+|<!--(?:(?!--)[\s\S])*-->/y;
const DECLARATION_RE = /<\?xml[ \t\r\n][^<>?]*\?>/y;
const TAG_RE = new RegExp(
  `<(/?)(${NAME})((?:[ \\t\\r\\n]+${NAME}[ \\t\\r\\n]*=[ \\t\\r\\n]*${VALUE})*)[ \\t\\r\\n]*(/?)>`,
  "y",
);
const ATTRIBUTE_RE = new RegExp(`(${NAME})[ \\t\\r\\n]*=[ \\t\\r\\n]*(${VALUE})`, "g");

const refuse = (): never => reject("UNSUPPORTED_FORMAT");

/** The tags of the document in order; anything that is not a tag, a comment or blank space is refused. */
function tagsOf(xml: string): Tag[] {
  const tags: Tag[] = [];
  DECLARATION_RE.lastIndex = 0;
  let at = DECLARATION_RE.test(xml) ? DECLARATION_RE.lastIndex : 0;
  while (at < xml.length) {
    SKIPPED_RE.lastIndex = at;
    if (SKIPPED_RE.test(xml)) {
      at = SKIPPED_RE.lastIndex;
      continue;
    }
    TAG_RE.lastIndex = at;
    const tag = TAG_RE.exec(xml) ?? refuse();
    const attributes = new Map<string, string>();
    for (const [, name, quoted] of tag[3]!.matchAll(ATTRIBUTE_RE)) {
      const value = quoted!.slice(1, -1);
      // A control character in a value is normalised away by an XML reader, so the value here would not be its value.
      if (attributes.has(name!) || [...value].some((c) => c < " ")) refuse();
      attributes.set(name!, value);
    }
    const closing = tag[1] === "/";
    const empty = tag[4] === "/";
    if (closing && (empty || attributes.size > 0)) refuse();
    tags.push({ closing, name: tag[2]!, empty, attributes });
    at = TAG_RE.lastIndex;
  }
  return tags;
}

/** The values of an element that has exactly these two attributes. */
function pair(tag: Tag, first: string, second: string): [string, string] {
  const a = tag.attributes.get(first);
  const b = tag.attributes.get(second);
  if (a === undefined || b === undefined || tag.attributes.size !== 2) return refuse();
  return [a, b];
}

export function readContentTypes(text: string): ContentTypes {
  // No writer needs a reference here; one that uses it («&#80;», «&amp;») is hiding what it says.
  if (text.includes("&")) refuse();
  const tags = tagsOf(text.replace(/^\uFEFF/, ""));
  const root = tags[0] ?? refuse();
  const colon = root.name.indexOf(":");
  const prefix = root.name.slice(0, colon + 1);
  const declaration = colon < 0 ? "xmlns" : `xmlns:${root.name.slice(0, colon)}`;
  if (
    root.closing ||
    root.name !== `${prefix}Types` ||
    root.attributes.get(declaration) !== NAMESPACE ||
    (root.empty ? tags.length !== 1 : !tags.at(-1)!.closing || tags.at(-1)!.name !== root.name)
  )
    refuse();
  const defaults = new Map<string, string>();
  const overrides = new Map<string, string>();
  for (let i = 1; i < tags.length - 1; i++) {
    const tag = tags[i]!;
    if (tag.closing) refuse();
    if (tag.name === `${prefix}Default`) {
      const [extension, type] = pair(tag, "Extension", "ContentType");
      if (!/^[^./\\%]+$/.test(extension) || defaults.has(partKey(extension))) refuse();
      defaults.set(partKey(extension), type);
    } else if (tag.name === `${prefix}Override`) {
      const [partName, type] = pair(tag, "PartName", "ContentType");
      if (!partName.startsWith("/") || partName.includes("%")) refuse();
      const key = partKey(partName.slice(1));
      if (overrides.has(key)) refuse();
      overrides.set(key, type);
    } else refuse();
    // The element is empty: written as one tag, or closed at once.
    if (!tag.empty) {
      const end = tags[++i];
      if (i >= tags.length - 1 || !end!.closing || end!.name !== tag.name) refuse();
    }
  }
  return {
    overrides,
    typeOf(partName) {
      const override = overrides.get(partKey(partName));
      if (override !== undefined) return override;
      const extension = extensionOf(partName);
      // An item «a.%62in» is the part «a.bin»: which Default applies to it is not decided here.
      if (extension?.includes("%")) refuse();
      return extension === undefined ? undefined : defaults.get(partKey(extension));
    },
  };
}
