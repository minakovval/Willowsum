import { createGunzip } from "node:zlib";
import { ARCHIVE_LIMITS, FILE_LIMITS, FileRejectedError, reject } from "../../domain/index.ts";
import { isZip, readZipDirectory, unpackZip, type ZipBounds } from "./zip.ts";

/**
 * IMP-01@import FR 10, FR 16: a ZIP or GZ archive (not a book) unpacked into its files under the archive ceilings, in
 * the isolation worker, nothing on disk. A ceiling, an unsafe path, a password or damage rejects the whole archive.
 */
export interface ArchiveMember {
  readonly name: string; // The path in the archive: the user's text, never logged.
  readonly bytes: Uint8Array;
}

const isGzip = (bytes: Uint8Array): boolean => bytes[0] === 0x1f && bytes[1] === 0x8b;

const ANY_ENTRIES: ZipBounds = {
  entries: Number.MAX_SAFE_INTEGER,
  unpacked: 0,
  ratio: 0,
  over: "ARCHIVE_TOO_LARGE",
  encrypted: "ENCRYPTED",
};

/** A ZIP that is one document: an Office package or an OpenDocument one. */
function isBook(buf: Buffer): boolean {
  const names = new Set(readZipDirectory(buf, ANY_ENTRIES).map((e) => e.name));
  return names.has("[Content_Types].xml") || (names.has("mimetype") && names.has("META-INF/manifest.xml"));
}

/** Inside an archive: a damaged package is a file of its own, refused apart by its inspection (FR 12). */
function isInnerArchive(data: Buffer): boolean {
  if (isGzip(data)) return true;
  if (!isZip(data)) return false;
  try {
    return !isBook(data);
  } catch (error) {
    if (error instanceof FileRejectedError) return false;
    throw error;
  }
}

/** Folders and the files an operating system adds by itself are not files of the user's. */
const isJunk = (name: string): boolean =>
  /[\\/]$/.test(name) ||
  /(^|\/)__MACOSX\//.test(name) ||
  /(^|\/)(\._[^/]*|\.DS_Store|Thumbs\.db)$/.test(name);

const unsafePath = (name: string): boolean =>
  /^([\\/]|[A-Za-z]:)/.test(name) || name.split(/[\\/]/).includes("..");

function gunzip(data: Buffer, cap: number): Promise<Buffer> {
  return new Promise((resolve, fail) => {
    const stream = createGunzip({ chunkSize: 64 * 1024 });
    const chunks: Buffer[] = [];
    let total = 0;
    stream.on("data", (chunk: Buffer) => {
      total += chunk.length;
      if (total > cap) {
        stream.destroy();
        fail(new FileRejectedError("ARCHIVE_TOO_LARGE"));
      } else chunks.push(chunk);
    });
    stream.on("error", () => fail(new FileRejectedError("CORRUPTED")));
    stream.on("end", () => resolve(Buffer.concat(chunks, total)));
    stream.end(data);
  });
}

/** The files of an archive, or null when the bytes are not an archive. `name` names a GZ file's content. */
export async function expandArchive(bytes: Buffer, name: string): Promise<ArchiveMember[] | null> {
  if (!isGzip(bytes) && !(isZip(bytes) && !isBook(bytes))) return null;
  const members: ArchiveMember[] = [];
  let unpacked = 0;
  let files = 0;
  const count = () => {
    if (++files > ARCHIVE_LIMITS.entries) reject("ARCHIVE_TOO_LARGE");
  };
  const spend = (size: number) => {
    unpacked += size;
    if (unpacked > ARCHIVE_LIMITS.unpackedBytes) reject("ARCHIVE_TOO_LARGE");
  };
  const open = async (data: Buffer, ownName: string, depth: number): Promise<void> => {
    if (depth > ARCHIVE_LIMITS.depth) reject("ARCHIVE_TOO_LARGE");
    if (isGzip(data)) {
      const cap = Math.min(ARCHIVE_LIMITS.ratio * data.length, ARCHIVE_LIMITS.unpackedBytes - unpacked);
      const inner = await gunzip(data, cap);
      spend(inner.length);
      // Inside an archive this file is already counted, as the GZ entry that holds it.
      if (depth === 1) count();
      await take(inner, ownName.replace(/\.gz$/i, ""), depth);
      return;
    }
    const bounds: ZipBounds = {
      // All records, folders and system files too; the user's files are counted below.
      entries: FILE_LIMITS.zipEntries,
      unpacked: ARCHIVE_LIMITS.unpackedBytes - unpacked,
      ratio: ARCHIVE_LIMITS.ratio,
      over: "ARCHIVE_TOO_LARGE",
      encrypted: "ENCRYPTED",
    };
    // Paths are refused before anything is unpacked.
    const listed = readZipDirectory(data, bounds);
    if (listed.some((e) => unsafePath(e.name))) reject("UNSUPPORTED_FORMAT");
    if (files + listed.filter((e) => !isJunk(e.name)).length > ARCHIVE_LIMITS.entries)
      reject("ARCHIVE_TOO_LARGE");
    const { entries, parts } = await unpackZip(data, () => true, bounds);
    for (const entry of entries) {
      const part = parts.get(entry.name)!;
      spend(part.length);
      if (isJunk(entry.name)) continue;
      count();
      await take(part, entry.name, depth);
    }
  };
  /** One unpacked file: opened in turn when it is an archive itself, else a file of the upload. */
  const take = async (data: Buffer, ownName: string, depth: number): Promise<void> => {
    if (isInnerArchive(data)) await open(data, ownName, depth + 1);
    // A copy of its own: the bytes may be a view of the whole archive, which the worker's answer would clone.
    else members.push({ name: ownName, bytes: new Uint8Array(data) });
  };
  await open(bytes, name, 1);
  if (members.length === 0) reject("NO_TRANSACTIONS");
  return members;
}
