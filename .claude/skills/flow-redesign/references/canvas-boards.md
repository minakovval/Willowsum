# Canvas boards: mechanics

**Створено:** 2026-12-11

Read before you create or change boards on a Design canvas artifact. The artifact tools (`mcp__claude-artifacts__*`)
describe themselves; this page holds what they do not say and what cost rounds in the first-import session.

## Files

- Boards go on the page «Пропозиції» of the main canvas (canvas process rule 8; the canvas link is in
  `docs/design/ARTIFACTS.md`). Only if the owner asked for a separate canvas: `list_types`, then `create_from_type` with
  the Design type, then copy `project/ds/<namespace>/tokens.json` from the main canvas (`read_file` + `publish_files`).
  A new board starts as a copy of an existing board of the same kind (`read_file`), so its helmet styles and script
  block are right.
- A canvas is an artifact made from the Design type. Its own files are `project/canvas.json` and one
  `project/<Board>.dc.html` per board, plus `project/ds/<namespace>/tokens.json`. The type's files (`SKILL.md`,
  `artifact-type/*`) are read-only; read the type's `SKILL.md` once before the first change.
- `canvas.json`: `boards` (per file: `x`, `y`, `w`, `h`, `title`, `is_interactive`), `order` (board order), `notes`
  (sticky notes: `x`, `y`, `w`, `fill`, `size`, `text`; titles of rows use `kind: "title1"`). Rows of boards are 1280 px
  wide with a 80 px gap (x = 0, 1360, 2720 …).
- A board file: `<helmet>` with `<style>`, the markup inside `<x-dc>`, and a `data-dc-script` block with
  `{"$preview":{"width":1280,"height":H}}` and a small `Component` class for interactive state.

## Working copy and publishing

1. Keep a working copy of every board you change in the session scratchpad (`live/`). Before changing a board, make a
   backup copy next to it (`<Board>.v-<label>.html`): owner reversals («ні, поверни») are common.
2. Before each publish, `list_files` and compare the sha256 of the files you will send with your copies. A version you
   did not make may have appeared (the owner edits too). Re-read any file that differs before you overwrite it.
3. Board files: `publish_files` with `mode: "patch"`, `as: "project/<Board>.dc.html"`, `base_version` = live version.
   A board not chosen is archived, not deleted (canvas process rule 9): «Архів · замінено на <board>» in its `title`,
   moved to the end of its row. Only on the owner's explicit word: `remove: ["project/<Board>.dc.html"]` **and** remove
   it from `boards` and `order` in `canvas.json`; note the deletion in the snapshot README.
4. `canvas.json`: only `edit_version` with `path: "project/canvas.json"` against the live version. Never publish a
   local copy of it — it would undo the owner's moves and notes. After an edit, any local copy is stale.
5. When a board's content height changes, update its `h` in `canvas.json` in the same round.

## Layout pitfalls

- **The canvas runtime ignores `<colgroup>` / `<col>` widths.** With `table-layout: fixed` the columns then split
  evenly on claude.ai while your local render looks right. Put widths on the cells of the first row; when the first
  visible row has `colspan`, add a zero-height sizing row (`<tr class="sz">` of empty `th` with widths) as the first
  row of `thead`.
- Class names collide with the board's own CSS (a new `.grp` broke an existing grid). Prefix new classes or check with
  `grep` first.
- Frame height: content must fit without inner scroll. The render check prints the content height; inner scroll areas
  are checked by comparing `scrollHeight` and `clientHeight` of the scrolling element.
- When the owner's screenshot differs from your render, ask for it early: the difference is usually the runtime.

## Checks before every publish

```bash
node .claude/skills/flow-redesign/scripts/check-boards.cjs <dir> <out> <Board.dc.html>
```

```bash
python3 .claude/skills/flow-redesign/scripts/lint-texts.py <dir>/<Board.dc.html>
```

The render check needs Playwright: it looks in `PW_HOME`, the current folder, the main checkout's `node_modules` and
`/opt/node-tools`; in a fresh worktree install dependencies first or set `PW_HOME`. It prints per board `h=` (for an
interactive board, the height with every branch shown; compare with `canvas.json` by eye) and the overflowing elements,
writes a full-page screenshot, and exits 1 when something overflows. Look at the screenshot too: fonts load from the
system, so widths may differ slightly from claude.ai.

The text lint catches only the rules it lists (date without year or without «р.», hyphen or dash as minus, currency
before the number, missing space, currency codes); it exits 1 on a finding. `issues: 0` does not mean the board meets
DS-04. Neither check catches a wrong component: compare with the component requirement yourself.

## Components on boards

Write each component once per session as a CSS snippet taken from its requirement (sizes, tokens, states) and reuse it
on every board. Read the values from the requirement and `/gallery/` at the start of the session; do not carry values
from an earlier session (they change: row heights, tile sizes). In the first-import session a checkbox drawn three ways
(text «✓», SVG, borderless) cost two rounds.
