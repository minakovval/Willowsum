import { useCallback, useEffect, useRef, useState } from "react";
import { formatDate, useI18n, type MessageKey } from "@willowsum/i18n";
import { Banner, Button, ChangedValue, ConfirmDialog, Skeleton, WizardBar, EmptyState } from "@willowsum/ui";
import { outcome, useAuthApi } from "../../auth/api.ts";
import { NotFoundPage } from "../../pages/NotFoundPage.tsx";
import { AppLayout } from "../../pages/AppLayout.tsx";
import { ACCOUNTS, accountPath, IMPORT_WIZARD_PATH, memoryAccountIdOf } from "../../routing/routes.ts";
import { hrefFor, useHashPath } from "../../routing/useHashPath.ts";
import { useDocumentTitle } from "../../useDocumentTitle.ts";
import { useAccount } from "../card.ts";
import { maskedNumber } from "../format.ts";
import { AffectedImports, type Change } from "./AffectedImports.tsx";
import { FieldEditor } from "./FieldEditor.tsx";
import {
  fieldName,
  valueText,
  columnName,
  movedDrafts,
  type Direction,
  type Draft,
  type Field,
  type Format,
  type Sum,
} from "./memoryModel.ts";
import { Crumbs } from "../AccountCardPage.tsx";
import "../../import/import.css";
import "./account-memory.css";

type Load =
  | { kind: "loading" }
  | { kind: "missing" }
  | { kind: "error"; supportId?: string | undefined }
  | { kind: "ready"; formats: Format[]; canWrite: boolean };
const TONES = {
  saved: "success",
  wiped: "success",
  deleted: "success",
  changed: "warning",
  removed: "warning",
  failed: "error",
} as const;
type Notice = keyof typeof TONES | null;
type Asking = { kind: "erase" } | { kind: "delete"; format: Format };

const keyOf = (format: Format, field: Field) => `${format.id}:${field.field}`;
/** The sum of a format with the choice not saved yet counted; null — not told. */
function sumOf(format: Format, drafts: Readonly<Record<string, Draft>>): Sum | null {
  const field = format.fields.find((f) => f.field === "amount");
  const draft = field && drafts[keyOf(format, field)];
  if (draft) return "ask" in draft ? null : draft;
  return field && !field.undistinguished ? field : null;
}
/** Whether the memory already says what was chosen. */
const holds = (field: Field, draft: Draft) =>
  "ask" in draft
    ? field.undistinguished
    : !field.undistinguished &&
      JSON.stringify([draft.value, draft.columns]) === JSON.stringify([field.value, field.columns]);
const without = <T,>(record: Readonly<Record<string, T>>, key: string): Record<string, T> =>
  Object.fromEntries(Object.entries(record).filter(([k]) => k !== key));

/**
 * ENG-09@engine FR 7, FR 13 «Як ми читаємо файли цього рахунку»: what is remembered about an account's statements,
 * each field changed with the version on screen, a format or everything erased. Off the engine or without the right to
 * see the account the server answers «not found», and so does this page.
 */
export function AccountMemoryPage() {
  const accountId = memoryAccountIdOf(useHashPath()) ?? "";
  return <Memory key={accountId} accountId={accountId} />;
}

