import { Fragment, useEffect, useRef, useState } from "react";
import {
  formatDate,
  formatMoney,
  useI18n,
  type Locale,
  type MessageKey,
  type Translate,
} from "@willowsum/i18n";
import { ChangedValue, Dialog, EmptyState, ErrorState, Select, Skeleton } from "@willowsum/ui";
import { useAuthApi, type Outcome } from "../auth/api.ts";
import {
  loadTemplates,
  previewReparse,
  reparse,
  type Failed,
  type ReparsePreview,
  type Reparsed,
  type RowChange,
  type Template,
} from "./templatesApi.ts";
import { failureText } from "./TemplatesPage.tsx";
import { settled } from "./useTemplates.ts";

type Side = NonNullable<RowChange["before"]>;
type TemplatesState =
  | { readonly kind: "loading" }
  | { readonly kind: "error"; readonly failed: Failed }
  | { readonly kind: "ready"; readonly items: readonly Template[] };
type Preview =
  | { readonly kind: "none" }
  | { readonly kind: "loading" }
  | { readonly kind: "ready"; readonly data: ReparsePreview };

/** The text of a refusal of the re-parse or of its preview (IMP-07 AC5, AC6; #803: 429, 409, 422), and its support code. */
export function reparseError(t: Translate, f: Failed): { text: string; code: string | undefined } {
  if (f.kind === "network") return { text: t("reparse.error.network"), code: undefined };
  const code = f.problem.code;
  const by: Partial<Record<string, MessageKey>> = {
    IMPORT_BATCH_APPLIED: "reparse.error.applied",
    BATCH_STATE_CONFLICT: "reparse.error.conflict",
    TEMPLATE_STALE: "reparse.error.stale",
    IMPORT_REPARSE_REFUSED: "reparse.error.refused",
    REPARSE_NOT_CONFIRMED: "reparse.error.notConfirmed",
  };
  const text =
    f.problem.status === 429 || code === "RATE_LIMITED"
      ? failureText(t, f, {
          error: "reparse.error.generic",
          tooMany: "reparse.error.rateLimit",
          tooManyNoWait: "reparse.error.rateLimitNoWait",
        })
      : t(by[code ?? ""] ?? "reparse.error.generic");
  return { text, code: f.supportId };
}

type Field = "date" | "amount" | "description" | "counterparty" | "account" | "state";

/**
 * The fields of one side of a row change as its line shows them. The row's account is named only when the two sides
 * differ in it, and a description the other side had is said to be missing: without that the two lines look alike.
 */
const sideFields = (t: Translate, locale: Locale, s: Side, other: Side | null) => {
  let amount = s.amount ?? "";
  if (s.amount !== null && s.currency)
    try {
      amount = formatMoney(locale, s.amount, s.currency);
    } catch {
      amount = `${s.amount} ${s.currency}`;
    }
  let date = s.date ?? "";
  if (s.date)
    try {
      date = formatDate(locale, s.date);
    } catch {
      date = s.date;
    }
  let state = t(s.state === "ok" ? "reparse.state.ok" : (`importReview.state.${s.state}` as MessageKey));
  if (s.state === "error" && s.issue)
    state = `${state}: ${t(
      `importReview.issue.${s.issueDetail === "fee-basis" ? "fee-basis" : s.issue}` as MessageKey,
    )}`;
  const account =
    other && other.account !== s.account
      ? s.account === null
        ? t("reparse.account.none")
        : t("reparse.account", { name: s.account })
      : null;
  const description = !s.description && other?.description ? t("reparse.noDescription") : s.description;
  return (
    [
      ["date", date],
      ["amount", amount],
      ["description", description],
      ["counterparty", s.counterparty],
      ["account", account],
      ["state", state],
    ] as [Field, string | null][]
  ).filter((f): f is [Field, string] => !!f[1]);
};

/** A number shown by its last digits only. */
const MASKED = /…[\p{L}\p{N}]{4}/u;

/**
 * «Було» or «Стало»: the line of one side, the fields that differ from the other side marked. Two lines alike differ
 * behind the mask of a number (`hidden`): the masked description or counterparty is marked then. A row of one side only
 * has nothing to differ from.
 */
function SideLine({ side, s, other }: { side: "before" | "after"; s: Side; other: Side | null }) {
  const { t, locale } = useI18n();
  const fields = sideFields(t, locale, s, other);
  const others = other ? new Map(sideFields(t, locale, other, s)) : null;
  const hidden =
    others !== null && others.size === fields.length && fields.every(([k, v]) => others.get(k) === v);
  const differs = ([k, v]: [Field, string]) =>
    hidden
      ? (k === "description" || k === "counterparty") && MASKED.test(v)
      : others !== null && others.get(k) !== v;
  return (
    <span>
      {t(side === "before" ? "reparse.col.before" : "reparse.col.after")}:{" "}
      {fields.map((f, i) => (
        <Fragment key={f[0]}>
          {i > 0 ? " · " : null}
          {differs(f) ? <ChangedValue side={side}>{f[1]}</ChangedValue> : f[1]}
        </Fragment>
      ))}
    </span>
  );
}

