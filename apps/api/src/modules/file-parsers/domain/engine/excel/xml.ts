// A forward-only reader of the XML of a book. One pass with `indexOf`, so the time grows with the size on any input.
// Names are compared without their namespace prefix. Whatever is not well formed refuses the book: never a shorter one.
import { refuse } from "./refusal.ts";

export type XmlEvent = "open" | "close" | "text";

export const localName = (name: string): string => name.slice(name.indexOf(":") + 1);

const ENTITIES: Readonly<Record<string, string>> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const NUMERIC = /^#(?:\d{1,7}|x[0-9a-fA-F]{1,6})$/;

/** The five named entities and numeric references; any other `&` is not XML. */
function decoded(raw: string): string {
  let at = raw.indexOf("&");
  if (at < 0) return raw;
  const parts: string[] = [];
  let from = 0;
  for (; at >= 0; at = raw.indexOf("&", from)) {
    let end = at + 1;
    while (end < raw.length && end - at <= 9 && raw[end] !== ";") end++;
    if (raw[end] !== ";") refuse();
    const name = raw.slice(at + 1, end);
    let char: string | undefined = Object.hasOwn(ENTITIES, name) ? ENTITIES[name] : undefined;
    if (NUMERIC.test(name)) {
      const code = name[1] === "x" ? parseInt(name.slice(2), 16) : Number(name.slice(1));
      if (code <= 0x10ffff) char = String.fromCodePoint(code);
    }
    if (char === undefined) refuse();
    parts.push(raw.slice(from, at), char!);
    from = end + 1;
  }
  parts.push(raw.slice(from));
  return parts.join("");
}

const isSpace = (c: string | undefined): boolean => c === " " || c === "\n" || c === "\r" || c === "\t";

/** Strict UTF-8; no DOCTYPE and no entity declaration anywhere in the text that is then read. */
export function xmlText(bytes: Uint8Array): string {
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return refuse();
  }
  if (/<!(?:DOCTYPE|ENTITY)/i.test(text)) refuse();
  // XML reads every line end as a line feed.
  return text.includes("\r") ? text.replace(/\r\n?/g, "\n") : text;
}

export class XmlReader {
  /** The local name of the element opened or closed. */
  name = "";
  /** The decoded text of a text event. */
  text = "";
  /** The open elements, this one included on «open» and not on «close». */
  depth = 0;
  private attributes = new Map<string, string>();
  private readonly source: string;
  private readonly stack: string[] = [];
  private at = 0;
  private selfClosed = false;
  private rooted = false;

  constructor(bytes: Uint8Array) {
    this.source = xmlText(bytes);
  }

  /** An attribute by its full name. */
  get(name: string): string | undefined {
    return this.attributes.get(name);
  }

  /** An attribute with any prefix before this local name (`r:id`), never the unprefixed one. */
  getPrefixed(local: string): string | undefined {
    for (const [name, value] of this.attributes) if (name.endsWith(`:${local}`)) return value;
    return undefined;
  }

  next(): XmlEvent | null {
    const source = this.source;
    if (this.selfClosed) {
      this.selfClosed = false;
      return this.close(this.stack.at(-1)!);
    }
    while (this.at < source.length) {
      const from = this.at;
      if (source[from] !== "<") {
        const found = source.indexOf("<", from);
        this.at = found < 0 ? source.length : found;
        const raw = source.slice(from, this.at);
        if (this.stack.length > 0) {
          this.text = decoded(raw);
          return "text";
        }
        if (raw.trim() !== "") refuse();
      } else if (source.startsWith("<!--", from)) this.skip("-->", from + 4);
      else if (source.startsWith("<![CDATA[", from)) {
        if (this.stack.length === 0) refuse();
        this.skip("]]>", from + 9);
        this.text = source.slice(from + 9, this.at - 3);
        return "text";
      } else if (source.startsWith("<?", from)) {
        this.skip("?>", from + 2);
        this.declaration(source.slice(from, this.at));
      } else if (source.startsWith("</", from)) {
        this.skip(">", from + 2);
        return this.close(source.slice(from + 2, this.at - 1).trimEnd());
      } else return this.open(from + 1);
    }
    if (this.stack.length > 0 || !this.rooted) refuse();
    return null;
  }

  private skip(end: string, from: number): void {
    const found = this.source.indexOf(end, from);
    if (found < 0) refuse();
    this.at = found + end.length;
  }

  private declaration(instruction: string): void {
    if (!/^<\?xml\s/.test(instruction)) return;
    const stated = /\sencoding\s*=\s*["']([^"']*)["']/.exec(instruction)?.[1];
    if (stated !== undefined && stated.toLowerCase() !== "utf-8") refuse();
  }

  private close(full: string): XmlEvent {
    if (this.stack.pop() !== full) refuse();
    this.name = localName(full);
    this.depth = this.stack.length;
    return "close";
  }

  private word(from: number): number {
    const source = this.source;
    let at = from;
    while (at < source.length && !isSpace(source[at]) && !"/>=<\"'".includes(source[at]!)) at++;
    if (at === from) refuse();
    return at;
  }

  private space(from: number): number {
    let at = from;
    while (isSpace(this.source[at])) at++;
    return at;
  }

  private open(from: number): XmlEvent {
    const source = this.source;
    let at = this.word(from);
    const full = source.slice(from, at);
    this.attributes = new Map();
    for (;;) {
      const next = this.space(at);
      if (source[next] === ">") {
        this.at = next + 1;
        break;
      }
      if (source.startsWith("/>", next)) {
        this.at = next + 2;
        this.selfClosed = true;
        break;
      }
      if (next === at) refuse();
      const nameEnd = this.word(next);
      const equals = this.space(nameEnd);
      if (source[equals] !== "=") refuse();
      const quoteAt = this.space(equals + 1);
      const quote = source[quoteAt];
      if (quote !== '"' && quote !== "'") refuse();
      const end = source.indexOf(quote!, quoteAt + 1);
      if (end < 0) refuse();
      const name = source.slice(next, nameEnd);
      if (this.attributes.has(name)) refuse();
      this.attributes.set(name, decoded(source.slice(quoteAt + 1, end)));
      at = end + 1;
    }
    // A second root element.
    if (this.stack.length === 0 && this.rooted) refuse();
    this.rooted = true;
    this.stack.push(full);
    this.name = localName(full);
    this.depth = this.stack.length;
    return "open";
  }
}
