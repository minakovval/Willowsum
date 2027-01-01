import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { BRAND_NAME, CATALOGUES } from "./index.ts";

/**
 * DS-03@poc a): checks over the text catalogue (uk, en) and the web and UI sources.
 * The view: docs/requirements/ds/DS-03.poc.md. Items: FR 2 (sentence case), FR 6 and FR 7 (error texts),
 * FR 15 (no text outside translations), AC 1 («!» and emoji), AC 2 (buttons: sentence case, verb first).
 *
 * What a catalogue check cannot see (FR 6): the word «Помилка» of a field, form or action error is joined to the
 * message at render time (`field.error.word` + message, see `Field.tsx`), so the bodies of such keys do not start
 * with it; only the keys that are shown whole (the titles of error states) can be checked as strings. The shown
 * text with its marker is the job of the component tests.
 */
type Catalogue = Readonly<Record<string, string>>;
const LOCALES = ["uk", "en"] as const;
const cat = (locale: (typeof LOCALES)[number]): Catalogue => CATALOGUES[locale] as Catalogue;

/** Letters of one word, so that the tests read the same in both alphabets. */
const WORD = /[\p{L}\p{N}’'-]+/gu;

/** Drops what is not the product's own wording: {placeholders}, «quoted» and “quoted” names, markers before the text. */
const ownWords = (value: string): string =>
  value
    .replace(/\{[^}]*\}/g, " ")
    .replace(/«[^»]*»|“[^”]*”|"[^"]*"/g, " ")
    .replace(/^[^\p{L}]+/u, "");

/**
 * FR 2: words that may carry a capital after the first letter. One reason per entry; a word not here fails.
 */
const CAPITAL_ALLOWED: Readonly<Record<string, string>> = {
  [BRAND_NAME]: "the product name",
  НБУ: "abbreviation: the National Bank of Ukraine (the rate source)",
  NBU: "abbreviation: the National Bank of Ukraine (the rate source)",
  CSV: "abbreviation of a file format",
  PDF: "abbreviation of a file format",
  OFX: "abbreviation of a file format",
  QIF: "abbreviation of a file format",
  XLSX: "abbreviation of a file format",
  UAH: "ISO code of a currency",
  EUR: "ISO code of a currency",
  USD: "ISO code of a currency",
  PLN: "ISO code of a currency",
  GBP: "ISO code of a currency",
  ID: "abbreviation of identifier",
  March: "English month name: a proper noun (gallery sample heading)",
  Net: "«Net worth»: a product term kept in English in both languages",
  Enter: "a key name in a hint: «Зберегти (Enter)» (BUD-02 FR 7)",
  Esc: "a key name in a hint: «Скасувати (Esc)» (BUD-02 FR 7)",
};
/** Requirement ids in gallery headings (CMP-72) are abbreviations with a number. */
const ID_TOKEN = /^[A-Z]{2,5}-\d+$/;

/** Text of one sentence-case violation: a capital after the first letter of a sentence outside the list. */
const capitalViolations = (value: string): string[] => {
  const found: string[] = [];
  for (const sentence of ownWords(value).split(/(?<=[.!?:·→])\s+/u)) {
    const words = sentence.replace(/^[^\p{L}]+/u, "").match(WORD) ?? [];
    for (const word of words.slice(1)) {
      if (!/\p{Lu}/u.test(word)) continue;
      if (ID_TOKEN.test(word) || word in CAPITAL_ALLOWED) continue;
      found.push(word);
    }
  }
  return found;
};

/** Heading keys: every `*.title` of the catalogue. */
const isHeadingKey = (key: string): boolean => /\.title$/.test(key);

/**
 * Button keys: the last segment names a verb action. Keys under these paths hold other texts (messages, reasons,
 * column names, history labels), not the button, so they are left out.
 */
const BUTTON_LAST =
  /\.(save|cancel|submit|retry|close|delete|edit|apply|skip|undo|rename|reset|continue|upload|add|create|next|back)$/;
const NOT_A_BUTTON =
  /(^|\.)(error|reason|why|history|tree|text|col|column|legend|proposal|group|opening|period|action|start|picker|grid)(\.|$)/;
const isButtonKey = (key: string): boolean => BUTTON_LAST.test(key) && !NOT_A_BUTTON.test(key);

/**
 * AC 2: values of button keys that do not start with a verb. One reason per entry; the key must still exist.
 */
