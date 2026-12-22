/**
 * The type of an attachment by its content, never its name (BUD-13@import FR 4): JPG, PNG, HEIC or PDF; anything else
 * is refused. The bytes are not opened further: the file is checked by the virus scanner and served only as a download.
 */
export const ATTACHMENT_FORMATS = ["jpg", "png", "heic", "pdf"] as const;
export type AttachmentFormat = (typeof ATTACHMENT_FORMATS)[number];

export const ATTACHMENT_CONTENT_TYPES: { readonly [F in AttachmentFormat]: string } = {
  jpg: "image/jpeg",
  png: "image/png",
  heic: "image/heic",
  pdf: "application/pdf",
};

/** The `ftyp` brands of HEIF pictures coded with HEVC (and the generic still-image brand iOS writes). */
const HEIC_BRANDS: ReadonlySet<string> = new Set(["heic", "heix", "heim", "heis", "hevc", "hevx", "mif1"]);
const JPEG = Uint8Array.of(0xff, 0xd8, 0xff);
const PNG = Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a);
const PDF = Uint8Array.of(0x25, 0x50, 0x44, 0x46, 0x2d); // %PDF-

const startsWith = (bytes: Uint8Array, magic: Uint8Array) =>
  bytes.length >= magic.length && magic.every((b, i) => bytes[i] === b);

const ascii = (bytes: Uint8Array, from: number, to: number) =>
  String.fromCharCode(...bytes.subarray(from, to));

export function attachmentFormat(bytes: Uint8Array): AttachmentFormat | null {
  if (startsWith(bytes, JPEG)) return "jpg";
  if (startsWith(bytes, PNG)) return "png";
  if (startsWith(bytes, PDF)) return "pdf";
  if (bytes.length >= 12 && ascii(bytes, 4, 8) === "ftyp" && HEIC_BRANDS.has(ascii(bytes, 8, 12)))
    return "heic";
  return null;
}
