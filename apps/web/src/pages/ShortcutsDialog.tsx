import { useT } from "@willowsum/i18n";
import { Dialog } from "@willowsum/ui";
import { SHORTCUTS } from "../routing/shortcuts.ts";

/**
 * DS-01@PoC FR 11: «?» lists the keyboard shortcuts — built from the registry that handles the keys, so the list and
 * the keys never differ. One row per shortcut: the keys, then what they do. Esc, «✕» and «Закрити» close it.
 */
export function ShortcutsDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const t = useT();
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={t("shortcuts.title")}
      text={t("shortcuts.text")}
      align="start"
      closeLabel={t("shell.close")}
      actions={[{ label: t("shell.close"), onClick: onClose, variant: "secondary" }]}
    >
      <table className="app-shortcuts" aria-label={t("shortcuts.title")}>
        <tbody>
          {SHORTCUTS.map((s) => (
            <tr key={s.codes.join(" ")}>
              <th scope="row" className="app-shortcuts__keys">
                {s.keys.map((k, i) => (
                  <kbd key={i}>{k}</kbd>
                ))}
              </th>
              <td>{s.action.kind === "go" ? t(s.label, { page: t(s.action.page) }) : t(s.label)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </Dialog>
  );
}
