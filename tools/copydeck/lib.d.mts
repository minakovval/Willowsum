// Types of lib.mjs.
type Catalogue = Readonly<Record<string, string>>;
type Texts = { uk: string; en: string };
export declare function buildRows(
  uk: Catalogue,
  en: Catalogue,
): (Texts & { group: string; name: string; key: string })[];
export declare function problems(uk: Catalogue, en: Catalogue): string[];
export declare function changes(
  before: { uk: Catalogue; en: Catalogue },
  after: { uk: Catalogue; en: Catalogue },
): { kind: "added" | "changed" | "removed"; name: string; key: string; old?: Texts; new?: Texts }[];
