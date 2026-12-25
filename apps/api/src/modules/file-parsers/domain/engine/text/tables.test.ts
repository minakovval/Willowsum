import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { codeTable, decodeSingleByte, SINGLE_BYTE_ENCODINGS, type SingleByteEncoding } from "./tables.ts";

// SHA-256 of the 256 code points of each Python codec, «-1» for a byte with no text (undefined or a C1 control):
//   t = [bytes([b]).decode(codec, "ignore") for b in range(256)]
//   sha256(",".join(str(-1 if not s or 128 <= ord(s) < 160 else ord(s)) for s in t))
// Codecs: cp1250 … cp1257, iso8859_*, koi8_u, koi8_r, cp437, cp850, cp852, cp866, cp1125, mac_roman, mac_latin2
// (Mac Central European), mac_cyrillic. Apple's private-use logo in mac_roman (U+F8FF) is hashed as printed.
const PYTHON: Readonly<Record<SingleByteEncoding, string>> = {
  "windows-1250": "5c1ec18debd2486c7f841b06b12643322670f200fbdf8523c264fe6664d66e82",
  "windows-1251": "0169fe7f95ac0e06dd797080b3e6faba58b4314b36affa469b8c7a6b2bb365da",
  "windows-1252": "10df4e2aa81deb82a763e4d94fcde7700645edefccb63b4abd94405515aeee50",
  "windows-1253": "9f6984848d41177706ef40ff1d8037bc0fc1bddd3300f79fbfde8ea447538286",
  "windows-1254": "c8264f1a7e5a1001e3caea2937040adafa9618ef2ea5173720581a0d6365bda6",
  "windows-1257": "b77821c522b1d4d9bf4b2b7fc5d9ca16fb5a318fee3344a08cd84bbe252d41fe",
  "iso-8859-1": "78a392347f3aeaf51ebff7a5d58e0b2cd16ba29d3f1b3aa04ef39be23b256db3",
  "iso-8859-2": "3dbd42228c02aa98ee493951c6dcf5681eb9e5dbfee8de472e5c65dc94fc407a",
  "iso-8859-5": "a37de0ab36e1ca0197719c463ece882b9dca57c7e52e8b47d62d14ff1dbf9334",
  "iso-8859-7": "ed8a0c19ee5657f2a246113cbb50045ff32cdbbb1b33f305a4e2c6fa171f4c4f",
  "iso-8859-9": "9acb0c3aaf1fb47b9a7b4dbf069e5abff0fc8db508c2474fc7b5104877f3e565",
  "iso-8859-15": "63adb17dca571e2903ab7a6407258ff7252345cfd11e9a40df1a8915da0ec326",
  "koi8-u": "f4abc82eee608e0fb80ee142d16dba5a8b50a4cb54986db3f805a483359d52c4",
  "koi8-r": "e559b12e810d1c4563d61d8bb2713e6176535c2915b04a41659f2e3a405023f8",
  cp437: "13e17123c700377ad61e717828bb8bb3062a25fb3d83abf4e4f0ed19e96efd94",
  cp850: "4735129b956593a0337f9114733774984de25788364e925c88d64493a176e232",
  cp852: "d49ffe26c4aac2e93307718e8d419f3f0280d6d19581aec00f9e307439ffd5bb",
  cp866: "1d86bfde6fe2afd2bbc911d9849a54184b49ed3a7ad378c443b89b88946ccee0",
  cp1125: "65a926e5c560dcae14c5e2b77cf4e565e989e5a402f718ba7f1d4fdf6bdbe645",
  "mac-roman": "3567b1635bae324a485f2fb9ae06c2206df5f485ad4a57e92b6301f26b89188f",
  "mac-centraleurope": "7242c55fa564e1f2eeb8959d44b09e06265caa865cb6fa935cf938bbdf683309",
  "mac-cyrillic": "bb9d114ce992a40a2f261106ae6859ab9f87a05fa38c18cc933cae59429e0c25",
};

describe("ENG-01@engine FR 2: single-byte tables", () => {
  it.each(SINGLE_BYTE_ENCODINGS)("%s equals the Python codec at all 256 positions", (encoding) => {
    const table = Array.from(codeTable(encoding), (code, b) =>
      encoding === "mac-roman" && b === 0xf0 ? 0xf8ff : code,
    );
    expect(createHash("sha256").update(table.join(",")).digest("hex")).toBe(PYTHON[encoding]);
  });

  it("a byte with no text is U+FFFD, not a C1 control", () => {
    expect(decodeSingleByte(Uint8Array.of(0x41, 0x81), "windows-1252")).toBe("A\ufffd");
    expect(decodeSingleByte(Uint8Array.of(0x80), "iso-8859-1")).toBe("\ufffd");
  });
});
