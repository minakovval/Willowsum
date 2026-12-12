import { useState } from "react";
import { useI18n, formatDate, formatDateTime, type MessageKey } from "@willowsum/i18n";
import { Banner } from "@willowsum/ui";
import { useAuthApi } from "../auth/api.ts";
import { hrefFor } from "../routing/useHashPath.ts";
import { spaceToday } from "../space/today.tsx";
import { draftPath, openDraft, savedStep, type Draft } from "./draft.ts";

const STEP_LABEL = {
  files: "import.step.files",
  review: "import.step.review",
  result: "import.step.result",
} as const satisfies Record<string, MessageKey>;

/**
 * IMP-01@main-flows FR 9, IMP-08@main-flows FR 23, UX-09@main-flows AC1 (canvas «Незавершений імпорт», CMP-19 tone
 * `info`): «Незавершений імпорт · крок «…»» with the one action «Продовжити імпорт», which opens the draft on the step it
 * was left on and starts its 30 days again. In the last 3 days the banner says the day it is deleted.
 */
export function DraftBanner({ draft }: { draft: Draft }) {
  const { t, locale } = useI18n();
  const api = useAuthApi();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const step = savedStep(draft.batch.id);
  const saved = formatDateTime(locale, draft.batch.lastActionAt, zone);
  const warn = draft.warnsOfDeletion
    ? ` ${t("import.draft.warn", { date: formatDate(locale, spaceToday(zone, new Date(draft.deleteAt))) })}`
    : "";
  const open = () => {
    setBusy(true);
    setFailed(false);
    void (async () => {
      const o = await openDraft(api);
      if (o.ok) {
        window.location.assign(hrefFor(draftPath(o.data.draft.batch.id)));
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
      text={`${t("import.draft.text", { count: draft.batch.files.accepted, saved })}${warn}`}
      action={{ label: t("import.draft.continue"), onAction: open, loading: busy }}
    >
      {failed ? (
        <p role="alert" className="ws-muted">
          {t("import.draft.error")}
        </p>
      ) : null}
    </Banner>
  );
}
