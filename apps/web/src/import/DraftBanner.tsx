import { useEffect, useState } from "react";
import { useI18n, formatDate, formatDateTime, type MessageKey } from "@willowsum/i18n";
import { Banner } from "@willowsum/ui";
import { useAuthApi } from "../auth/api.ts";
import { hrefFor } from "../routing/useHashPath.ts";
import { spaceToday } from "../space/today.tsx";
import { loadBatch } from "./api.ts";
import { CancelDraft, type DraftGone } from "./CancelDraft.tsx";
import { draftPath, openDraft, savedStep, type Draft } from "./draft.ts";

const STEP_LABEL = {
  files: "import.step.files",
  accounts: "import.step.accounts",
  categories: "import.step.categories",
  review: "import.step.review",
  result: "import.step.result",
} as const satisfies Record<string, MessageKey>;

/**
 * IMP-01@main-flows FR 9, IMP-08@main-flows FR 23, UX-09@main-flows AC1 (canvas «Незавершений імпорт», CMP-19 tone
 * `info`): «Незавершений імпорт · крок «…»» with the action «Продовжити імпорт», which opens the draft on the step it
 * was left on and starts its 30 days again. In the last 3 days the banner says the day it is deleted. The quiet
 * «Скасувати імпорт» (IMP-01@main-flows FR 7) stands under the text: CMP-19 has one action slot.
 */
export function DraftBanner({ draft, onGone }: { draft: Draft; onGone: (how: DraftGone) => void }) {
  const { t, locale } = useI18n();
  const api = useAuthApi();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const step = savedStep(draft.batch.id, draft.step);
  const saved = formatDateTime(locale, draft.batch.lastActionAt, zone);
  const warn = draft.warnsOfDeletion
    ? ` ${t("import.draft.warn", { date: formatDate(locale, spaceToday(zone, new Date(draft.deleteAt))) })}`
    : "";
  const firstFile = useFirstFile(draft.batch.id);
  const accepted = draft.batch.files.accepted;
  const rest = accepted - 1;
  const form = new Intl.PluralRules(locale === "uk" ? "uk-UA" : "en-GB").select(rest);
  // Board «Незавершений імпорт»: «finances-2023-2025.xlsx і ще 2 файли»; until the first name is read, the number of files.
  const files =
    firstFile === null
      ? t("import.draft.files", { count: accepted })
      : rest > 0
        ? t(
            `import.draft.more.${form === "one" || form === "few" || form === "many" ? form : "other"}` as MessageKey,
            {
              name: firstFile,
              count: rest,
            },
          )
        : firstFile;
  const open = () => {
    setBusy(true);
    setFailed(false);
    void (async () => {
      const o = await openDraft(api);
      if (o.ok) {
        window.location.assign(hrefFor(draftPath(o.data.draft.batch.id, o.data.draft.step)));
        return;
      }
      setBusy(false);
      setFailed(true);
    })();
  };
  return (
    <Banner
      tone="info"
      title={t("import.draft.title", { step: t(STEP_LABEL[step]) })}
      text={`${t("import.draft.text", { files, saved })}${warn}`}
      action={{ label: t("import.draft.continue"), onAction: open, loading: busy }}
    >
      {failed ? (
        <p role="alert" className="ws-muted">
          {t("import.draft.error")}
        </p>
      ) : null}
      <CancelDraft batchId={draft.batch.id} files={files} onGone={onGone} />
    </Banner>
  );
}

/** The name of the draft's first accepted file (the draft reply has only the counts); `null` while unknown or when the read fails. */
function useFirstFile(batchId: string): string | null {
  const api = useAuthApi();
  const [name, setName] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    void (async () => {
      const o = await loadBatch(api, batchId);
      if (!live || !o.ok) return;
      const first = o.data.fileList
        .filter((f) => f.status === "accepted")
        .sort((a, b) => a.position - b.position)[0];
      setName(first?.fileName ?? null);
    })();
    return () => {
      live = false;
    };
  }, [api, batchId]);
  return name;
}