function Memory({ accountId }: { accountId: string }) {
  const { t, locale } = useI18n();
  const api = useAuthApi();
  const account = useAccount(accountId);
  const [load, setLoad] = useState<Load>({ kind: "loading" });
  const [drafts, setDrafts] = useState<Readonly<Record<string, Draft>>>({});
  const [open, setOpen] = useState<string | null>(null);
  const [changes, setChanges] = useState<readonly Change[]>([]);
  const [notice, setNotice] = useState<Notice>(null);
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState<Asking | null>(null);
  const [askFailed, setAskFailed] = useState(false);
  const focus = useRef<string | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const title = t("accountMemory.title");
  useDocumentTitle(title);
  // A new read may number the columns anew: the choices follow them, and the screen says when one had to go.
  const [seen, setSeen] = useState<readonly Format[]>([]);
  if (load.kind === "ready" && load.formats !== seen) {
    const kept = movedDrafts(seen, load.formats, drafts);
    setSeen(load.formats);
    setDrafts(kept);
    if (Object.keys(kept).length < Object.keys(drafts).length) setNotice("removed");
  }

  /** `keep`: a failed re-read leaves what is on the screen. Answers the formats it read. */
  const read = useCallback(
    async (keep?: "keep"): Promise<Format[] | null> => {
      const [list, me] = await Promise.all([
        outcome(api.GET("/v1/import/accounts/{accountId}/formats", { params: { path: { accountId } } })),
        outcome(api.GET("/v1/me/permissions")),
      ]);
      if (list.ok && (me.ok || keep)) {
        setLoad((was) => ({
          kind: "ready",
          // A version never goes back: an answer older than what is shown is not taken.
          formats: list.data.items.map((f) => {
            const shown = was.kind === "ready" ? was.formats.find((x) => x.id === f.id) : undefined;
            return shown && shown.version > f.version ? shown : f;
          }),
          // The rights did not answer: what the screen already knew stays, the server checks every change anyway.
          canWrite: me.ok
            ? me.data.permissions.some((p) => p === "household.data.write")
            : was.kind === "ready" && was.canWrite,
        }));
        return list.data.items;
      }
      if (!list.ok && list.kind === "problem" && list.problem.code === "NOT_FOUND")
        setLoad({ kind: "missing" });
      else if (!keep) {
        const bad = list.ok ? me : list;
        setLoad({ kind: "error", supportId: !bad.ok && bad.kind === "problem" ? bad.supportId : undefined });
      }
      return null;
    },
    [api, accountId],
  );
  useEffect(() => {
    void Promise.resolve().then(() => read());
  }, [read]);

  // The editor opened: focus goes to its first control; closed: back to the «Змінити» that opened it.
  // Only when «open» changed: the effect of an earlier render would look before the editor is drawn and lose the focus.
  useEffect(() => {
    if (!focus.current) return;
    document.querySelector<HTMLElement>(focus.current)?.focus();
    focus.current = null;
  }, [open]);

  if (load.kind === "missing" || account.state.kind === "missing") return <NotFoundPage />;

  const formats = load.kind === "ready" ? load.formats : [];
  const canWrite = load.kind === "ready" && load.canWrite;
  const data = account.state.kind === "ready" ? account.state.data : null;
  const changed = Object.keys(drafts).length;
  // A field of a format deleted meanwhile is no longer being changed.
  const editing = formats.some((f) => f.fields.some((x) => keyOf(f, x) === open)) ? open : null;

  const close = (key: string) => {
    setOpen(null);
    focus.current = `[data-change="${key}"]`;
  };
  const choose = (format: Format, field: Field, draft: Draft) => {
    const key = keyOf(format, field);
    setDrafts((was) => {
      const next = holds(field, draft) ? without(was, key) : { ...was, [key]: draft };
      // An unsaved rule of signs or of two columns follows the sum: onto its new columns, or away with them.
      const rule = `${format.id}:direction`;
      const chosen = next[rule];
      if (field.field !== "amount" || !chosen || "ask" in chosen) return next;
      const kind = (chosen.value as Direction).rule;
      if (kind === "type") return next;
      const sum = sumOf(format, next);
      if (sum?.value !== (kind === "columns" ? "debit-credit" : "single")) return without(next, rule);
      const followed = { ...chosen, columns: [...sum.columns] };
      const direction = format.fields.find((f) => f.field === "direction")!;
      return holds(direction, followed) ? without(next, rule) : { ...next, [rule]: followed };
    });
    setNotice(null);
    close(key);
  };

  /** One request per field, each naming the version the one before it answered. A refusal keeps what is left. */
  const save = async () => {
    setBusy(true);
    setNotice(null);
    const done: Change[] = [];
    let result: Notice = "saved";
    const next = [...formats];
    for (const [key, draft] of Object.entries(drafts)) {
      const [formatId, field] = key.split(":") as [string, Field["field"]];
      const at = next.findIndex((f) => f.id === formatId);
      if (at < 0) continue;
      const expectedVersion = next[at]!.version;
      const o = await outcome(
        api.PUT("/v1/import/accounts/{accountId}/formats/{formatId}/fields/{field}", {
          params: { path: { accountId, formatId, field } },
          body:
            "ask" in draft
              ? { expectedVersion, undistinguished: true as const }
              : { expectedVersion, value: draft.value, columns: draft.columns },
        }),
      );
      if (!o.ok) {
        const code = o.kind === "problem" ? o.problem.code : null;
        result = code === "TEMPLATE_CHANGED" || code === "NOT_FOUND" ? "changed" : "failed";
        break;
      }
      next[at] = o.data;
      done.push({ formatId, field, version: o.data.version });
      setDrafts((was) => without(was, key));
    }
    setLoad({ kind: "ready", formats: next, canWrite });
    // Read again: what the memory says now is shown beside what the person chose; nothing is sent again by itself.
    if (result === "changed") await read();
    if (result === "failed") {
      // The answer may be lost: a choice the memory already holds is saved.
      const there = (await read("keep")) ?? [];
      const sent = new Set(done.map((c) => `${c.formatId}:${c.field}`));
      const rest = Object.entries(drafts).filter(([key]) => !sent.has(key));
      const held = Object.entries(movedDrafts(next, there, Object.fromEntries(rest))).filter(
        ([key, draft]) => {
          const format = there.find((f) => key.startsWith(f.id))!;
          const field = format.fields.find((f) => keyOf(format, f) === key)!;
          if (!holds(field, draft)) return false;
          done.push({ formatId: format.id, field: field.field, version: format.version });
          setDrafts((was) => without(was, key));
          return true;
        },
      );
      if (held.length === rest.length) result = "saved";
    }
    if (done.length > 0) setChanges((was) => [...was, ...done]);
    // «removed», told by the read above, outlives the answer of the save.
    setNotice((was) => (was === "removed" ? was : result));
    setBusy(false);
  };

  const confirm = async () => {
    if (!asking) return;
    setBusy(true);
    setAskFailed(false);
    setNotice(null);
    const o = await outcome(
      asking.kind === "erase"
        ? api.DELETE("/v1/import/accounts/{accountId}/formats", { params: { path: { accountId } } })
        : api.DELETE("/v1/import/accounts/{accountId}/formats/{formatId}", {
            params: { path: { accountId, formatId: asking.format.id } },
          }),
    );
    const isGone = (f: Format) => asking.kind === "erase" || f.id === asking.format.id;
    const gone = formats.filter(isGone).map((f) => f.id);
    if (o.ok) setLoad({ kind: "ready", formats: formats.filter((f) => !isGone(f)), canWrite });
    else {
      // The answer may be lost, or the format deleted elsewhere: the screen shows what the server has.
      const there = await read("keep");
      if (!there || there.some(isGone)) {
        setBusy(false);
        return setAskFailed(true);
      }
    }
    setBusy(false);
    setDrafts((was) =>
      Object.fromEntries(Object.entries(was).filter(([k]) => !gone.includes(k.split(":")[0]!))),
    );
    if (asking.kind === "erase") setChanges([]);
    setNotice(asking.kind === "erase" ? "wiped" : "deleted");
    setAsking(null);
    setTimeout(() => heading.current?.focus(), 0);
  };

  const under = data
    ? [
        data.name,
        data.number ? maskedNumber(data.number.last4) : null,
        data.currencies.map((c) => c.currency).join(", "),
      ]
        .filter(Boolean)
        .join(" · ")
    : null;

  return (
    <AppLayout sectionId="money" pageId={ACCOUNTS.id}>
      <div className="imp">
        <Crumbs
          trail={[{ label: data?.name ?? t("accountMemory.crumb"), href: hrefFor(accountPath(accountId)) }]}
          current={title}
        />
        <h1 ref={heading} tabIndex={-1}>
          {title}
        </h1>
        {under ? <p className="imp-note">{under}</p> : null}
        {notice ? (
          <Banner
            tone={TONES[notice]}
            title={t(`accountMemory.${notice}.title` as MessageKey)}
            text={t(`accountMemory.${notice}.text` as MessageKey)}
          />
        ) : null}
        {load.kind === "loading" ? (
          <div className="ws-card" aria-busy="true">
            <Skeleton variant="text" lines={5} />
          </div>
        ) : load.kind === "error" ? (
          <Banner
            tone="error"
            title={t("accounts.error.title")}
            text={[
              t("accountMemory.error"),
              load.supportId ? t("accounts.error.code", { code: load.supportId }) : "",
            ]
              .join(" ")
              .trim()}
            action={{
              label: t("accounts.error.retry"),
              onAction: () => {
                setLoad({ kind: "loading" });
                void read();
              },
            }}
          />
        ) : formats.length === 0 ? (
          notice ? null : (
            <div className="ws-card">
              <EmptyState
                icon="upload"
                title={t("accountMemory.empty")}
                text={t("accountMemory.emptyBody")}
                primary={{ label: t("action.importStatement"), href: hrefFor(IMPORT_WIZARD_PATH) }}
              />
            </div>
          )
        ) : (
          formats.map((format) => (
            <section key={format.id} className="ws-card imp-q" aria-labelledby={`acm-${format.id}`}>
              <h2 id={`acm-${format.id}`} className="acm-title">
                {t("accountMemory.format", { number: String(format.number) })}
              </h2>
              <p className="imp-note">
                {t("accountMemory.confirmed", {
                  date: formatDate(locale, format.confirmedAt.slice(0, 10)),
                  count: String(format.columns.length),
                })}
              </p>
              <p className="imp-q-text">{t("accountMemory.intro")}</p>
              <ul className="acm-list">
                {format.fields.map((field) => {
                  const key = keyOf(format, field);
                  const draft = drafts[key];
                  const name = fieldName(t, field.field);
                  const text = (value: unknown, columns: readonly number[]) =>
                    valueText(t, format, field.field, value, columns);
                  const before = field.undistinguished
                    ? t("accountMemory.undistinguished")
                    : text(field.value, field.columns);
                  const after = !draft
                    ? null
                    : "ask" in draft
                      ? t("accountMemory.undistinguished")
                      : text(draft.value, draft.columns);
                  const standsOn = draft && "columns" in draft ? draft.columns : field.columns;
                  const from = [
                    field.field === "primaryDate" || field.field === "roles" || standsOn.length === 0
                      ? null
                      : standsOn.map((c) => columnName(t, format, c)).join(", "),
                    draft
                      ? t("accountMemory.changing")
                      : field.ground === "proof"
                        ? t("accountMemory.fromFile")
                        : field.ground === "person"
                          ? t("accountMemory.fromYou")
                          : null,
                  ].filter(Boolean);
                  return (
                    <li key={field.field} className="ws-divided-item">
                      <span className="acm-main">
                        <span className="imp-note">{name}</span>
                        <strong>
                          {after === null ? before : <ChangedValue before={before} after={after} />}
                        </strong>
                        {from.length > 0 ? <span className="imp-note">{from.join(" · ")}</span> : null}
                      </span>
                      {!canWrite ? null : open === key ? (
                        <FieldEditor
                          key={format.version}
                          format={format}
                          field={field}
                          draft={draft}
                          sum={sumOf(format, drafts)}
                          sumDrafted={`${format.id}:amount` in drafts}
                          onDone={(d) => choose(format, field, d)}
                          onClose={() => close(key)}
                        />
                      ) : (
                        <Button
                          label={t("accountMemory.change")}
                          ariaLabel={`${t("accountMemory.change")}: ${name}, ${t("accountMemory.format", { number: String(format.number) })}`}
                          data-change={key}
                          disabled={busy}
                          onClick={() => {
                            setOpen(key);
                            focus.current = ".acm-wide select, .acm-wide input, .acm-wide button";
                          }}
                        />
                      )}
                    </li>
                  );
                })}
              </ul>
              {canWrite ? (
                <div className="imp-q-foot">
                  <Button
                    label={t("accountMemory.delete")}
                    ariaLabel={`${t("accountMemory.delete")} ${format.number}`}
                    disabled={busy}
                    onClick={() => {
                      setAskFailed(false);
                      setAsking({ kind: "delete", format });
                    }}
                  />
                </div>
              ) : null}
            </section>
          ))
        )}
        {changes.length > 0 ? <AffectedImports accountId={accountId} changes={changes} /> : null}
        {canWrite && formats.length > 0 ? (
          <>
            <div className="imp-q-foot">
              <Button
                label={t("accountMemory.erase")}
                disabled={busy}
                onClick={() => {
                  setAskFailed(false);
                  setAsking({ kind: "erase" });
                }}
              />
            </div>
            <WizardBar
              status={
                changed
                  ? t("accountMemory.status.changes", { count: String(changed) })
                  : t("accountMemory.status.none")
              }
              primary={{
                label: t("accountMemory.save"),
                disabled: changed === 0 || editing !== null,
                reason:
                  editing !== null
                    ? t("accountMemory.save.openReason")
                    : changed === 0
                      ? t("accountMemory.save.reason")
                      : undefined,
                loading: busy && asking === null,
                onClick: () => void save(),
              }}
            />
          </>
        ) : null}
      </div>
      <ConfirmDialog
        open={asking !== null}
        onClose={() => setAsking(null)}
        title={
          asking?.kind === "delete"
            ? t("accountMemory.delete.title", { number: String(asking.format.number) })
            : t("accountMemory.erase.title")
        }
        text={t(asking?.kind === "delete" ? "accountMemory.delete.text" : "accountMemory.erase.text")}
        closeLabel={t("shell.close")}
        cancelLabel={t("accountMemory.cancel")}
        confirmLabel={t(
          asking?.kind === "delete" ? "accountMemory.delete.confirm" : "accountMemory.erase.confirm",
        )}
        busy={busy}
        error={askFailed ? t("accountMemory.delete.failed") : undefined}
        onConfirm={() => void confirm()}
      />
    </AppLayout>
  );
}