/** Do the two sides print the same line? */
const alike = (t: Translate, locale: Locale, before: Side, after: Side): boolean =>
  JSON.stringify(sideFields(t, locale, before, after)) ===
  JSON.stringify(sideFields(t, locale, after, before));

/**
 * IMP-07@PoC FR 8–12, AC3–AC6 (wave 2 rows 50 and 143): «Перечитати файл іншим шаблоном» on the step «Перевірка розпізнавання».
 * The person picks a template; the preview (nothing is written) shows the rows before and after, the changed, added and removed
 * rows, the decisions carried and to be made again and up to 200 row changes; «Перечитати» needs the confirmation, and a second one,
 * «Я переглянув зміну формату», when the template's format is not the file's. The numbers are the server's.
 */
export function ReparseDialog({
  batchId,
  fileId,
  open,
  onClose,
  onDone,
}: {
  batchId: string;
  fileId: string;
  open: boolean;
  onClose: () => void;
  onDone: (result: Reparsed) => void;
}) {
  const { t } = useI18n();
  const api = useAuthApi();
  const [templates, setTemplates] = useState<TemplatesState>({ kind: "loading" });
  const [round, setRound] = useState(0);
  const [recipeId, setRecipeId] = useState("");
  const [preview, setPreview] = useState<Preview>({ kind: "none" });
  const [confirmed, setConfirmed] = useState(false);
  const [formatReviewed, setFormatReviewed] = useState(false);
  const [applying, setApplying] = useState(false);
  const [failure, setFailure] = useState<Failed | null>(null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  // The templates are read when the dialog opens; the consumer gives each opening a new `key`, so it starts from nothing.
  useEffect(() => {
    if (!open) return;
    let live = true;
    void settled(loadTemplates(api)).then((o) => {
      if (live) setTemplates(o.ok ? { kind: "ready", items: o.data } : { kind: "error", failed: o });
    });
    return () => {
      live = false;
    };
  }, [open, api, round]);

  const choose = (id: string) => {
    setRecipeId(id);
    setPreview({ kind: "none" });
    setConfirmed(false);
    setFormatReviewed(false);
    setFailure(null);
  };

  const runPreview = async () => {
    setFailure(null);
    setPreview({ kind: "loading" });
    const o: Outcome<ReparsePreview> = await settled(previewReparse(api, batchId, fileId, recipeId));
    if (!alive.current) return;
    if (o.ok) setPreview({ kind: "ready", data: o.data });
    else {
      setPreview({ kind: "none" });
      setFailure(o);
    }
  };

  const data = preview.kind === "ready" ? preview.data : null;
  const needsFormat = data?.formatChanged === true;
  const why =
    data === null
      ? t("reparse.why.preview")
      : !confirmed
        ? t("reparse.why.confirm")
        : needsFormat && !formatReviewed
          ? t("reparse.why.format")
          : null;

  const apply = async () => {
    if (why !== null) return;
    setFailure(null);
    setApplying(true);
    const o = await settled(reparse(api, batchId, fileId, recipeId, formatReviewed));
    if (!alive.current) return;
    setApplying(false);
    if (o.ok) onDone(o.data);
    else setFailure(o);
  };

  const options = templates.kind === "ready" ? templates.items : [];
  const error = failure ? reparseError(t, failure) : null;
  const previewing = preview.kind === "loading";

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={t("reparse.title")}
      text={t("reparse.text")}
      closeLabel={t("reparse.close")}
      align="start"
      busy={applying}
      note={data !== null ? (why ?? undefined) : undefined}
      error={
        error ? (
          <span>
            <b>{t("state.error.title")}</b> {error.text}
            {error.code ? ` ${t("import.refused.code", { code: error.code })}` : ""}
          </span>
        ) : undefined
      }
      actions={[
        { label: t("reparse.cancel"), onClick: onClose, variant: "secondary" },
        data === null
          ? {
              label: previewing ? t("reparse.previewing") : t("reparse.preview"),
              onClick: () => void runPreview(),
              variant: "primary",
              disabled: recipeId === "" || previewing,
            }
          : {
              label: t("reparse.apply"),
              busyLabel: t("reparse.applying"),
              onClick: () => void apply(),
              variant: "primary",
              disabled: why !== null,
            },
      ]}
    >
      <div className="rep">
        {templates.kind === "loading" ? (
          <Skeleton variant="row" lines={2} />
        ) : templates.kind === "error" ? (
          <ErrorState
            text={failureText(t, templates.failed, {
              error: "reparse.error.templates",
              tooMany: "reparse.error.rateLimit",
              tooManyNoWait: "reparse.error.rateLimitNoWait",
            })}
            code={templates.failed.kind === "problem" ? templates.failed.supportId : undefined}
            onRetry={() => {
              setTemplates({ kind: "loading" });
              setRound((n) => n + 1);
            }}
          />
        ) : options.length === 0 ? (
          <EmptyState
            placement="block"
            title={t("importTemplates.empty.title")}
            text={t("importTemplates.empty.text")}
          />
        ) : (
          <Select
            label={t("reparse.template")}
            placeholder={t("reparse.template.placeholder")}
            value={recipeId}
            options={options.map((o) => ({
              value: o.id,
              label: o.stale ? t("reparse.template.stale", { name: o.name }) : o.name,
              // IMP-07 FR 5: a template of an old schema is not applied until it is saved again from the editor.
              disabled: o.stale,
            }))}
            onChange={choose}
          />
        )}
        {data ? <PreviewView data={data} /> : null}
        {data ? (
          <>
            <label className="rep-check">
              <input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} />
              <span>{t("reparse.confirm")}</span>
            </label>
            {needsFormat ? (
              <label className="rep-check">
                <input
                  type="checkbox"
                  checked={formatReviewed}
                  onChange={(e) => setFormatReviewed(e.target.checked)}
                />
                <span>{t("reparse.formatReviewed")}</span>
              </label>
            ) : null}
          </>
        ) : null}
      </div>
    </Dialog>
  );
}

