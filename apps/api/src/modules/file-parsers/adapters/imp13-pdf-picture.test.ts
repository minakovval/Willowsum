// The picture of a scanned PDF page, on synthetic PDFs built in code.
import { describe, expect, it } from "vitest";
import { flate, pdfFile, type PdfObject } from "../../../../test/fixtures/file-parsers/pdf.ts";
import { isolatedPdfReader } from "./isolation/pdf-run.ts";

const WIDTH = 60;
const HEIGHT = 40;
// White with a black square in its top left corner.
const grey = Buffer.alloc(WIDTH * HEIGHT, 255);
for (let y = 0; y < 10; y++) grey.fill(0, y * WIDTH, y * WIDTH + 10);

interface Scan {
  readonly page?: string;
  /** Draws the image; by default over the whole 600 × 400 page. */
  readonly drawing?: string;
  readonly declared?: { readonly width: number; readonly height: number };
}

function scan({ page = "", drawing = "q 600 0 0 400 0 0 cm /Im0 Do Q", declared }: Scan = {}): Buffer {
  const size = declared ?? { width: WIDTH, height: HEIGHT };
  const objects: PdfObject[] = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 400] /Contents 4 0 R /Resources << /XObject << /Im0 5 0 R >> >> ${page} >>`,
    flate(drawing),
    flate(
      grey,
      `/Type /XObject /Subtype /Image /Width ${size.width} /Height ${size.height} /ColorSpace /DeviceGray /BitsPerComponent 8`,
    ),
  ];
  return pdfFile(objects);
}

/** The corner of the picture that is black. */
function black({ width, height, data }: { width: number; height: number; data: Uint8Array }): string {
  const at = (x: number, y: number) => data[y * width + x]! < 128;
  return [
    at(1, 1) && "top left",
    at(width - 2, 1) && "top right",
    at(1, height - 2) && "bottom left",
    at(width - 2, height - 2) && "bottom right",
  ]
    .filter(Boolean)
    .join();
}

describe("IMP-13@import FR 1: the picture of a scanned PDF page", () => {
  const reader = isolatedPdfReader();

  it("IMP-13@import FR 1: a `scan` page gives its picture in grey, standing as the page shows it", async () => {
    const bytes = scan();
    expect((await reader.readPdf(bytes)).pages.map((page) => page.verdict)).toEqual(["scan"]);
    const picture = await reader.readPicture(bytes, 1);
    expect([picture.width, picture.height, black(picture)]).toEqual([60, 40, "top left"]);
    const rotated = await reader.readPicture(scan({ page: "/Rotate 90" }), 1);
    expect([rotated.width, rotated.height, black(rotated)]).toEqual([40, 60, "top right"]);
    const mirrored = await reader.readPicture(scan({ drawing: "q -600 0 0 400 600 0 cm /Im0 Do Q" }), 1);
    expect(black(mirrored)).toBe("top right");
  });

  it("IMP-13@import FR 1: a page that is not one picture is refused, never half read", async () => {
    for (const bytes of [
      scan({ drawing: "q 100 0 0 100 0 0 cm /Im0 Do Q" }),
      scan({ drawing: "0 0 600 400 re f" }),
      scan({ declared: { width: 20_000, height: 20_000 } }),
    ])
      await expect(reader.readPicture(bytes, 1)).rejects.toMatchObject({ code: "NO_PAGE_PICTURE" });
  });

  it("IMP-13@import FR 1: a page that is not there, or a cut file, is damage", async () => {
    await expect(reader.readPicture(scan(), 2)).rejects.toMatchObject({ code: "CORRUPTED" });
    await expect(reader.readPicture(scan().subarray(0, 200), 1)).rejects.toMatchObject({ code: "CORRUPTED" });
  });
});
