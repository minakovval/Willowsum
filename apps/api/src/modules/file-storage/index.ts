// Public interface of the file-storage module (ARC-01 FR 2). Other modules import only this file.
import { randomUUID } from "node:crypto";
import type { ObjectStorage } from "../../platform/adapters/object-storage/index.ts";
import type { ModuleDatabase } from "../../platform/db/module-db.ts";
import { defineModule } from "../../platform/modules/define.ts";
import type { AuditLog } from "../audit/index.ts";
import type { SpaceKeys } from "../household/index.ts";
import {
  databaseFilesStore,
  eraseHouseholdFiles,
  isolatedInspector,
  type IsolationOptions,
} from "./adapters/index.ts";
import {
  linkFile,
  openLink,
  signSubject,
  verifySubject,
  readFile,
  removeFile,
  spaceUsage,
  storeFile,
  receiveFiles,
  type Received,
  findFile,
  uploadBudget,
  uploadMemory,
  type Download,
  type FilesDeps,
  type LinkKey,
  type Stored,
  type StoredFile,
  type StoreRequest,
  type UploadBudget,
  type VirusScanner,
} from "./application/index.ts";

export const fileStorageModule = defineModule({
  name: "file-storage",
  publishes: [],
  consumes: [],
});

export {
  FILE_LIMITS,
  FileRejectedError,
  INSPECTION_LIMITS,
  PARSE_CEILINGS,
  REJECTION_CODES,
  rejection,
  SIGNED_LINK_MAX_TTL_MS,
  ATTACHMENT_FORMATS,
} from "./domain/index.ts";
export type { Rejection, RejectionCode } from "./domain/index.ts";
export { CONTENT_TYPES, FILE_FORMATS, SPACE_LIMITS_LOCK } from "./adapters/index.ts";
export type { FileFormat } from "./adapters/index.ts";
export {
  cleanFileName,
  FILE_KINDS,
  FileNotFoundError,
  FileScanUnavailableError,
  linkKey,
  UploadMemoryBusyError,
  uploadBudget,
  uploadMemory,
} from "./application/index.ts";
export type {
  Download,
  FileKind,
  LinkKey,
  Stored,
  Received,
  ReceivedFile,
  StoredFile,
  StoreRequest,
  ScanVerdict,
  UploadBudget,
  VirusScanner,
} from "./application/index.ts";
export { clamdScanner, eicarTestString, missingVirusScanner, testVirusScanner } from "./adapters/index.ts";

/**
 * Stored files of spaces (ARC-06@PoC FR 4, NFR-01@PoC FR 4, NFR-15@PoC FR 18, FR 31): the type by content (CSV, TSV,
 * XLSX and XLS without macros only), the ZIP limits and the ceilings checked in a separate worker before anything is
 * stored, sizes on the request stream, encryption with the space's key, the 100 GiB limit of a space, and downloads
 * only through signed links of at most 15 minutes.
 */
export interface FileStorage {
  /**
   * Reads, checks and stores one file of the space; `FileRejectedError` leaves nothing stored. An attachment
   * (`kind: "attachment"`, BUD-13@import FR 4) is JPG, PNG, HEIC or PDF of at most 20 MiB, and bytes the space already
   * holds as an attachment are not stored again: that file comes back, marked `duplicate`.
   */
  store(request: StoreRequest): Promise<Stored>;
  /** Like `store`, but a ZIP or GZ archive gives its files, each stored apart (IMP-01@import FR 10, FR 16). */
  receive(request: StoreRequest): Promise<Received>;
  /** A file of the space, or `FileNotFoundError`. */
  find(householdId: string, fileId: string): Promise<StoredFile>;
  /** A signed link to a file of the space (`ttlMs` ≤ 15 minutes, the default). */
  link(householdId: string, fileId: string, ttlMs?: number): Promise<{ token: string; expiresAt: Date }>;
  /**
   * IMP-14@PoC FR 3: a signed link (≤ 15 minutes) to something made of stored files, of a `kind` of its own (never a
   * file's link); `subjectId` is the thing's id.
   */
  signSubject(
    householdId: string,
    kind: string,
    subjectId: string,
    ttlMs?: number,
  ): { token: string; expiresAt: Date };
  /** The subject id a token of `kind` opens for a caller of the space now; null — malformed, other space, expired. */
  verifySubject(householdId: string, kind: string, token: string): string | null;
  /**
   * Opens a signed link for a caller of the space: the original bytes, as a download only. With `fileId`, a link of
   * another file is not found.
   */
  open(householdId: string, token: string, fileId?: string): Promise<Download>;
  /**
   * The original bytes of a file of the space, for a server step of the same space (the parse step, IMP-01 FR 5);
   * never served to a client (that is `link` and `open`). `FileNotFoundError` for another space's or an unknown file.
   */
  read(householdId: string, fileId: string): Promise<Buffer>;
  /** A budget of one upload request under the process's shared upload memory (`uploadMemoryBytes`). */
  budget(declaredRequestBytes?: number, limits?: UploadLimits): UploadBudget;
  /** Removes a file and its object; `actorId` null — a system task (the daily cleanup of import batches). */
  remove(householdId: string, fileId: string, actorId: string | null): Promise<void>;
  /** Bytes of every file of the space. */
  usage(householdId: string): Promise<number>;
}