/** IMP-07 FR 8, FR 10: what of the person's own choices is kept, and what is to be chosen again, by kind. */
function LostChoices({ data }: { data: ReparsePreview }) {
  const { t } = useI18n();
  const title = t("reparse.lost.title", { count: String(data.decisionsAtRisk) });
  const name = (a: { name: string; currency: string | null }) =>
    a.currency ? `${a.name} (${a.currency})` : a.name;
  return (
    <>
      {data.decisionsCarried > 0 ? (
        <p className="rep-note ws-muted">{t("reparse.carried", { count: String(data.decisionsCarried) })}</p>
      ) : null}
      {data.decisionsLost.length === 0 ? (
        <p className="rep-note">{t("reparse.lost.none")}</p>
      ) : (
        <>
          <p className="rep-note">
            <b>{title}</b>
          </p>
          <ul className="rep-lost" aria-label={title}>
            {data.decisionsLost.map((l) => (
              <li key={l.kind}>
                {l.kind === "file-account" && l.accounts.length === 0
                  ? t("reparse.lost.file-account.own")
                  : t(`reparse.lost.${l.kind}` as MessageKey, {
                      count: String(l.count),
                      names: l.accounts.map(name).join(", "),
                    })}
              </li>
            ))}
          </ul>
        </>
      )}
    </>
  );
}

export function PreviewView({ data }: { data: ReparsePreview }) {
  const { t, locale } = useI18n();
  return (
    <>
      <ul className="rep-summary" aria-label={t("reparse.summary")}>
        <li>{t("reparse.rows", { before: String(data.rowsBefore), after: String(data.rowsAfter) })}</li>
        <li>{t("reparse.changed", { count: String(data.changed) })}</li>
        <li>{t("reparse.added", { count: String(data.added) })}</li>
        <li>{t("reparse.removed", { count: String(data.removed) })}</li>
        <li>{t("reparse.errorsFixed", { count: String(data.errorsFixed) })}</li>
        <li>{t("reparse.errorsAfter", { count: String(data.errorsAfter) })}</li>
      </ul>
      <LostChoices data={data} />
      {data.formatChanged ? (
        <p className="rep-warn" role="status">
          <b aria-hidden="true">! </b>
          {t("reparse.formatChanged")}
        </p>
      ) : data.recipeFormat === "unknown" ? (
        <p className="rep-note ws-muted">{t("reparse.formatUnknown")}</p>
      ) : null}
      {data.changes.length === 0 ? (
        <p className="rep-note ws-muted">{t("reparse.noChanges")}</p>
      ) : (
        <ul className="rep-changes" aria-label={t("reparse.changes")}>
          {data.changes.map((c, i) => {
            const n = (c.after ?? c.before)?.row ?? i + 1;
            return (
              <li key={`${n}-${i}`} className="rep-change">
                <b>
                  {t("reparse.row", { row: String(n) })} · {t(`reparse.kind.${c.change}` as MessageKey)}
                </b>
                {c.before ? <SideLine side="before" s={c.before} other={c.after} /> : null}
                {c.after ? <SideLine side="after" s={c.after} other={c.before} /> : null}
                {/* Two lines alike: what differs is behind the mask of a number. */}
                {c.before && c.after && alike(t, locale, c.before, c.after) ? (
                  <span>{t("reparse.hiddenDiffers")}</span>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
      {data.more ? <p className="rep-note ws-muted">{t("reparse.more")}</p> : null}
    </>
  );
}