const NOT_A_VERB_ALLOWED: Readonly<Record<string, string>> = {
  "dialog.form.back":
    "wizard step label «Назад»: fixed navigation word of the stepper pattern, shared by every wizard",
  "dialog.form.next":
    "wizard step label «Далі»: fixed navigation word of the stepper pattern, shared by every wizard",
  "newTx.back": "wizard step label «Назад»: fixed navigation word of the stepper pattern",
  "newTx.next": "wizard step label «Далі»: fixed navigation word of the stepper pattern",
  "planning.budget.wizard.back": "wizard step label «Назад»: fixed navigation word of the stepper pattern",
  "planning.budget.wizard.next": "wizard step label «Далі»: fixed navigation word of the stepper pattern",
  "planning.goals.shortfall.next": "wizard step label «Далі»: fixed navigation word of the stepper pattern",
  "import.footer.next": "wizard step label «Далі»: fixed navigation word of the stepper pattern",
  "importDone.next":
    "wizard step label «Далі: …»: fixed navigation word of the stepper pattern, followed by the next item and its count (IMP-08 FR 14)",
  "importReview.back": "wizard step label «Назад»: fixed navigation word of the stepper pattern",
  "wizard.back": "wizard bottom bar «Назад»: fixed navigation word of the wizard pattern (SCR-02)",
  "gallery.wizard.next":
    "gallery sample of the bottom bar's primary action: it names the next step («До перевірки»), SCR-02 п. «Майстер з релізу main-flows»",
  "pagination.next":
    "pagination control «Наступна сторінка»: names the target page, the pattern of every pager",
  "importOriginal.next":
    "pagination control «Наступна сторінка»: names the target page, the pattern of every pager",
  "importRules.back": "link back to the review: «Назад до …» names the target, the pattern of a back link",
  "review.empty.back": "link «До транзакцій» names the target of the empty state's single action",
  "accountMerge.done.close": "«Готово» closes a finished flow: the confirmation word the success states use",
  "recurring.cancel.cancel":
    "negated verb «Не позначати»: the owner's wording (2027-01-01), pairs with «Позначити скасованим» (BUD-07)",
};

