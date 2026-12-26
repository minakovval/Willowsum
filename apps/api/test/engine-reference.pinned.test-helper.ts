// The contents of each table of rules as pinned with its version (ENG-12 FR 6). Change a table: new `version` in
// domain/engine/reference/tables.ts and here.

/** «value: codes» → «code: value». */
const byValue = (groups: Readonly<Record<string, string>>) =>
  Object.fromEntries(
    Object.entries(groups).flatMap(([value, keys]) => keys.split(/\s+/).map((key) => [key, value])),
  );

/** «first year of the line: the values of the following years» → «year: value». */
const byYear = (lines: Readonly<Record<number, string>>, split: RegExp | string) =>
  Object.fromEntries(
    Object.entries(lines).flatMap(([first, values]) =>
      values.split(split).map((value, i) => [String(Number(first) + i), value]),
    ),
  );

export const PINNED = {
  currencies: {
    version: "2026-09-17",
    rows: byValue({
      "0": "BIF CLP DJF GNF ISK JPY KMF KRW PYG RWF UGX UYI VND VUV XAF XOF XPF",
      "2": "AED AFN ALL AMD ANG AOA ARS AUD AWG AZN BAM BBD BDT BGN BMD BND BOB BOV BRL BSD BTN BWP BYN BZD CAD CDF CHE CHF CHW CNY COP COU CRC CUP CVE CZK DKK DOP DZD EGP ERN ETB EUR FJD FKP GBP GEL GHS GIP GMD GTQ GYD HKD HNL HRK HTG HUF IDR ILS INR IRR JMD KES KGS KHR KPW KYD KZT LAK LBP LKR LRD LSL MAD MDL MGA MKD MMK MNT MOP MRU MUR MVR MWK MXN MXV MYR MZN NAD NGN NIO NOK NPR NZD PAB PEN PGK PHP PKR PLN QAR RON RSD RUB SAR SBD SCR SDG SEK SGD SHP SLE SOS SRD SSP STN SVC SYP SZL THB TJS TMT TOP TRY TTD TWD TZS UAH USD USN UYU UZS VED VES WST XCD XCG YER ZAR ZMW ZWG",
      "3": "BHD IQD JOD KWD LYD OMR TND",
      "4": "CLF UYW",
      "4 metal": "XAU XAG XPT XPD",
    }),
  },
  crypto: { version: "1", rows: { BTC: "8", ETH: "18", USDT: "6", USDC: "6", SOL: "9" } },
  digits: {
    version: "17.0.0",
    rows: byValue({
      "0123456789":
        "U+0660 U+06F0 U+07C0 U+0966 U+09E6 U+0A66 U+0AE6 U+0B66 U+0BE6 U+0C66 U+0CE6 U+0D66 U+0E50 U+0ED0 U+0F20 U+1040 U+17E0 U+1810 U+FF10",
    }),
  },
  hijri: {
    version: "78.3",
    rows: {
      start: "1924-08-02",
      ...byYear(
        {
          1343: "956 aca ba4 bd2 5d9 2dc 96d 54d aa5 b52",
          1353: "ba5 5b4 9b6 557 297 54b 6a3 752 b65 56a",
          1363: "aab 52b c95 d4a da5 5ca ad6 957 4ab 94b",
          1373: "aa5 b52 b6a 575 276 8b7 45b 555 5a9 5b4",
          1383: "9da 4dd 26e 936 aaa d54 db2 5d5 2da 95b",
          1393: "4ab a55 b49 b64 b71 5b4 ab5 a55 d25 e92",
          1403: "ec9 6d4 ae9 96b 4ab a93 d49 da4 db2 ab9",
          1413: "4ba a5b 52b a95 b2a b55 55c 4bd 23d 91d",
          1423: "a95 b4a b5a 56d 2b6 93b 49b 655 6a9 754",
          1433: "b6a 56c aad 555 b29 b92 ba9 5d4 ada 55a",
          1443: "aab 595 749 764 baa 5b5 2b6 a56 e4d b25",
          1453: "b52 b6a 5ad 2ae 92f 497 64b 6a5 6ac ad6",
          1463: "55d 49d a4d d16 d95 5aa 5b5 2da 95b 4ad",
          1473: "595 6ca 6e4 aea 4f5 2b6 956 aaa b54 bd2",
          1483: "5d9 2ea 96d 4ad a95 b4a ba5 5b2 9b5 4d6",
          1493: "a97 547 693 749 b55 56a a6b 52b",
        },
        " ",
      ),
    },
  },
  jalali: {
    version: "78.3",
    rows: {
      start: "1921-03-21",
      ...byYear(
        {
          1300: "10001000010001000100",
          1320: "01000100010001000100",
          1340: "00100010001000100010",
          1360: "00100010001000010001",
          1380: "00010001000100010001",
          1400: "00010000100010001000",
        },
        "",
      ),
    },
  },
  eras: {
    version: "48",
    rows: {
      H: "1989",
      M: "1868",
      R: "2019",
      S: "1926",
      T: "1912",
      明治: "1868",
      大正: "1912",
      昭和: "1926",
      平成: "1989",
      令和: "2019",
      buddhist: "-543",
      minguo: "1911",
    },
  },
};
