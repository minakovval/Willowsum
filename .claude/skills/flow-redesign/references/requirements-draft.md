# Requirements draft and impact analysis

**Створено:** 2026-12-11

Read when you write the requirements draft or the impact table.

The design session prepares the texts; it does not edit `docs/requirements/`. The executor the lead assigns carries
them in with `change-requirement`. Example of a finished draft:
`design/canvas-proposals/2026-12-11/requirements-draft.md` (in PR #1480; on `main` once that PR is merged).

## File

`design/canvas-proposals/<date>/requirements-draft.md`, in Ukrainian, sections in this order:

1. **Header** — source canvas and version, that requirements are not changed yet and who carries them in.
2. **§0 Release and decisions** — target release; a table of the owner's answers «# · Питання · Рішення · Наслідок для
   текстів». Link the decision-log entry.
3. **§1… Texts**, one section per requirement (CMP-26, CMP-70, SCR-02 …), one subsection per decision:
   - **Куди** — requirement and section («CMP-26 «Стани»»).
   - **Зараз** — a short quote of the current text, or «немає».
   - **Має бути** — the new text as a quote block, in the requirement's own style: release tag, tokens with hex, sizes,
     states, keyboard and screen reader, what is absent.
   - **Критерії приймання** — Given / When / Then with concrete synthetic data.
   - **Звідки** — the board or card and the date of the decision.
   - Tests the change touches (from the requirement's «Перевіряється»).
4. **Impact on existing requirements** — §5 below.
5. **Open questions** with a recommendation each. No text is written for an unanswered question.

Run the text lint on the draft (`lint-texts.py` works on markdown too).

## Impact analysis

Start early (skill §1.4: `node tools/req-check/index.mjs --impact <target>` for each requirement and screen of the
map) and finish when the texts are written. The sweep must cover every module, not only the one
the flow lives in: in the first-import session the largest conflicts were outside `imp/` (BUD-21 said the history
file creates no transactions; FIN-01 sent the first account into budget creation; UX-09 blocked exit with a dialog).

1. Give one subagent per area (the flow's own module; everything else) the flow summary, the decided texts and the
   action definitions below. Ask for one row per affected FR / AC / state, with a ≤ 15-word quote, and for the tests.
2. Spot-check the strongest claims yourself with `grep` before writing them down.
3. Merge into tables by area. Row: **Вимога і пункт · Зараз · Новий флоу · Дія**. Actions:
   - **переробити** — the item stays; its text changes in the new release slice;
   - **прибрати** — the item is not in the new slice;
   - **відмінити** — a planned later item the new flow makes unnecessary;
   - **переглянути** — possibly affected; say what to check.
4. Add the tests the new slice touches, and the questions the sweep opened, each with a recommendation.
5. Write the text for every «переробити» row and close every «переглянути» row («змін не треба, бо…» or a text); a
   list of actions alone is not a draft. Subagents can write texts per area; check their quotes against the sources.
6. Give the whole draft to an independent reviewer (another model) before the hand-over.
7. Flag every item that reverses an earlier owner decision (with its date); the owner confirms it explicitly.