/** First words of Ukrainian button texts: an infinitive or an imperative (-ти, -ть, -ся, -йте, -іть, -ьте). */
const UK_VERB = /^[\p{L}’'-]*(ти|тись|тися|ть|йте|іть|ьте|ся)$/u;
/** First words of English button texts: imperative verbs the catalogue uses. A new verb is added here on purpose. */
const EN_VERBS = new Set(
  (
    "Accept Add Apply Cancel Change Check Choose Clear Close Collapse Confirm Continue Contribute Create Delete Dismiss Edit " +
    "Expand Export Fill Find Fix Hide Import Join Keep Merge Mark Move Open Re-read Read Remove Rename Reset Retry Review Save " +
    "Search Select Send Show Sign Skip Split Start Submit Try Undo Update Upload Write"
  ).split(" "),
);

describe("DS-03@poc: sentence case (FR 2)", () => {
  for (const locale of LOCALES) {
    it(`DS-03@poc FR 2: ${locale} button and heading texts have a capital only on the first letter and in listed names`, () => {
      const c = cat(locale);
      const keys = Object.keys(c).filter((k) => isButtonKey(k) || isHeadingKey(k));
      expect(keys.length).toBeGreaterThan(300);
      const bad = keys.filter((k) => capitalViolations(c[k] ?? "").length > 0).map((k) => `${k}: ${c[k]}`);
      expect(bad).toEqual([]);
    });
  }

  it("DS-03@poc FR 2: the detector catches Title Case and accepts a listed name (the check is not hollow)", () => {
    expect(capitalViolations("Додати Рахунок")).toEqual(["Рахунок"]);
    expect(capitalViolations("Add Account")).toEqual(["Account"]);
    expect(capitalViolations("Додати рахунок")).toEqual([]);
    expect(capitalViolations("Курс НБУ недоступний")).toEqual([]);
    expect(capitalViolations("Відкрити «Борги»")).toEqual([]);
  });

  it("DS-03@poc FR 2: every allow-list entry has a reason", () => {
    for (const [word, reason] of Object.entries(CAPITAL_ALLOWED))
      expect([word, reason.length > 10]).toEqual([word, true]);
  });
});

describe("DS-03@poc: error texts (FR 6, FR 7)", () => {
  /**
   * Error titles that are not an error state of a list or widget and so need no error word at their start. One reason
   * per entry; the key must still exist.
   */
  const NOT_AN_ERROR_STATE: Readonly<Record<string, string>> = {
    "bulk.error.title":
      "the text of an error toast and of a bulk-action line («Дію не виконано · Код: …»): the toast marks the error by its tone and its own tests pin the text; not a field, form, list or widget error",
  };
  /**
   * UX-09: these keys are the «what failed» line of the shared ErrorState, which writes «✕ Помилка» (state.error.title)
   * above them and «Спробувати ще раз» (state.error.retry) below, so the word is not repeated in the text.
   */
  const UNDER_THE_SHARED_TITLE: readonly string[] = [
    "planning.plan.error.title",
    "planning.spend.error.title",
    "planning.budget.recurring.error.title",
    "planning.goals.spend.error.load",
    "settings.error.load",
    "recurring.error.title",
    "recurring.edit.error.title",
    "pairs.error.title",
    "history.error.load",
    "accountSettings.error.load",
  ];
  /** Titles shown whole: the heading of an error state of a list, a widget or a page. */
  const errorTitleKeys = (c: Catalogue): string[] =>
    Object.keys(c).filter(
      (k) =>
        /\.error\.(title|load)$/.test(k) && !(k in NOT_AN_ERROR_STATE) && !UNDER_THE_SHARED_TITLE.includes(k),
    );
  const startsWithWord = (locale: (typeof LOCALES)[number], value: string): boolean =>
    new RegExp(`^[^\\p{L}]*${locale === "uk" ? "Помилка" : "Error"}(?!\\p{L})`, "u").test(value);

  for (const locale of LOCALES) {
    it(`DS-03@poc FR 6: ${locale} error texts shown whole start with the error word after the marker`, () => {
      const c = cat(locale);
      const keys = [...errorTitleKeys(c), "field.error.word", "progress.error"];
      expect(errorTitleKeys(c)).toContain("state.error.title");
      const bad = keys.filter((k) => !startsWithWord(locale, c[k] ?? "")).map((k) => `${k}: ${c[k]}`);
      expect(bad).toEqual([]);
    });
  }

  for (const locale of LOCALES) {
    it(`DS-03@poc FR 7: ${locale} a text under the shared title says what failed, without the word again`, () => {
      const c = cat(locale);
      const says = locale === "uk" ? /^Не вдалося / : /^Couldn[’']t /;
      for (const key of UNDER_THE_SHARED_TITLE) {
        expect(c[key], key).toMatch(says);
        expect(startsWithWord(locale, c[key] ?? ""), key).toBe(false);
      }
    });
  }

  for (const locale of LOCALES) {
    it(`DS-03@poc FR 7: ${locale} every error state with a title has the error word, what failed and the retry button`, () => {
      const c = cat(locale);
      const RETRY = locale === "uk" ? "Спробувати ще раз" : "Try again";
      const says =
        locale === "uk" ? /Не вдалося|не вдалося|не виконано/ : /[Cc]ould not|Couldn[’']t|not done/;
      const states = errorTitleKeys(c).filter((k) => !k.startsWith("state.error."));
      expect(states).toContain("tx.error.title");
      const bad: string[] = [];
      for (const head of states) {
        const prefix = head.replace(/(title|load)$/, "");
        if (!startsWithWord(locale, c[head] ?? "")) bad.push(`${head}: no error word`);
        const failureText = Object.keys(c)
          .filter((k) => k.startsWith(prefix) && /\.(title|load|body|text)$/.test(k))
          .map((k) => c[k])
          .join(" ");
        if (!says.test(failureText)) bad.push(`${head}: no «what failed» text`);
        // The retry button of the state; `bulk` and `pairs` keep their retry where the list is (see the body).
        if (`${prefix}retry` in c && c[`${prefix}retry`] !== RETRY)
          bad.push(`${prefix}retry: ${c[`${prefix}retry`]}`);
      }
      expect(bad).toEqual([]);
    });

    it(`DS-03@poc FR 7: ${locale} the retry button of an error state is the same everywhere`, () => {
      const c = cat(locale);
      const RETRY = locale === "uk" ? "Спробувати ще раз" : "Try again";
      const retryKeys = Object.keys(c).filter((k) => /\.error\.retry$/.test(k));
      expect(retryKeys).toContain("state.error.retry");
      expect(retryKeys.filter((k) => c[k] !== RETRY)).toEqual([]);
    });
  }

  it("DS-03@poc FR 6: every excluded error title exists in both catalogues and has a reason", () => {
    for (const [key, reason] of Object.entries(NOT_AN_ERROR_STATE)) {
      expect([key, key in cat("uk"), key in cat("en"), reason.length > 10]).toEqual([key, true, true, true]);
    }
  });

  it("DS-03@poc FR 7: the error-word detector rejects a title without the word (the check is not hollow)", () => {
    expect(startsWithWord("uk", "✕ Помилка")).toBe(true);
    expect(startsWithWord("uk", "Помилка. Не вдалося завантажити план")).toBe(true);
    expect(startsWithWord("uk", "Не вдалося завантажити план")).toBe(false);
    expect(startsWithWord("en", "✕ Error")).toBe(true);
    expect(startsWithWord("en", "Could not load the plan")).toBe(false);
  });
});

describe("DS-03@poc: AC 1 and AC 2", () => {
  /** Strings that may hold «!». One reason per entry; the key must still hold exactly this glyph. */
  const EXCLAMATION_ALLOWED: Readonly<Record<string, string>> = {
    "stepper.marker.error":
      "a status glyph, not a sentence: CMP-14@poc AC5 requires «!» in the marker of a step with an error (on-warning tint); the stepper name says «є помилка» in words",
  };
  const EMOJI = /\p{Extended_Pictographic}|\p{Emoji_Presentation}|️/u;

  for (const locale of LOCALES) {
    it(`DS-03@poc AC1: the ${locale} catalogue has no «!» and no emoji in any string`, () => {
      const c = cat(locale);
      const entries = Object.entries(c);
      expect(entries.length).toBeGreaterThan(3000);
      const bad = entries
        .filter(([k, v]) => (v.includes("!") && !(k in EXCLAMATION_ALLOWED && v === "!")) || EMOJI.test(v))
        .map(([k, v]) => `${k}: ${v}`);
      expect(bad).toEqual([]);
    });
  }

  it("DS-03@poc AC1: every allowed «!» key exists with a reason", () => {
    for (const [key, reason] of Object.entries(EXCLAMATION_ALLOWED)) {
      expect([key, cat("uk")[key], cat("en")[key], reason.length > 10]).toEqual([key, "!", "!", true]);
    }
  });

  it("DS-03@poc AC1: the detector finds «!» and an emoji (the check is not hollow)", () => {
    expect(EMOJI.test("Готово 🎉")).toBe(true);
    expect(EMOJI.test("Готово ✓")).toBe(false);
    expect("Збережено!".includes("!")).toBe(true);
  });

  for (const locale of LOCALES) {
    it(`DS-03@poc AC2: ${locale} button texts are in sentence case and start with a verb`, () => {
      const c = cat(locale);
      const keys = Object.keys(c).filter(isButtonKey);
      expect(keys.length).toBeGreaterThan(150);
      const bad: string[] = [];
      for (const k of keys) {
        const value = c[k] ?? "";
        const first = value.split(/\s+/)[0] ?? "";
        const verb = locale === "uk" ? UK_VERB.test(first) : EN_VERBS.has(first);
        const capital = /^\p{Lu}/u.test(value);
        if (k in NOT_A_VERB_ALLOWED) continue;
        if (!verb || !capital || capitalViolations(value).length > 0) bad.push(`${k}: ${value}`);
      }
      expect(bad).toEqual([]);
    });
  }

  it("DS-03@poc AC2: every allowed non-verb button exists in the catalogue and has a reason", () => {
    for (const [key, reason] of Object.entries(NOT_A_VERB_ALLOWED)) {
      expect([key, key in cat("uk"), key in cat("en"), reason.length > 10]).toEqual([key, true, true, true]);
      expect(isButtonKey(key)).toBe(true);
    }
  });

  it("DS-03@poc AC2: the verb check rejects a noun and a lower-case start (the check is not hollow)", () => {
    expect(UK_VERB.test("Додати")).toBe(true);
    expect(UK_VERB.test("Додайте")).toBe(true);
    expect(UK_VERB.test("Спробувати")).toBe(true);
    expect(UK_VERB.test("Тег")).toBe(false);
    expect(EN_VERBS.has("Save")).toBe(true);
    expect(EN_VERBS.has("Tag")).toBe(false);
  });
});

describe("DS-03@poc: no text outside the translations (FR 15)", () => {
  const ROOT = join(import.meta.dirname, "..", "..", "..");
  const SOURCE_DIRS = ["apps/web/src", "packages/ui/src"];
  const TEXT_ATTRS = new Set([
    "aria-label",
    "title",
    "placeholder",
    "alt",
    "aria-description",
    "aria-placeholder",
    "label",
    "aria-valuetext",
  ]);
  const HAS_WORD = /\p{L}{2}/u;

  const sourceFiles = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
      const path = join(dir, e.name);
      if (e.isDirectory()) return e.name === "node_modules" ? [] : sourceFiles(path);
      return /\.tsx$/.test(e.name) && !/\.(test|stories)\.tsx$/.test(e.name) ? [path] : [];
    });

  /** Literal strings a user can read: JSX text, text attributes, and literals shown as a child expression. */
  const hardCodedTexts = (file: string, source: string): string[] => {
    const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const found: string[] = [];
    const lineOf = (n: ts.Node): number => sf.getLineAndCharacterOfPosition(n.getStart()).line + 1;
    const literals = (x: ts.Node, into: ts.StringLiteralLike[]): void => {
      if (ts.isStringLiteralLike(x)) into.push(x);
      else if (ts.isConditionalExpression(x)) {
        literals(x.whenTrue, into);
        literals(x.whenFalse, into);
      } else if (ts.isParenthesizedExpression(x)) literals(x.expression, into);
      else if (
        ts.isBinaryExpression(x) &&
        [
          ts.SyntaxKind.BarBarToken,
          ts.SyntaxKind.QuestionQuestionToken,
          ts.SyntaxKind.AmpersandAmpersandToken,
        ].includes(x.operatorToken.kind)
      ) {
        literals(x.left, into);
        literals(x.right, into);
      }
    };
    const visit = (n: ts.Node): void => {
      if (ts.isJsxText(n)) {
        const text = n.getText().replace(/\s+/g, " ").trim();
        if (HAS_WORD.test(text)) found.push(`${file}:${lineOf(n)} text «${text}»`);
      } else if (ts.isJsxAttribute(n) && TEXT_ATTRS.has(n.name.getText()) && n.initializer) {
        const lits: ts.StringLiteralLike[] = [];
        if (ts.isStringLiteral(n.initializer)) lits.push(n.initializer);
        else if (ts.isJsxExpression(n.initializer) && n.initializer.expression)
          literals(n.initializer.expression, lits);
        for (const l of lits)
          if (HAS_WORD.test(l.text)) found.push(`${file}:${lineOf(l)} ${n.name.getText()} «${l.text}»`);
      } else if (
        ts.isJsxExpression(n) &&
        n.expression &&
        (ts.isJsxElement(n.parent) || ts.isJsxFragment(n.parent))
      ) {
        const lits: ts.StringLiteralLike[] = [];
        literals(n.expression, lits);
        for (const l of lits) if (HAS_WORD.test(l.text)) found.push(`${file}:${lineOf(l)} child «${l.text}»`);
      }
      ts.forEachChild(n, visit);
    };
    visit(sf);
    return found;
  };

  it("DS-03@poc FR 15: no component of the web app or the UI package holds a readable literal outside the catalogue", () => {
    const files = SOURCE_DIRS.flatMap((d) => sourceFiles(join(ROOT, d)));
    expect(files.length).toBeGreaterThan(100);
    const bad = files.flatMap((f) =>
      hardCodedTexts(f, readFileSync(f, "utf8")).map((s) => s.replace(ROOT, "")),
    );
    expect(bad).toEqual([]);
  }, 60_000);

  it("DS-03@poc FR 15: the scan finds JSX text, a text attribute and a literal child (the check is not hollow)", () => {
    expect(hardCodedTexts("a.tsx", "const A = () => <button>Зберегти</button>;")).toHaveLength(1);
    expect(hardCodedTexts("a.tsx", 'const A = () => <input aria-label="Name" />;')).toHaveLength(1);
    expect(hardCodedTexts("a.tsx", 'const A = (p) => <p>{p.x ? "Done" : t("k")}</p>;')).toHaveLength(1);
    expect(hardCodedTexts("a.tsx", 'const A = () => <p>{t("k")}</p>;')).toHaveLength(0);
    expect(
      hardCodedTexts("a.tsx", 'const A = (p) => <p className="x">{p.s === "error" ? t("a") : t("b")}</p>;'),
    ).toHaveLength(0);
  });
});

describe("DS-03@poc: the names of actions", () => {
  it("DS-03@poc: a button or menu item that opens a dialog has no «…» after its name (owner 2026-12-28)", () => {
    const keys = [
      "planning.budget.cat.delete",
      "planning.budget.cat.new",
      "planning.budget.settings.open",
      "planning.budget.settings.delete.open",
      "planning.budget.wizard.income.new",
      "txDetail.merchant.merge",
      "txDetail.menu.merge",
      "clearData.open",
      "categories.action.merge",
      "categories.action.why",
      "field.currency.all",
    ];
    for (const locale of LOCALES)
      for (const key of keys) expect(cat(locale)[key], `${locale} ${key}`).toMatch(/[^…\s.]$/u);
  });
});
