import { deflateRawSync } from "node:zlib";

import { describe, expect, it } from "vitest";

import { zlibUnzip } from "./unzip.ts";

describe("unpacking a part of a book", () => {
  const plain = Buffer.from("123456789");
  const packed = deflateRawSync(plain);

  it("unpacks up to the cap and stops over it", () => {
    expect(zlibUnzip.inflate(packed, plain.length)).toEqual(plain);
    expect(zlibUnzip.inflate(packed, plain.length - 1)).toBe("too-large");
    expect(zlibUnzip.inflate(packed, 0)).toBe("too-large");
  });

  it("says a damaged part is damaged, without throwing", () => {
    expect(zlibUnzip.inflate(Buffer.from([0xff, 0xff, 0xff]), 100)).toBe("damaged");
    expect(zlibUnzip.inflate(packed.subarray(0, 4), 100)).toBe("damaged");
  });

  it("computes the CRC-32 of the ZIP format", () => {
    expect(zlibUnzip.crc32(plain)).toBe(0xcbf43926);
  });
});
