# Rule gaps board

**Створено:** 2026-12-11

Read when you build the rule gaps board or record a decision on one of its cards.

A prototype uses patterns that no CMP/SCR/DS rule covers yet. Without a rule they get built three different ways. The
rule gaps board makes the owner decide each one while the context is fresh.

## Board

- Title «Прогалини в правилах: N прикладів для рішення», non-interactive, beside the flow boards. Intro line: what the
  board is and how to answer («додати», «ні», «переробити» in a comment on the card).
- One card per pattern, numbered. Card parts, in order:
  1. **Title** — the pattern in a few words («Питання під рядком»).
  2. **Де:** — the kind of screen where it applies, general («таблиці, де вибір у рядку можна зробити сталим»), then the
     boards where it is used.
  3. **Example** — a small live piece drawn with the real components (a row, a tile), not a screenshot.
  4. **Пропозиція правила.** — the target requirement and the rule, generalized: when it applies, structure, sizes and
     tokens, states, what it does not have, how it relates to neighbouring rules. No product names in the rule itself;
     names belong to the example.
  5. **Доступність** — keyboard order, focus, what a screen reader says.
  6. **Decision line** — added after the owner answers: «✓ Рішення: додати в правила (<ID>), <date>» or «✕ Рішення: ні —
     …». Exceptions the owner granted are written into it.

## Finding gaps

For every board, list the patterns that are not plain use of an existing component and check each against the
requirements (`grep` the component IDs and the pattern words in `docs/requirements/cmp`, `scr`, `ds`). A pattern is a
gap when no rule says how it looks or behaves, or when a rule says something else (then the card says which rule and
what it says now).

## Rules about the rules

- Generalize. «Rozetka: Дім › Побут завжди?» is an example; «якщо вибір у рядку можна зробити сталим, під рядком
  відкривається питання…» is a rule. The owner rejected example-shaped cards twice.
- A card does not set the look of a component it uses (the checkbox look is CMP-04's). It may say «вигляд — CMP-04».
- When a card conflicts with an existing rule (CMP-73 puts the selection bar above the table), the card names the
  conflict and the options; the owner chooses.
- A rejected card stays on the board with «✕ Рішення: ні — …»; it is removed only on the owner's word, and then the
  board title is renumbered.
- The decided cards are the input for the requirements draft; every decision line names its target requirement.
