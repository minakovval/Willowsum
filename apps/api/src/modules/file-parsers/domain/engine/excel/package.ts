// The ZIP package of a book, read by its central directory. The bytes are hostile: elements may not overlap or repeat a
// name, every part is unpacked under a ceiling and its size and CRC are checked. No ZIP64, no encryption.
import { refuse } from "./refusal.ts";

export interface PackageLimits {
  readonly entries: number;
  /** Unpacked bytes of one part and of all parts read together. */
  readonly partBytes: number;
  readonly totalBytes: number;
}

export const PACKAGE_LIMITS: PackageLimits = {
  entries: 1_000,
  partBytes: 200 * 1024 * 1024,
  totalBytes: 512 * 1024 * 1024,
};

/** Unpacking is a port: the domain has no I/O, the real one is in `adapters/excel/`. */
export interface Unzip {
  /** A raw deflate stream unpacked; never more than `cap` bytes (at least one) are written. */
  readonly inflate: (data: Uint8Array, cap: number) => Uint8Array | "too-large" | "damaged";
  readonly crc32: (bytes: Uint8Array) => number;
}

export interface Package {
  /** The unpacked part, or null when the package has none of this name. Names are case-insensitive. */
  readonly read: (name: string) => Uint8Array | null;
}

export const isZip = (bytes: Uint8Array): boolean =>
  bytes[0] === 0x50 &&
  bytes[1] === 0x4b &&
  ((bytes[2] === 3 && bytes[3] === 4) || (bytes[2] === 5 && bytes[3] === 6));

interface Entry {
  readonly method: number;
  readonly crc: number;
  readonly packed: number;
  readonly unpacked: number;
  readonly local: number;
  readonly name: Buffer;
  from: number;
}

function directoryEnd(buf: Buffer): number {
  for (let at = buf.length - 22; at >= Math.max(0, buf.length - 22 - 0xffff); at--) {
    if (buf.readUInt32LE(at) === 0x06054b50 && at + 22 + buf.readUInt16LE(at + 20) === buf.length) return at;
  }
  return refuse();
}

function entriesOf(buf: Buffer, limits: PackageLimits): Map<string, Entry> {
  const end = directoryEnd(buf);
  const count = buf.readUInt16LE(end + 10);
  const size = buf.readUInt32LE(end + 12);
  const start = buf.readUInt32LE(end + 16);
  // Another disk, ZIP64 markers, or a directory that does not end where its end record starts.
  if (buf.readUInt32LE(end + 4) !== 0 || count !== buf.readUInt16LE(end + 8) || start + size !== end)
    refuse();
  if (count > limits.entries) refuse("too-large");
  const entries = new Map<string, Entry>();
  let at = start;
  for (let i = 0; i < count; i++) {
    if (at + 46 > end || buf.readUInt32LE(at) !== 0x02014b50) refuse();
    if (buf.readUInt16LE(at + 8) & 0x41) refuse("password-protected");
    const nameEnd = at + 46 + buf.readUInt16LE(at + 28);
    const next = nameEnd + buf.readUInt16LE(at + 30) + buf.readUInt16LE(at + 32);
    if (next > end) refuse();
    const name = buf.subarray(at + 46, nameEnd);
    const key = name.toString("utf8").toLowerCase();
    if (entries.has(key)) refuse();
    entries.set(key, {
      method: buf.readUInt16LE(at + 10),
      crc: buf.readUInt32LE(at + 16),
      packed: buf.readUInt32LE(at + 20),
      unpacked: buf.readUInt32LE(at + 24),
      local: buf.readUInt32LE(at + 42),
      name,
      from: 0,
    });
    at = next;
  }
  if (at !== end) refuse();
  // Elements follow one another: an overlapping «bomb» unpacks the same bytes many times.
  let taken = 0;
  for (const entry of [...entries.values()].sort((a, b) => a.local - b.local)) {
    const { local, name } = entry;
    if (local < taken || local + 30 > start || buf.readUInt32LE(local) !== 0x04034b50) refuse();
    const nameLength = buf.readUInt16LE(local + 26);
    entry.from = local + 30 + nameLength + buf.readUInt16LE(local + 28);
    taken = entry.from + entry.packed;
    if (taken > start || !name.equals(buf.subarray(local + 30, local + 30 + nameLength))) refuse();
  }
  return entries;
}

export function openPackage(
  bytes: Uint8Array,
  unzip: Unzip,
  limits: PackageLimits = PACKAGE_LIMITS,
): Package {
  const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const entries = entriesOf(buf, limits);
  let left = limits.totalBytes;
  const inflate = (data: Uint8Array, cap: number): Uint8Array => {
    const part = unzip.inflate(data, cap);
    return typeof part === "string" ? refuse(part === "too-large" ? "too-large" : "damaged-book") : part;
  };
  return {
    read(name) {
      const entry = entries.get(name.toLowerCase());
      if (!entry) return null;
      const cap = Math.min(limits.partBytes, left);
      if (entry.unpacked > cap) refuse("too-large");
      const data = buf.subarray(entry.from, entry.from + entry.packed);
      const part = entry.method === 0 ? data : entry.method === 8 ? inflate(data, cap) : refuse();
      if (part.length !== entry.unpacked || unzip.crc32(part) !== entry.crc) refuse();
      left -= part.length;
      return part;
    },
  };
}
