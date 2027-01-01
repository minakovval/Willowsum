import { describe, expect, it } from "vitest";
import type { StatementChecks } from "../../file-parsers/index.ts";
import { batchStateAfterParse, PARSE_FILES_PER_HOUR, takesParse } from "../domain/index.ts";
import { maskNumbers } from "../adapters/http/routes.ts";
import { maskedChecks } from "./decisions.ts";
import { parseRefusal } from "./parse.ts";

/** The parse step's pure rules: the batch's state after the parse, the masked evidence, the refusal texts. */
const parsed = (needsReview = false) => ({ state: "parsed" as const, needsReview });
const failed = { state: "failed" as const, needsReview: false };

describe("IMP-01@poc FR 10: the batch's state once every file is parsed", () => {
  it("IMP-01@poc FR 10: every file parsed with nothing to review — «розібрано»; anything to review — «потребує перегляду»", () => {
    expect(batchStateAfterParse([parsed(), parsed()])).toBe("parsed");
    expect(batchStateAfterParse([parsed(), parsed(true)])).toBe("needs-review");
  });

  it("IMP-01@poc FR 6: every accepted file refused — «не вдалося розібрати»; some refused — «потребує перегляду»", () => {
    expect(batchStateAfterParse([failed, failed])).toBe("failed");
    expect(batchStateAfterParse([parsed(), failed])).toBe("needs-review");
  });

  it("IMP-19@poc FR 5: while a file is pending the batch stays «в обробці»", () => {
    expect(batchStateAfterParse([parsed(), { state: "pending", needsReview: false }])).toBeNull();
    expect(batchStateAfterParse([])).toBeNull();
  });

  it("IMP-01@poc FR 21: a parse starts from a new batch or again from a parsed or failed one, never from another state", () => {
    expect(["uploaded", "parsed", "needs-review", "failed"].every((s) => takesParse(s as never))).toBe(true);
    for (const s of ["processing", "applied", "rolled-back", "cancelled"])
      expect(takesParse(s as never)).toBe(false);
    expect(PARSE_FILES_PER_HOUR).toBe(200);
  });
});

describe("IMP-01@poc FR 15: the reason a file could not be parsed", () => {
  it("IMP-01@poc FR 15: file-storage's text for its codes, the parse step's own for the rest; an unknown code is «Файл пошкоджено»", () => {
    const storage = (code: string) =>
      code === "CORRUPTED" || code === "TOO_MANY_ROWS"
        ? { code, status: 422 as const, message: { uk: code, en: code } }
        : null;
    expect(parseRefusal("TOO_MANY_ROWS", storage).code).toBe("TOO_MANY_ROWS");
    expect(parseRefusal("FORMAT_NOT_PARSED", storage).message.uk).toContain("CSV");
    expect(parseRefusal("SOMETHING", storage).code).toBe("CORRUPTED");
  });
});

describe("IMP-05@poc FR 4: the account evidence is masked at the boundary (#637 item 3)", () => {
  const checks = (reasons: StatementChecks["account"]["reasons"]) =>
    ({ account: { status: "mismatch", reasons }, flags: [] }) as unknown as StatementChecks;

  it("IMP-05@poc FR 4: an IBAN or a card the parse left whole is cut to «…» and its last 4 characters", () => {
    const iban = ["UA", "21", "3223130000026007233566001"].join("");
    const out = maskedChecks(
      checks([
        { kind: "iban", file: iban, account: "…1190" },
        { kind: "card", file: "4111 1111 1111 1234", account: "…12345" },
        { kind: "currency", file: "USD", account: "not a code" },
      ]),
    );
    expect(out.account.reasons).toEqual([
      { kind: "iban", file: "…6001", account: "…1190" },
      { kind: "card", file: "…1234", account: "…2345" },
      { kind: "currency", file: "USD", account: "…code" },
    ]);
  });
});

describe("IMP-05@poc EC3: the file's currencies are shown as codes", () => {
  const checks = (reasons: StatementChecks["account"]["reasons"]) =>
    ({ account: { status: "mismatch", reasons }, flags: [] }) as unknown as StatementChecks;

  it("IMP-05@poc EC3: a file in two currencies other than the account's keeps both codes, not «… USD»", () => {
    const out = maskedChecks(
      checks([
        { kind: "currency", file: "EUR, USD", account: "UAH" },
        { kind: "currency", file: "EUR, USD; 4111 1111", account: "UAH" },
        { kind: "currency", file: Array.from({ length: 9 }, () => "USD").join(", "), account: "UAH" },
      ]),
    );
    expect(out.account.reasons).toEqual([
      { kind: "currency", file: "EUR, USD", account: "UAH" },
      { kind: "currency", file: "…1111", account: "UAH" },
      { kind: "currency", file: "… USD", account: "UAH" },
    ]);
  });
});

describe("IMP-05@poc FR 4: the boundary passes only currency codes for a currency reason (#637 item 3)", () => {
  const checks = (file: string) =>
    ({
      account: { status: "mismatch", reasons: [{ kind: "currency", file, account: "UAH" }] },
      flags: [],
    }) as unknown as StatementChecks;
  const digits = (n: number) => Array.from({ length: n }, (_, i) => String((i * 7 + 4) % 10)).join("");

  it("IMP-05@poc FR 4: a card number with spaces in a currency reason is masked", () => {
    const card = [digits(4), digits(4), digits(4), digits(4)].join(" ");
    expect(maskedChecks(checks(card)).account.reasons[0]!.file).toMatch(/^….{0,4}$/u);
  });

  it("IMP-05@poc FR 4: a card number split as a «list of codes» is masked", () => {
    const split = `${digits(8)}, ${digits(8)}`;
    expect(maskedChecks(checks(split)).account.reasons[0]!.file).toMatch(/^….{0,4}$/u);
  });
});

describe("IMP-05@poc «Бізнес-правила»: numbers in a bank's text are masked in the rows' answer", () => {
  it("IMP-05@poc «Бізнес-правила»: an IBAN or a card number in a description shows only its last 4 characters", () => {
    const iban = ["UA", "21", "3223130000026007233566001"].join("");
    expect(maskNumbers(`Переказ на ${iban} від Олени`)).toBe("Переказ на …6001 від Олени");
    expect(maskNumbers("Картка 4111 1111 1111 1234, кава")).toBe("Картка …1234, кава");
    expect(maskNumbers("Кава 120,50 о 10:15, чек 12345")).toBe("Кава 120,50 о 10:15, чек 12345");
    expect(maskNumbers(null)).toBeNull();
  });
});

describe("IMP-01@engine FR 2: a refusal names its cause and what to do", () => {
  it.each(["FORMAT_NOT_PARSED", "WEB_PAGE", "INVESTMENT_STATEMENT", "LOAN_SCHEDULE", "ENCODING_UNSUPPORTED"])(
    "IMP-01@engine FR 2: %s has its own text in uk and en",
    (code) => {
      const found = parseRefusal(code, () => null);
      expect(found.code).toBe(code);
      expect(found.message.uk).not.toBe(found.message.en);
    },
  );
});
