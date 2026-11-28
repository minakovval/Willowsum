import { useState } from "react";
import { useT } from "@willowsum/i18n";
import { ToastStack, type ToastTone } from "@willowsum/ui";

/**
 * The Toast of the review queue (BUD-12@PoC FR 6) in the design-system gallery: each tone on a synthetic message,
 * at most one error and one success or information (CMP-20@PoC), with and without «Відмінити».
 */
const CASES: readonly { id: string; tone: ToastTone; undo: boolean }[] = [
  { id: "undo", tone: "success", undo: true },
  { id: "info", tone: "info", undo: false },
  { id: "error", tone: "error", undo: false },
];

export function ToastDemo() {
  const t = useT();
  const [shown, setShown] = useState<readonly { key: number; id: string }[]>([]);
  const drop = (key: number) => setShown((list) => list.filter((e) => e.key !== key));
  return (
    <div className="gallery-toast">
      <p className="ws-muted">{t("gallery.toast.intro")}</p>
      <div className="app-page-actions">
        {CASES.map((c) => (
          <button
            key={c.id}
            type="button"
            className="ws-button"
            data-toast={c.id}
            onClick={() => setShown((list) => [...list, { key: (list.at(-1)?.key ?? 0) + 1, id: c.id }])}
          >
            {t(`gallery.toast.show.${c.id}` as "gallery.toast.show.undo")}
          </button>
        ))}
      </div>
      <ToastStack
        toasts={shown.flatMap(({ key, id }) => {
          const c = CASES.find((x) => x.id === id);
          if (!c) return [];
          return [
            {
              id: String(key),
              tone: c.tone,
              text: t(`gallery.toast.text.${c.id}` as "gallery.toast.text.undo"),
              closeLabel: t("shell.close"),
              onDismiss: () => drop(key),
              action: c.undo ? { label: t("review.undo"), onAction: () => drop(key) } : undefined,
            },
          ];
        })}
      />
    </div>
  );
}
