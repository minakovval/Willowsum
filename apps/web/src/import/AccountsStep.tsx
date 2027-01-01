import { formatDate, formatMoney, formatNumber, useI18n, type MessageKey } from "@willowsum/i18n";
import {
  AmountField,
  Banner,
  Button,
  EmptyState,
  ErrorState,
  Select,
  Skeleton,
  Stepper,
  Table,
  WizardBar,
  type TableRow,
} from "@willowsum/ui";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { hrefFor } from "../routing/useHashPath.ts";
import { importPath } from "../routing/routes.ts";
import type { AccountItem } from "./api.ts";
import type { AccountRow } from "./accountsApi.ts";
import { CURRENCY_OF_ACCOUNT, readingOf } from "./accountCurrencyApi.ts";
import { JoinedNote, JoinedSummary, OfferNote } from "./AccountJoin.tsx";
import { AccountProposal } from "./AccountProposal.tsx";
import { accountFact, CurrencyDialog, CurrencyLine, type CurrencyFact } from "./AccountCurrency.tsx";
import {
  complete,
  createdCount,
  currencyUnknown,
  hasTarget,
  joinedCurrencies,
  lackingCount,
  missingCurrencies,
  pluralForm,
  proposalLine,
  rowId,
  nameFromStem,
  stemOf,
  targetsOf,
  type Action,
  type Choice,
  type Shown,
} from "./accountsModel.ts";
import { isEngineRow, sameListed, useAccountsStep } from "./useAccountsStep.ts";
import { AccountCard } from "./engine/AccountCard.tsx";
import { Required } from "./engine/Required.tsx";
import { CurrencyChoice } from "./engine/CurrencyChoice.tsx";
import { asksCurrency, inCurrency, selectedCurrency } from "./engine/currencyChoices.ts";
import { AnswerNotes, useAnswerNotes } from "./engine/AnswerNotes.tsx";
import { AccountQuestion, useEngineAnswer } from "./engine/AccountQuestion.tsx";
import { questionsHere, variantsOf } from "./engine/accountQuestions.ts";
import { useWalletMoves } from "./useWalletMoves.ts";
import { WalletMoves } from "./WalletMoves.tsx";
import { neighbour, stepHref, useWizardRow } from "./useStepRow.ts";
import "./import.css";
import { ReadAgainPanel } from "./ReadAgainPanel.tsx";

const SOURCE = {
  column: "importAccounts.source.column",
  sheet: "importAccounts.source.sheet",
  block: "importAccounts.source.block",
  statement: "importAccounts.source.statement",
} as const satisfies Record<string, MessageKey>;

/** The server's refusal codes of a row, in plain words; any other code gets the general reason. */
const REASONS = {
  ACCOUNT_CURRENCY_REQUIRED: "importAccounts.refused.currency",
  ACCOUNT_NAME_REQUIRED: "importAccounts.refused.name",
  UNKNOWN_ACCOUNT: "importAccounts.refused.unknownAccount",
  ACCOUNT_IBAN_MISMATCH: "importAccounts.refused.iban",
  ADD_CURRENCY_INVALID: "importAccounts.refused.addCurrency",
  [CURRENCY_OF_ACCOUNT]: "importAccounts.refused.currencyOfAccount",
  ACCOUNT_BALANCE_INVALID: "importAccounts.refused.balance",
} as const satisfies Record<string, MessageKey>;
const reasonKey = (issue: string): MessageKey =>
  (REASONS as Record<string, MessageKey>)[issue] ?? "importAccounts.refused.other";

const ACTIONS: readonly Action[] = ["create", "existing", "merge", "skip"];
const ACTION_LABEL = {
  create: "importAccounts.action.create",
  existing: "importAccounts.action.existing",
  merge: "importAccounts.action.merge",
  skip: "importAccounts.action.skip",
} as const satisfies Record<Action, MessageKey>;

/** Runs once, after the first render with what the currency brought. */
function Once({ run }: { run: () => void }) {
  const first = useRef(run);
  useEffect(() => first.current(), []);
  return null;
}

/** The name of an open account in the list, with the marks of a credit card and of a credit (FR 6). */
function accountLabel(a: AccountItem, t: (k: MessageKey) => string): string {
  const mark =
    a.kind === "credit-card"
      ? t("importAccounts.mark.creditCard")
      : a.kind === "loan"
        ? t("importAccounts.mark.loan")
        : "";
  return [a.name, a.number?.masked, mark].filter(Boolean).join(" · ");
}

/**
 * IMP-08@main-flows FR 6–8 (G14 parts 1–2; canvas «Рахунки», v2 board of Q-073): the step «Рахунки» — one table of the
 * accounts of all files of the batch, in CMP-26's «рішення» column: «Створити рахунок», «Це мій наявний», «Додати до
 * іншого…», «Пропустити». The answers go to the decisions API; nothing is made before «Застосувати». Part 2:
 * the bank and card of a statement's account, the balance for today of an account to be made (one field per currency,
 * the file's closing balance offered), «без залишку: N». The split of a re-issued card is part 3 (#1640).
 */
