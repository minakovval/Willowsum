# Requirement sources, views and changes

**Створено:** 2026-11-13 · **Оновлено:** 2026-12-23

Read when you read, change or move requirement text, or need the exact source and view rules.

Each migrated requirement has **one source file** (`bud/BUD-16.md`): the card part, then `## Джерело зрізів` and the
text of every release, each release-specific line tagged with its releases (`[PoC]`, `[PoC v2]`, `[PoC–MVP]`,
`[лише PoC]`). Its **release views** (`bud/BUD-16.poc.md`, …; ID `BUD-16@PoC`, also called slices) are generated from
it. To build a release, read only the views of that release (and the latest earlier view of each requirement that has
none in it). Links to other requirements, screens, П-rules, use cases, modules and tests live only in the fixed
«Зв'язки» header; IDs are allowed there and nowhere else in the text. Requirements not migrated yet (JRN-00, JRN-08,
SCR-01, SCR-02) keep the old one-file format. Format, tags and commands: `docs/requirements/README.md`, «Source and
generated release views».

Write short and unambiguous; shorten an old requirement only when you change its topic, and keep every criterion:
`docs/requirements/STANDARD.md`, «Як писати коротко».

Scope the owner removes from PoC moves to PoC v2 unless the owner names another release:
`node tools/req-check/index.mjs --move <ID> --items FR4,AC5 --to "PoC v2"` changes the items' tags in the source and
regenerates the views. Rewording is a plain edit of the source. After any change, in the same PR and in this order:

- `node tools/req-check/index.mjs --views` (0 errors; commit the regenerated views);
- `node tools/req-check/index.mjs --check-mentions` (no test names an item its view does not have) and
  `node --test tools/req-check`.

The traceability files and the req-check report are not committed: CI generates them on every PR. Full procedure:
skill `change-requirement`.
