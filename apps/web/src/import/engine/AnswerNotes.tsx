import { useCallback, useState } from "react";
import { useI18n, type MessageKey } from "@willowsum/i18n";
import { Banner } from "@willowsum/ui";
import type { Failure } from "../useReviewStep.ts";
import type { DecisionInput } from "../reviewApi.ts";
import type { Answered, Answers } from "./readingApi.ts";

/** What an answer (or another currency of an account) says it made the person do again. */
export interface Undone {
  readonly reopened?: Answered["reopened"];
  readonly decisionsLost?: Answered["decisionsLost"];
}

/** The losses of two answers of one file, by kind. */
function added(before: Answered["decisionsLost"], now: Answered["decisionsLost"]): Answered["decisionsLost"] {
  const all = new Map(before.map((l) => [l.kind, l]));
  for (const l of now) {
    const old = all.get(l.kind);
    const accounts = new Map([...(old?.accounts ?? []), ...l.accounts].map((a) => [a.name, a]));
    all.set(l.kind, { ...l, count: (old?.count ?? 0) + l.count, accounts: [...accounts.values()] });
  }
  return [...all.values()];
}

/** ENG-08@engine FR 7: what the answers of the step dropped, by file, until the person has done it again. */
export function useAnswerNotes() {
  const [lost, setLost] = useState<ReadonlyMap<string, Answered["decisionsLost"]>>(new Map());
  // Files whose typed sums no longer hold; the server gives no count of them.
  const [sumsDropped, setSumsDropped] = useState<ReadonlySet<string>>(new Set());

  const answered = useCallback((fileId: string, data: Undone, set: Answers = {}) => {
    // What an earlier answer dropped stays named: a later one that drops nothing says nothing about it.
    setLost((m) => new Map(m).set(fileId, added(m.get(fileId) ?? [], data.decisionsLost ?? [])));
    const dropped = (data.reopened ?? []).some((r) => r.field === "debited");
    const typed = Object.values(set.tables ?? {}).some((x) => (x.debited?.length ?? 0) > 0);
    if (dropped || typed)
      setSumsDropped((s) => {
        const next = new Set(s);
        if (dropped) next.add(fileId);
        else next.delete(fileId);
        return next;
      });
  }, []);

  /** Choices made again leave the note; the others of the file, of another kind, stay named in it. */
  const chosenAgain = useCallback((made: readonly DecisionInput[]) => {
    const again = (fileId: string, kind: string) =>
      made.filter((d) => d.kind === kind && "fileId" in d && d.fileId === fileId).length;
    setLost(
      (m) =>
        new Map(
          [...m].map(([id, all]) => [
            id,
            all.map((l) => ({ ...l, count: l.count - again(id, l.kind) })).filter((l) => l.count > 0),
          ]),
        ),
    );
  }, []);

  return { lost, sumsDropped, answered, chosenAgain };
}

/** An answer the server did not take; «Повторити» is offered only where another try can be taken. */
export function AnswerFailed({ failure, onRetry }: { failure: Failure; onRetry: (() => void) | undefined }) {
  const { t } = useI18n();
  // ENG-08@engine FR 7: the answer would leave the file with no operation: the same one is refused again.
  if (failure.rejection === "NO_TRANSACTIONS")
    return (
      <Banner
        tone="error"
        title={t("importCard.nothingLeft.title")}
        text={t("importCard.nothingLeft.text")}
      />
    );
  return (
    <Banner
      tone="error"
      title={t(failure.network ? "importCard.failed.network" : "importCard.failed.server")}
      text={failure.supportId ? t("importCard.failed.code", { code: failure.supportId }) : undefined}
      action={onRetry ? { label: t("importCard.retry"), onAction: onRetry } : undefined}
    />
  );
}

export function AnswerNotes({ notes }: { notes: ReturnType<typeof useAnswerNotes> }) {
  const { t } = useI18n();
  return (
    <>
      {notes.sumsDropped.size > 0 ? (
        <Banner
          tone="warning"
          title={t("importCard.sumsDropped.title")}
          text={t("importCard.sumsDropped.text")}
        />
      ) : null}
      {[...notes.lost].map(([fileId, lost]) =>
        lost.length > 0 ? (
          <Banner
            key={fileId}
            tone="warning"
            title={t("reparse.lost.title", { count: String(lost.reduce((n, l) => n + l.count, 0)) })}
            text={lost
              .map((l) =>
                l.kind === "file-account" && l.accounts.length === 0
                  ? t("reparse.lost.file-account.own")
                  : t(`reparse.lost.${l.kind}` as MessageKey, {
                      count: String(l.count),
                      names: l.accounts.map((a) => a.name).join(", "),
                    }),
              )
              .join(" · ")}
          />
        ) : null,
      )}
    </>
  );
}