export function AccountsStep({ batchId }: { batchId: string }) {
  const { t, locale } = useI18n();
  // ENG-08@engine FR 7: what an answer made the person choose or type again.
  const notes = useAnswerNotes();
  const step = useAccountsStep(batchId, notes.answered, notes.chosenAgain);
  const { view, shown, existing, choices, block } = step;
  const wallets = useWalletMoves(step.refreshExisting);
  const answer = useEngineAnswer(batchId, step.refresh, notes.answered);
  /** The cards whose «Інші варіанти» is open. */
  const [manual, setManual] = useState<ReadonlySet<string>>(new Set());
  /** The row whose account currency is being changed (FR 7). */
  const [editing, setEditing] = useState<string | null>(null);
  /** IMP-08@main-flows FR 22: the currency picked on a card, with the account it was picked for, saved by «Далі» only; and
   * the cards opened from a line. */
  const [picked, setPicked] = useState<
    ReadonlyMap<string, { readonly code: string; readonly row: AccountRow }>
  >(new Map());
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const [going, setGoing] = useState(false);
  /** «Далі» saved the currencies: what the person had seen before, to stay when the file says something new. */
  const [went, setWent] = useState<{ readonly seen: ReadonlySet<string>; readonly ids: string[] } | null>(
    null,
  );
  /** IMP-08@main-flows FR 21: the control to focus once the rows are split or joined (`data-focus`). */
  const [focus, setFocus] = useState<{ readonly target: string } | { readonly back: () => void } | null>(
    null,
  );
  useEffect(() => {
    if (!focus) return;
    if ("back" in focus) focus.back();
    else document.querySelector<HTMLElement>(`[data-focus="${focus.target}"]`)?.focus();
  }, [focus]);
  /**
   * `inert` takes the focus from the pressed «Розділити»/«Об’єднати»: when it was not done, the focus goes back to that
   * button, or to the first control of its row — unless the person has moved it elsewhere meanwhile.
   */
  const giveBack = () => {
    const pressed = document.activeElement as HTMLElement | null;
    const row = pressed?.closest("tr, section, p");
    return () =>
      setFocus({
        back: () => {
          if (!pressed || pressed === document.body) return;
          if (document.activeElement !== document.body && document.activeElement !== pressed) return;
          (pressed.isConnected ? pressed : row?.querySelector<HTMLElement>("button, select"))?.focus();
        },
      });
  };

  const { row, steps: rowSteps } = useWizardRow(t, batchId, "accounts");
  const head = (
    <Stepper
      size="page"
      steps={rowSteps}
      label={t("import.steps.label")}
      onSelect={(i) => {
        if (i === 0) window.location.assign(hrefFor(importPath(batchId)));
        else if (row[i]?.id === "categories" && rowSteps[i]?.state === "error")
          window.location.assign(stepHref(batchId, "categories"));
      }}
    />
  );
  const next = neighbour(row, "accounts", 1) ?? "review";
  const back = () => window.location.assign(hrefFor(importPath(batchId)));

  if (view.kind === "loading")
    return (
      <div className="imp" aria-busy="true">
        {head}
        <Skeleton variant="row" lines={3} />
      </div>
    );
  if (view.kind === "readAgain")
    return (
      <div className="imp">
        {head}
        <ReadAgainPanel batchId={batchId} onRead={step.reload} />
      </div>
    );
  if (view.kind === "missing")
    return (
      <div className="imp">
        {head}
        <EmptyState
          icon="upload"
          title={t("import.notFound.title")}
          text={t("import.notFound.text")}
          primary={{ label: t("import.notFound.action"), href: hrefFor("/import") }}
        />
      </div>
    );
  if (view.kind === "error")
    return (
      <div className="imp">
        {head}
        <ErrorState
          text={t(view.where === "accounts" ? "import.error.accounts" : "importAccounts.error.rows")}
          code={view.failure.supportId}
          onRetry={step.reload}
        />
      </div>
    );

  const accountOptions = existing.map((a) => ({ value: a.id, label: accountLabel(a, t) }));
  // ENG-08@engine FR 4: the accounts of files read by the new engine are cards, with the file's own questions.
  const isCard = (s: Shown) => isEngineRow(s.row, step.engine);
  const cards = shown.filter(isCard);
  // A file none of whose accounts is imported asks nothing more: its open questions neither show nor hold «Далі».
  const leftOut = (fileId: string) => {
    const of = step.rows.filter((r) => r.parts.some((p) => p.fileId === fileId));
    return of.length > 0 && of.every((r) => choices.get(rowId(r))?.action === "skip");
  };
  const questions = [...step.engine].flatMap(([fileId, file]) =>
    questionsHere(fileId, file).filter((q) => q.answered !== null || !leftOut(fileId)),
  );
  const asked = questions.filter((q) => q.answered === null);
  // IMP-08@main-flows FR 22: with no account in the space there is nothing to choose between.
  const clean = existing.length === 0 && block === null && step.mayCreate;
  /** Read again, a key may name another account of the file: the pick was not made for that one. */
  const pickedFor = (s: Shown): string | undefined => {
    const pick = picked.get(s.id);
    return pick && sameListed(pick.row, s.row) ? pick.code : undefined;
  };
  /** The currency the card of a new account asks: the selected one (null — none); undefined — the card asks none. */
  const askedCurrency = (s: Shown): string | null | undefined =>
    isCard(s) && choices.get(s.id)?.action === "create" && asksCurrency(s.row)
      ? selectedCurrency(s.row, pickedFor(s))
      : undefined;
  /** The selected currencies «Далі» still has to save. */
  const unsavedCurrencies = shown.flatMap((s): (readonly [string, string])[] => {
    const code = askedCurrency(s);
    return code && code !== s.row.currency ? [[s.id, code]] : [];
  });
  const picks = new Set(unsavedCurrencies.map(([id]) => id));
  const counted = shown.filter((s) => !isCard(s) || choices.has(s.id));
  // While the parse is unread «Далі» reads it again, so nothing holds it.
  const open = shown.filter((s) => !complete(choices.get(s.id), s.row) || s.row.awaitsConfirmation);
  const unresolved = open.filter((s) => !picks.has(s.id)).length;
  const blocked = !step.parseUnread && (step.waiting.length > 0 || unresolved > 0 || asked.length > 0);
  // A file with one account asks its questions in that account's card; of several, nothing says whose a row is.
  const onlyCard = (fileId: string) => {
    const of = cards.filter((s) => s.row.parts.some((p) => p.fileId === fileId));
    return of.length === 1 && of[0]!.row.parts.length === 1 ? of[0]!.id : null;
  };
  // Two accounts of one file with the same name, days and currency say the first row of each.
  const nameOf = (r: AccountRow) => {
    const { fileId, key } = r.parts[0]!;
    const first = step.engine.get(fileId)?.rows.get(key ?? "own");
    const twin = step.rows.some((x) => x !== r && x.parts[0]!.fileId === fileId && sameListed(r, x));
    const name = r.name ?? t("importAccounts.unnamed");
    return twin && first ? t("importAccounts.engine.firstRow", { name, row: first }) : name;
  };
  const question = (q: (typeof questions)[number], level: 3 | 4) => (
    <AccountQuestion
      level={level}
      key={q.key}
      batchId={batchId}
      question={q}
      reading={step.engine.get(q.fileId)?.reading ?? null}
      row={step.engine.get(q.fileId)?.reading?.lines.find((l) => l.record === q.record)?.row ?? null}
      answer={answer}
    />
  );
  // FR 7: the reason names the accounts waiting for a currency and the button that gives it.
  const askable = step.needCurrency.length > 0 && step.rows.some((r) => readingOf(r) !== null);
  // ENG-08@engine FR 4: with cards, «Далі» names everything that remains.
  const left = [
    ...shown
      .filter((s) => !complete(choices.get(s.id), s.row) && !picks.has(s.id))
      .map((s) => `\u2068${s.row.name ?? t("importAccounts.unnamed")}\u2069`),
    ...new Set(asked.map((q) => t(q.heading))),
  ];
  const tableReason =
    step.waiting.length > 0
      ? t("importAccounts.next.confirm")
      : askable
        ? t("importAccounts.next.currency", {
            names: step.needCurrency.map((n) => n ?? t("importAccounts.unnamed")).join(", "),
          })
        : t("importAccounts.next.choose");
  // With one account left the reason says what to choose for it, not only its name.
  const lastOne = () => {
    const s = shown.find((x) => !complete(choices.get(x.id), x.row) && !picks.has(x.id))!;
    return t(
      choices.get(s.id)?.action === "create" && currencyUnknown(s.row)
        ? "importAccounts.engine.left.currency"
        : "importAccounts.engine.left.target",
      { name: `\u2068${s.row.name ?? t("importAccounts.unnamed")}\u2069` },
    );
  };
  const reason =
    (cards.length > 0 || asked.length > 0) && left.length > 0 && step.waiting.length === 0
      ? unresolved === 1 && asked.length === 0
        ? lastOne()
        : t("importAccounts.engine.left", { items: left.join("; ") })
      : tableReason;
  // Every row, not only the shown: a refused «Додати до іншого…» is folded into its target. A choice still being completed
  // has not been sent, so an older refusal is not its reason.
  const refusedRows = step.rows.flatMap((r) => {
    const id = rowId(r);
    const issue = step.refused.get(id);
    return issue === undefined || !complete(choices.get(id), r)
      ? []
      : [{ id, name: r.name ?? t("importAccounts.unnamed"), reason: t(reasonKey(issue)) }];
  });

  /** FR 7: the fact of a row's currency; «Це мій наявний» with a chosen account takes the account's. */
  const currencyFact = (s: Shown): CurrencyFact | null => {
    const reading = readingOf(s.row);
    if (!reading) return null;
    const choice = choices.get(s.id) ?? s.choice;
    const taken = choice.action === "existing" ? existing.find((a) => a.id === choice.accountId) : undefined;
    const own = taken ? accountFact(taken, choice.addCurrencies) : null;
    return (
      own ?? {
        reading,
        codes: [
          ...new Set([
            ...(reading.currency ? [reading.currency] : []),
            ...joinedCurrencies(s.row, step.rows, choices),
          ]),
        ],
        ofAccount: false,
      }
    );
  };
  const edited = shown.find((s) => s.id === editing);
  const editedFact = edited ? currencyFact(edited) : null;

  // IMP-08@main-flows FR 21: an offer is said once, on the first row of its group.
  const offerAt = new Map<string, string>();
  for (const s of shown) {
    const group = s.row.offer?.fileIds.join(" ");
    if (group && !offerAt.has(group)) offerAt.set(group, s.id);
  }

  // IMP-08@main-flows FR 22: a new currency reads the file again; a balance or a question it brings is seen first.
  const arrived = () => {
    if (!went) return;
    setWent(null);
    setGoing(false);
    const news =
      asked.some((q) => !went.seen.has(q.key)) ||
      shown.some((s) => {
        const offer = s.row.suggestedBalance;
        return (
          went.ids.includes(s.id) &&
          !!offer &&
          choices.get(s.id)?.balances?.[offer.currency] === offer.amount &&
          !went.seen.has(`${s.id}:${offer.currency}:${offer.amount}`)
        );
      });
    if (!news) leave();
  };
  const leave = () => void step.leave(() => window.location.assign(stepHref(batchId, next)));
  const onNext = () => {
    if (step.parseUnread) return step.refresh();
    if (unsavedCurrencies.length === 0) return leave();
    if (going) return;
    setGoing(true);
    const seen = new Set([
      ...asked.map((q) => q.key),
      ...shown.flatMap((s) => {
        const offer = s.row.suggestedBalance;
        return offer ? [`${s.id}:${offer.currency}:${offer.amount}`] : [];
      }),
    ]);
    const ids = unsavedCurrencies.map(([id]) => id);
    void step.giveCurrencies(unsavedCurrencies).then((ok) => {
      if (!ok) return setGoing(false);
      // The cards show what the server has now.
      setPicked(new Map());
      setWent({ seen, ids });
    });
  };
  /** The title asks the one question there is. */
  const single =
    clean &&
    shown.length === 1 &&
    cards.length === 1 &&
    askedCurrency(cards[0]!) !== undefined &&
    asked.length === 0;

  const rowView = (s: Shown) => {
    const r = s.row;
    const id = s.id;
    const bare = isCard(s) && !choices.has(id) && !manual.has(id);
    const choice: Choice = bare ? { action: "existing" } : (choices.get(id) ?? s.choice);
    const canMerge = hasTarget(r, step.rows, choices);
    const targets = choice.action === "merge" ? targetsOf(r, step.rows, choices) : [];
    const name = nameOf(r);
    const asking = askedCurrency(s);
    const noCurrency = choice.action === "create" && currencyUnknown(r) && !asking;
    const creating = choice.action === "create" && !noCurrency;
    const currencies = asking ? [asking] : s.currencies;
    const currency = currencyFact(s);
    // FR 8: where the offered balance comes from, under its field while it is the one there.
    const offeredBalance = r.suggestedBalance;
    const balanceNote =
      offeredBalance && s.choice.balances?.[offeredBalance.currency] === offeredBalance.amount
        ? t(
            r.joined && r.parts.length > 1
              ? "importAccounts.joined.balance"
              : "importAccounts.balance.fromFile",
            {
              date: formatDate(locale, offeredBalance.date),
            },
          )
        : undefined;
    // AC30: the bank and the card of the statement's one account are data of the row.
    const fact = r.parts[0]!.key === null ? step.facts.get(r.parts[0]!.fileId) : undefined;
    // IMP-02@main-flows FR 3, AC3: «Це мій наявний» with a one-currency account the file has more currencies than.
    const taken = choice.action === "existing" ? existing.find((a) => a.id === choice.accountId) : undefined;
    const accountCodes = taken?.currencies.map((c) => c.currency) ?? [];
    const lacks = taken
      ? missingCurrencies(
          [...new Set([...joinedCurrencies(r, step.rows, choices), ...s.currencies])],
          accountCodes,
        )
      : [];
    const joined = r.joined && r.parts.length > 1;
    const offer = r.offer && offerAt.get(r.offer.fileIds.join(" ")) === id ? r.offer : null;
    const offered = offer ? step.rows.filter((x) => offer.fileIds.includes(x.parts[0]!.fileId)) : [];
    const currencyNeeded = offer !== null && offered.every(currencyUnknown);
    const sourceLine = [
      // With the fact of the account's currency in the row, the codes of the operations are not repeated here.
      joined
        ? ""
        : `${t(SOURCE[r.source])}${!currency && s.currencies.length > 0 ? ` · ${s.currencies.join(", ")}` : ""}`,
      // A joined row's name usually says the bank already.
      joined && fact?.bank && name.includes(fact.bank) ? "" : (fact?.bank ?? ""),
      fact?.card ? t("importAccounts.card", { tail: fact.card }) : "",
      s.also.length > 0 ? t("importAccounts.also", { names: s.also.join(", ") }) : "",
    ]
      .filter(Boolean)
      .join(" · ");
    // The file of a row of one file, where the account's name does not already say it.
    const fileName = r.parts.length === 1 ? step.files.get(r.parts[0]!.fileId)?.name : undefined;
    const file = fileName && name !== fileName && name !== nameFromStem(stemOf(fileName)) ? fileName : "";
    const offeredAccount = proposalLine(r, choice, existing);
    // A period of one day is one date.
    const period = s.period
      ? [...new Set([s.period.from, s.period.to])].map((d) => formatDate(locale, d)).join(" – ")
      : "";
    // A card shows the selects only on «Інші варіанти»; the table always.
    const picking = !isCard(s) || manual.has(id);
    const balances = creating
      ? currencies.map((cur) => (
          // The visible label is short; the group says which account and currency it is for.
          <div key={cur} role="group" aria-label={t("importAccounts.balance.label", { name, currency: cur })}>
            <AmountField
              size="cell"
              label={
                currencies.length > 1
                  ? t("importAccounts.balance.titleCurrency", { currency: cur })
                  : t("importAccounts.balance.title")
              }
              currency={cur}
              value={choice.balances?.[cur] ?? null}
              hint={
                offeredBalance?.currency === cur && balanceNote
                  ? balanceNote
                  : isCard(s)
                    ? t("importAccounts.balance.optional")
                    : undefined
              }
              onChange={(v, problem) => {
                if (problem === null) step.setBalance(id, cur, v);
              }}
              onBlur={() => step.commitBalance(id)}
            />
          </div>
        ))
      : null;
    const view = {
      id,
      label: name,
      cells: {
        account: (
          <span className="imp-acc-name">
            <strong>{name}</strong>
            {joined ? <JoinedSummary shown={s} /> : null}
            {sourceLine && !joined ? (
              <span className="imp-note">
                {sourceLine}
                {file ? <span className="imp-acc-ground"> · {file}</span> : null}
              </span>
            ) : null}
            {currency ? <CurrencyLine name={name} fact={currency} onChange={() => setEditing(id)} /> : null}
            {joined ? (
              <JoinedNote
                name={name}
                row={r}
                files={step.files}
                source={sourceLine}
                split={
                  block === null
                    ? {
                        id,
                        busy: step.regrouping,
                        onSplit: () => {
                          const back = giveBack();
                          void step.splitRow(id).then((ok) => (ok ? setFocus({ target: "rejoin" }) : back()));
                        },
                      }
                    : null
                }
              />
            ) : null}
            {offer ? (
              <OfferNote
                offer={offer}
                canJoin={block === null && !currencyNeeded}
                currencyNeeded={currencyNeeded}
                busy={step.regrouping}
                onJoin={() => {
                  const back = giveBack();
                  void step
                    .join(offer.fileIds)
                    .then((to) => (to ? setFocus({ target: `split-${to}` }) : back()));
                }}
              />
            ) : null}
          </span>
        ),
        count: (
          <span className="imp-acc-count">
            {s.rowCount === null ? (
              <span>
                <span aria-hidden="true">—</span>
                <span className="ws-visually-hidden">{t("importAccounts.count.unknown")}</span>
              </span>
            ) : (
              <span>{formatNumber(locale, String(s.rowCount))}</span>
            )}
            {period ? <span className="imp-note">{period}</span> : null}
          </span>
        ),
        decision: (
          <span className="imp-acc-decision">
            {picking ? (
              <Select
                size="cell"
                labelHidden
                label={t("importAccounts.decision.label", { name })}
                value={choices.has(id) || !isCard(s) ? choice.action : ""}
                placeholder={t("importAccounts.engine.decide")}
                options={ACTIONS.filter((a) => !(isCard(s) && clean && a === "existing")).map((a) => ({
                  value: a,
                  label: t(ACTION_LABEL[a]),
                  disabled: (a === "create" && block !== null) || (a === "merge" && !canMerge),
                }))}
                onChange={(v) => {
                  const action = v as Action;
                  step.choose(id, { action });
                }}
              />
            ) : null}
            {r.awaitsConfirmation ? (
              // IMP-15@main-flows FR 7, AC9: before «Підтвердити рахунки» a column of the wide format can be taken out of
              // the accounts (the decision «Пропустити»: its rows are not imported) and brought back.
              <>
                {choice.action === "skip" ? (
                  <span className="imp-note">{t("importAccounts.column.removed")}</span>
                ) : null}
                <Button
                  size="sm"
                  variant="quiet"
                  label={t(
                    choice.action === "skip"
                      ? "importAccounts.column.restore"
                      : "importAccounts.column.remove",
                  )}
                  ariaLabel={t(
                    choice.action === "skip"
                      ? "importAccounts.column.restore.label"
                      : "importAccounts.column.remove.label",
                    { name },
                  )}
                  onClick={() =>
                    choice.action === "skip" ? step.restoreColumn(id) : step.choose(id, { action: "skip" })
                  }
                />
              </>
            ) : null}
            {picking && choice.action === "existing" ? (
              <Select
                size="cell"
                labelHidden
                label={t("importAccounts.existing.label", { name })}
                value={choice.accountId ?? ""}
                placeholder={t("importAccounts.existing.placeholder")}
                options={accountOptions}
                onChange={(v) => step.choose(id, { action: "existing", accountId: v })}
              />
            ) : null}
            {offeredAccount ? (
              <AccountProposal
                rowName={name}
                accountName={offeredAccount.account.name}
                reasons={offeredAccount.proposal.reasons}
                state={offeredAccount.state}
                focusId={`proposal-${id}`}
                inCard={isCard(s)}
                onChoose={() => {
                  step.choose(id, { action: "existing", accountId: offeredAccount.account.id });
                  setFocus({ target: `proposal-${id}` });
                }}
              />
            ) : null}
            {picking && choice.action === "merge" ? (
              <Select
                size="cell"
                labelHidden
                label={t("importAccounts.merge.label", { name })}
                value={choice.into ?? ""}
                placeholder={t("importAccounts.merge.placeholder")}
                options={targets.map((x) => ({
                  value: rowId(x),
                  label: nameOf(x),
                }))}
                onChange={(v) => {
                  const target = targets.find((x) => rowId(x) === v);
                  step.choose(
                    id,
                    { action: "merge", into: v },
                    {
                      id,
                      name,
                      target: target?.name ?? t("importAccounts.unnamed"),
                    },
                  );
                }}
              />
            ) : null}
            {noCurrency && asking === undefined ? (
              <span className="imp-note">
                {t(currency ? "importAccounts.cur.needed" : "importAccounts.currency.unknown")}
              </span>
            ) : null}
            {isCard(s) ? null : balances}
            {choice.action === "create" && s.currencies.length > 1 ? (
              <>
                <fieldset className="imp-acc-wallets">
                  <legend className="ws-visually-hidden">
                    {t("importAccounts.wallets.legend", { name })}
                  </legend>
                  <label className="imp-q-head">
                    <input type="radio" name={`wallets-${id}`} checked readOnly />
                    <span>{t("importAccounts.wallets.one")}</span>
                  </label>
                  <label className="imp-q-head">
                    <input type="radio" name={`wallets-${id}`} checked={false} disabled readOnly />
                    <span>{t("importAccounts.wallets.each")}</span>
                  </label>
                </fieldset>
                {creating ? (
                  <span className="imp-note">
                    {/* With the currency line in the row, the codes are not repeated here. */}
                    {currency
                      ? t("importAccounts.balance.multiCreate")
                      : t("importAccounts.balance.multi", { currencies: s.currencies.join(", ") })}
                  </span>
                ) : null}
              </>
            ) : null}
            {taken && lacks.length > 0 ? (
              <fieldset className="imp-acc-wallets">
                <legend className="imp-note">
                  <strong>{[...accountCodes, ...lacks].join(" + ")}</strong>{" "}
                  {t("importAccounts.addCurrency.text", { added: lacks.join(", ") })}
                </legend>
                {lacks.map((cur) => (
                  <label key={cur}>
                    <input
                      type="checkbox"
                      checked={choice.addCurrencies?.includes(cur) ?? false}
                      onChange={(e) => step.toggleCurrency(id, cur, e.target.checked)}
                    />{" "}
                    {t("importAccounts.addCurrency.action")} {cur}
                  </label>
                ))}
              </fieldset>
            ) : null}
            {step.refused.has(id) && complete(choice, r) ? (
              <span className="imp-note imp-acc-refused">
                {t("importAccounts.refused.row", { reason: t(reasonKey(step.refused.get(id)!)) })}
              </span>
            ) : null}
          </span>
        ),
      },
    };
    if (!isCard(s)) return view;
    const chosen = choices.get(id);
    const account = existing.find((a) => a.id === chosen?.accountId);
    const into = step.rows.find((x) => rowId(x) === chosen?.into);
    const fileId = r.parts[0]!.fileId;
    // Before the sum column is known no operation is read, but the file has rows.
    const count = s.rowCount || (step.engine.get(fileId)?.unread ?? s.rowCount);
    const setOpen = (open: boolean) =>
      setManual((old) => new Set(open ? [...old, id] : [...old].filter((x) => x !== id)));
    const asks = onlyCard(fileId) === id ? questions.filter((q) => q.fileId === fileId) : [];
    // IMP-08@main-flows FR 22: a new account with nothing to ask is one line.
    const one = s.currencies.length === 1 ? s.currencies[0]! : null;
    const fromFile = r.suggestedBalance;
    const settledCard =
      clean &&
      chosen?.action === "create" &&
      complete(chosen, r) &&
      asking === undefined &&
      one !== null &&
      asks.length === 0 &&
      !manual.has(id) &&
      !expanded.has(id) &&
      !step.refused.has(id);
    const line = settledCard
      ? {
          text: [
            t("importAccounts.engine.line", { currency: inCurrency(t, one) }),
            fromFile && chosen.balances?.[fromFile.currency] === fromFile.amount
              ? t("importAccounts.engine.line.balance", {
                  amount: formatMoney(locale, fromFile.amount, fromFile.currency),
                })
              : "",
          ]
            .filter(Boolean)
            .join(" · "),
          onOpen: () => setExpanded((old) => new Set([...old, id])),
        }
      : null;
    return (
      <AccountCard
        key={id}
        batchId={batchId}
        fileId={fileId}
        name={name}
        details={[
          [
            count === null
              ? ""
              : t(`importAccounts.cur.operations.${pluralForm(locale, count)}` as MessageKey, { count }),
            period,
          ]
            .filter(Boolean)
            .join(", "),
          file,
        ]
          .filter(Boolean)
          .join(" · ")}
        row={step.engine.get(fileId)?.rows.get(r.parts[0]!.key ?? "own") ?? null}
        reading={step.engine.get(fileId)?.reading ?? null}
        currency={
          asking !== undefined ? (
            <CurrencyChoice
              name={name}
              row={r}
              value={asking}
              heading={!single}
              onPick={(code) => setPicked((old) => new Map(old).set(id, { code, row: r }))}
              onOther={() => setEditing(id)}
            />
          ) : currency && (chosen || !currencyUnknown(r)) ? (
            // An unknown currency is asked once the account is to be made.
            <CurrencyLine name={name} fact={currency} onChange={() => setEditing(id)} />
          ) : null
        }
        answer={
          !chosen ? null : chosen.action === "create" ? (
            clean ? null : complete(chosen, r) && s.currencies.length > 0 ? (
              t("importAccounts.engine.created", { currencies: s.currencies.join(", ") })
            ) : (
              t("importAccounts.action.create")
            )
          ) : !complete(chosen, r) ? null : chosen.action === "skip" ? (
            t("importAccounts.action.skip")
          ) : (
            <>
              {t(ACTION_LABEL[chosen.action])}: <bdi>{account?.name ?? into?.name}</bdi>
            </>
          )
        }
        suggested={step.suggested.has(id)}
        line={line}
        other={!clean || shown.length > 1 ? t("importAccounts.engine.other") : null}
        variants={(clean ? [] : variantsOf(r, existing, block === null)).map((v) => ({
          key: v.account?.id ?? "create",
          label: v.account ? (
            <>
              {t("importAccounts.action.existing")}: <bdi>{accountLabel(v.account, t)}</bdi>
            </>
          ) : (
            t("importAccounts.action.create")
          ),
          note: v.why ? t(v.why) : null,
          onPick: () =>
            step.choose(
              id,
              v.account ? { action: "existing", accountId: v.account.id } : { action: "create" },
            ),
        }))}
        manual={manual.has(id)}
        onManual={setOpen}
        balance={creating ? <div className="imp-card-balance">{balances}</div> : null}
        decision={view.cells.decision}
      >
        {asks.map((q) => question(q, 4))}
      </AccountCard>
    );
  };
  // IMP-08@main-flows FR 22: an account whose currency is picked is made too; the one new account of an empty space
  // is named by its currency in the footer.
  const given = counted
    .filter((x) => picks.has(x.id) && currencyUnknown(x.row))
    .map((x) => ({ ...x, choice: choices.get(x.id) ?? x.choice }));
  const made = createdCount(counted) + given.length;
  const lacking =
    lackingCount(counted) + given.filter((x) => Object.keys(x.choice.balances ?? {}).length === 0).length;
  const news = clean
    ? counted.filter(
        (x) =>
          (choices.get(x.id) ?? x.choice).action === "create" &&
          (!currencyUnknown(x.row) || askedCurrency(x) !== undefined),
      )
    : [];
  const only = news.length === 1 && shown.length === 1 && isCard(news[0]!) ? news[0]! : null;
  // A currency the card still asks is never named before the pick.
  const asking = only ? askedCurrency(only) : undefined;
  const onlyCode = asking !== undefined ? asking : only?.currencies.length === 1 ? only.currencies[0]! : null;
  const unchosen = shown.filter((s) => !complete(choices.get(s.id), s.row) && !picks.has(s.id)).length;
  const status = only
    ? onlyCode
      ? t("importAccounts.status.in", { currency: inCurrency(t, onlyCode) })
      : t("importAccounts.status.one")
    : made === 0
      ? t(
          unchosen === 0
            ? "importAccounts.status.none"
            : unchosen === 1
              ? "importAccounts.status.unchosen"
              : "importAccounts.status.unchosen.many",
        )
      : lacking === 0
        ? t("importAccounts.status", { count: formatNumber(locale, String(made)) })
        : t("importAccounts.status.lacking", {
            count: formatNumber(locale, String(made)),
            lacking: formatNumber(locale, String(lacking)),
          });
  const tableRows = shown.filter((s) => !isCard(s)).map((s) => rowView(s) as TableRow);
  // The cards of each file, with its questions that no single card holds before them.
  const fileCards = [...step.engine.keys()].flatMap((fileId) => [
    ...(onlyCard(fileId) ? [] : questions.filter((q) => q.fileId === fileId)).map((q) => (
      <section key={q.key} className="ws-card imp-q">
        <bdi>{step.files.get(fileId)?.name}</bdi>
        {question(q, 3)}
      </section>
    )),
    ...cards.filter((s) => s.row.parts[0]!.fileId === fileId).map((s) => rowView(s) as ReactNode),
  ]);

  return (
    <div className="imp imp-accounts">
      {went ? <Once run={arrived} /> : null}
      {head}
      <h2 className="imp-title">
        {t(single ? "importAccounts.cur.question" : "importAccounts.title")}
        {single ? <Required /> : null}
      </h2>
      {cards.some((s) => askedCurrency(s) !== undefined || (!clean && !choices.has(s.id))) ? (
        <p className="ws-form-hint">{t("dialog.form.requiredHint")}</p>
      ) : null}
      {cards.length === 0 ? (
        <p className="imp-intro">{t("importAccounts.intro", { count: shown.length })}</p>
      ) : null}

      {block ? (
        <Banner
          tone="warning"
          inline
          title={t(
            block === "forbidden"
              ? "importAccounts.blocked.forbidden.title"
              : block === "member"
                ? "importAccounts.blocked.member.title"
                : "importAccounts.blocked.plan.title",
          )}
          text={t(
            block === "forbidden"
              ? "importAccounts.blocked.forbidden.text"
              : block === "member"
                ? "importAccounts.blocked.member.text"
                : "importAccounts.blocked.plan.text",
          )}
        />
      ) : null}
      {/* While «Розділити»/«Об’єднати» waits for the server, nothing here may change what it sends. */}
      <div className="imp" inert={step.regrouping}>
        <AnswerNotes notes={notes} />
        {step.parseUnread ? (
          <Banner
            tone="warning"
            inline
            title={t("importAccounts.parseUnread.title")}
            text={t("importAccounts.parseUnread.text")}
            action={{ label: t("importCard.retry"), onAction: step.refresh }}
          />
        ) : null}
        {refusedRows.length > 0 ? (
          <Banner
            tone="error"
            inline
            title={t("importAccounts.refused.title")}
            text={t(
              step.saveFailed || step.unresolved > 0
                ? "importAccounts.refused.fix"
                : "importAccounts.refused.saved",
            )}
          >
            <ul className="imp-acc-refusals">
              {refusedRows.map((x) => (
                <li key={x.id}>
                  {x.name}: {x.reason}
                </li>
              ))}
            </ul>
          </Banner>
        ) : null}
        {step.saveFailed === "busy" ? (
          <Banner tone="error" inline title={t("importAccounts.saveBusy")} />
        ) : step.saveFailed ? (
          <Banner
            tone="error"
            inline
            title={t("importAccounts.saveFailed")}
            text={t("importAccounts.saveFailed.text")}
          />
        ) : null}
        {step.waiting.length > 0 ? (
          <Banner
            tone="info"
            inline
            title={t("importAccounts.confirm.title")}
            text={t("importAccounts.confirm.text")}
            action={{ label: t("importAccounts.confirm.action"), onAction: () => void step.confirm() }}
          />
        ) : null}

        {step.split ? (
          <p className="imp-note" role="status">
            {t("importAccounts.split.done", {
              files: t(`importAccounts.joined.files.${pluralForm(locale, step.split.count)}` as MessageKey, {
                count: step.split.count,
              }),
            })}{" "}
            <Button
              label={t("importAccounts.split.undo")}
              variant="quiet"
              loading={step.regrouping}
              data-focus="rejoin"
              onClick={() => {
                const back = giveBack();
                void step.joinBack().then((to) => (to ? setFocus({ target: `split-${to}` }) : back()));
              }}
            />
          </p>
        ) : null}

        {fileCards}

        {tableRows.length > 0 || cards.length === 0 ? (
          <Table
            caption={t("importAccounts.table")}
            columns={[
              { key: "account", label: t("importAccounts.col.account"), width: "36%" },
              { key: "count", label: t("importAccounts.col.count"), width: "28%" },
              { key: "decision", label: t("importAccounts.col.decision"), type: "decision", width: "36%" },
            ]}
            rows={tableRows}
            state={tableRows.length === 0 ? "empty" : "ready"}
            empty={<p className="imp-note">{t("importAccounts.empty")}</p>}
          />
        ) : null}

        {step.undo ? (
          <p className="imp-note" role="status">
            {t("importAccounts.undo.text", { name: step.undo.name, target: step.undo.target })}{" "}
            <Button
              label={t("importAccounts.undo.action")}
              variant="quiet"
              onClick={() => step.undoMerge(step.undo!.id)}
            />
          </p>
        ) : null}
        <WalletMoves
          accounts={existing}
          busy={wallets.busy}
          canSplit={step.mayCreate}
          notice={wallets.notice}
          moves={wallets.moves}
          onSplit={(id, code) => void wallets.split(id, code)}
          onJoin={(target, other, names) => void wallets.join(target, other, names)}
          onUndo={(m) => void wallets.undo(m)}
        />
      </div>
      {shown.length > 1 ? <p className="imp-note">{t("importAccounts.transfers")}</p> : null}

      {edited && editedFact ? (
        <CurrencyDialog
          name={edited.row.name ?? t("importAccounts.unnamed")}
          fact={editedFact}
          rowCount={edited.row.rowCount}
          fileCurrencies={joinedCurrencies(edited.row, step.rows, choices)}
          hints={edited.row.currencyHints}
          spaceCurrency={step.spaceCurrency}
          onPreview={(choice) => step.previewCurrency(edited.id, choice)}
          onApply={async (choice) => {
            const out = await step.applyCurrency(edited.id, choice);
            // What the person said in the search replaces the card picked before it.
            if (out.ok) setPicked((old) => new Map([...old].filter(([id]) => id !== edited.id)));
            return out;
          }}
          onClose={() => setEditing(null)}
        />
      ) : null}
      <WizardBar
        onBack={back}
        status={status}
        primary={{
          label: t("import.footer.nextTo", {
            step: (row.find((r) => r.id === next)?.label ?? "").toLocaleLowerCase(locale),
          }),
          onClick: onNext,
          disabled: blocked,
          loading: step.regrouping || going,
          reason,
        }}
      />
    </div>
  );
}
