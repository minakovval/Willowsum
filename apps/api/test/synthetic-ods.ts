// Synthetic OpenDocument spreadsheets for the tests (CICD-04: synthetic data only).
import { STATEMENT_ROWS, zip, type ZipPart } from "../src/modules/file-storage/synthetic-files.ts";

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");

export interface OdsOptions {
  /** Raw XML of the `table:table` elements; default: one sheet with `STATEMENT_ROWS`. */
  readonly tables?: string;
  readonly manifest?: string;
  readonly extraParts?: readonly ZipPart[];
}

export const ODS_MIME = "application/vnd.oasis.opendocument.spreadsheet";

export const odsRow = (cells: readonly string[]): string =>
  `<table:table-row>${cells.map((c) => `<table:table-cell office:value-type="string"><text:p>${esc(c)}</text:p></table:table-cell>`).join("")}</table:table-row>`;

export function ods(options: OdsOptions = {}): Buffer {
  const tables =
    options.tables ??
    `<table:table table:name="Виписка">${STATEMENT_ROWS.map(odsRow).join("")}</table:table>`;
  return zip([
    { name: "mimetype", data: ODS_MIME, method: 0 },
    {
      name: "META-INF/manifest.xml",
      data: options.manifest ?? `<?xml version="1.0"?><manifest:manifest/>`,
    },
    {
      name: "content.xml",
      data: `<?xml version="1.0" encoding="UTF-8"?><office:document-content><office:body><office:spreadsheet>${tables}</office:spreadsheet></office:body></office:document-content>`,
    },
    ...(options.extraParts ?? []),
  ]);
}
