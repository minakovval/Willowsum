import type { MouseEvent } from "react";
import { useT, type MessageKey } from "@willowsum/i18n";
import { ShellHeader } from "@willowsum/ui";
import { GALLERY_TOKENS_PATH, type SectionId } from "../routing/routes.ts";
import { hrefFor } from "../routing/useHashPath.ts";
import { shellContent } from "./shellContent.ts";

const SAMPLES: readonly {
  id: string;
  label: MessageKey;
  section: SectionId;
  page: string;
  userName: string | null;
  scrolled?: boolean;
}[] = [
  { id: "pages", label: "gallery.shell.pages", section: "money", page: "transactions", userName: "Олена" },
  { id: "noRow", label: "gallery.shell.noRow", section: "home", page: "home", userName: "Олена" },
  { id: "noName", label: "gallery.shell.noName", section: "money", page: "accounts", userName: null },
  {
    id: "scrolled",
    label: "gallery.shell.scrolled",
    section: "money",
    page: "transactions",
    userName: "Олена",
    scrolled: true,
  },
];

/** No link of a sample leaves the gallery, also where the page is framed (the live design system). */
const stay = (e: MouseEvent) => {
  if ((e.target as Element).closest("a")) e.preventDefault();
};
const nothing = () => undefined;

/**
 * CMP-69@ds, UX-09@ds: the real header of the app on synthetic values, one sample per state. Its items are those of the
 * app (`shellContent`); here they lead to the gallery itself and do nothing: no sign-out, no «Нова транзакція», no API.
 */
export function ShellDemo() {
  const t = useT();
  return (
    <>
      {SAMPLES.map((s) => {
        const name = t(s.label);
        return (
          <figure key={s.id} className="gallery-shell" data-case={`shell-${s.id}`} onClickCapture={stay}>
            <figcaption className="ws-muted ws-text-label">{name}</figcaption>
            <ShellHeader
              {...shellContent(t, {
                href: () => hrefFor(GALLERY_TOKENS_PATH),
                reviewCount: 3,
                userName: s.userName,
                spaceName: "Дім",
                onAddTransaction: nothing,
                onSignOut: nothing,
              })}
              currentSectionId={s.section}
              currentPageId={s.page}
              scrolled={s.scrolled ?? false}
              copy={{ id: s.id, name }}
            />
          </figure>
        );
      })}
    </>
  );
}