/** Sizes an upload request is read under (`FILE_LIMITS` by default). */
type UploadLimits = NonNullable<Parameters<typeof uploadBudget>[1]>;

export interface FileStorageDeps {
  /** The module's own database (`ModuleDatabases.for("file-storage")`). */
  readonly db: ModuleDatabase;
  readonly audit: Pick<AuditLog, "record">;
  /** The space's key (household): files are sealed with it. */
  readonly keys: Pick<SpaceKeys, "sealBytes" | "openBytes">;
  /** The object storage port (`platform/adapters/object-storage`). */
  readonly objects: ObjectStorage;
  /** The key of signed links (≥ 32 bytes from the deployment's secrets). */
  readonly linkKey: LinkKey;
  /** The virus checker: `clamdScanner` where clamd runs; without one, `missingVirusScanner` refuses every file. */
  readonly scanner: VirusScanner;
  readonly now?: () => Date;
  readonly isolation?: IsolationOptions;
  /** Tests only: a smaller space limit. */
  readonly spaceBytes?: number;
  /** The memory all uploads of the process hold together (`WS_UPLOAD_MEMORY_MIB`); default 512 MiB. */
  readonly uploadMemoryBytes?: number;
}

/** Default of the shared upload memory: five files of 100 MiB at once. */
export const DEFAULT_UPLOAD_MEMORY_BYTES = 512 * 1024 * 1024;

export function createFileStorage(deps: FileStorageDeps): FileStorage {
  const memory = uploadMemory(deps.uploadMemoryBytes ?? DEFAULT_UPLOAD_MEMORY_BYTES);
  const files: FilesDeps = {
    store: databaseFilesStore(deps.db),
    objects: deps.objects,
    crypto: deps.keys,
    inspector: isolatedInspector(deps.isolation),
    linkKey: deps.linkKey,
    scanner: deps.scanner,
    openArchives: { count: 0 },
    newId: randomUUID,
    now: deps.now ?? (() => new Date()),
    ...(deps.spaceBytes === undefined ? {} : { spaceBytes: deps.spaceBytes }),
    audit: {
      stored: (file, actorId) => record(deps.audit, file, actorId, "create"),
      removed: (file, actorId) => record(deps.audit, file, actorId, "delete"),
    },
  };
  const storage: FileStorage = {
    store: (request) => storeFile(files, request),
    // Through `storage.store`, so the one-file path stays the only way a file is stored.
    receive: (request) => receiveFiles(files, request, (file) => storage.store(file)),
    budget: (declared, limits) => uploadBudget(declared, limits, memory),
    find: (householdId, fileId) => findFile(files, householdId, fileId),
    link: (householdId, fileId, ttlMs) => linkFile(files, householdId, fileId, ttlMs),
    signSubject: (householdId, kind, subjectId, ttlMs) =>
      signSubject(deps.linkKey, kind, { householdId, subjectId }, files.now(), ttlMs),
    verifySubject: (householdId, kind, token) =>
      verifySubject(deps.linkKey, kind, householdId, token, files.now()),
    open: (householdId, token, fileId) => openLink(files, householdId, token, fileId),
    read: (householdId, fileId) => readFile(files, householdId, fileId),
    remove: (householdId, fileId, actorId) => removeFile(files, householdId, fileId, actorId),
    usage: (householdId) => spaceUsage(files, householdId),
  };
  return storage;
}

/** The audit entry of a stored or removed file: kind, format and size only — never its name or content (IMP-01 FR 19). */
async function record(
  audit: Pick<AuditLog, "record">,
  file: StoredFile,
  actorId: string | null,
  action: "create" | "delete",
): Promise<void> {
  const value = (v: string | number) =>
    action === "create" ? { before: null, after: String(v) } : { before: String(v), after: null };
  await audit.record(file.householdId, {
    actor: actorId === null ? { kind: "system" } : { kind: "user", id: actorId },
    channel: actorId === null ? "system" : "web",
    entity: { type: "file-storage.file", id: file.id },
    action,
    changes: [
      { field: "kind", ...value(file.kind), sensitive: false },
      { field: "format", ...value(file.format), sensitive: false },
      { field: "sizeBytes", ...value(file.sizeBytes), sensitive: false },
    ],
  });
}

/** Erasure of a space's stored files (NFR-12@PoC FR 3): the owner's erasure script only (module data-erasure). */
export interface FileStorageErasure {
  /** Every object under `spaces/<space>/files/` (orphans too, by listing the prefix), then every row of the space. */
  eraseHousehold(householdId: string): Promise<{ readonly files: number; readonly objects: number }>;
}

export function createFileStorageErasure(db: ModuleDatabase, objects: ObjectStorage): FileStorageErasure {
  return { eraseHousehold: (householdId) => eraseHouseholdFiles(db, objects, householdId) };
}

// NFR-01@PoC FR 3: the sealed values of a space, for the data-key rotation (scripts/kms-rotate-data-keys.ts).
export { fileStorageResealPart } from "./adapters/db/reseal.ts";
