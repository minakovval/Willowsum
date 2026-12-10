# Process: running the canvas and how it works with development

**Створено:** 2026-12-07 · **Оновлено:** 2026-12-07

Read when you change the canvas, build a screen from a board, review a PR that touches pages or boards, or publish to
the live canvas. Owner decision 2026-12-07: these are process rules, not a plan
([log](../../docs/decisions/log/2026-12-07-owner-ui-single-source.md)). They extend
[design before code](design-before-code.md) and the UI texts rules in `docs/design/ARTIFACTS.md` and do not replace
them. Why they are needed, with the numbers: `docs/process/canvas-and-development.md`. Scripts and checks named here
are built by release `ui-base` (rows R7–R15, `docs/plans/release-ui-base.md`). Until a script exists, do its step by
hand as each rule says.

## 1. One source per thing

1. Each thing has exactly one source. Every other copy is made by a script. Where a script cannot make the copy, there
   is no copy, only a link.

   | Thing | Source | Copies |
   | --- | --- | --- |
   | Look of a UI element | `packages/ui` component and its `/gallery/` entry | canvas library `design/canvas/ds/`, design-system artifact cards: generated |
   | Composition and layout of a screen | the screen board on the canvas | the page in code is built to it |
   | UI texts | the board's «Тексти» block | `uk.ts` equal word for word; `en.ts` translates `uk.ts` |
   | Behaviour, permissions, criteria | the requirement in `docs/requirements/` | the board shows, it does not specify |
   | Owner decisions | `docs/decisions/log/` | requirements and boards link to them |
   | Design principles in words | the «дизайн-система» Claude Docs document | principles and links to `/gallery/` only, no per-component description of looks |

2. Never edit a generated copy by hand. Change the source and regenerate. Until the generator exists (R8, R12), a
   change to a component's look is also drawn into the design-system card in the same PR, and the PR body says so.

## 2. Canvas structure

3. From R14 the canvas has these pages; until then the pages are those of `design/canvas/canvas.json`:
   - **«Бібліотека»** (`ds`): generated parts, one board per component with all its variants.
   - **One page per release**: screen boards, each with its «Тексти» board beside it.
   - **«Пропозиції»**: prototypes not yet approved. A batch of design changes is a group of boards on this page, with
     the batch number in the board titles. Do not start a separate canvas for a batch.
   - **«Архів»**: replaced boards, each with a link to its replacement. Boards are archived, never deleted.
4. Boards of a later release move to library parts when that release is prepared (`plan-release`), not before. From
   R14 they carry the note «за старими правилами» (planned; no board has it yet), and code is never built from them.

## 3. Board states

5. Every screen board has one state. It is recorded in `canvas.json` (`status` of the board entry) and in the board
   title. Until R14 adds the field, record it in a canvas note beside the board.

   | State | Meaning | Who moves it on |
   | --- | --- | --- |
   | Пропозиція | prototype on «Пропозиції», rules not approved | the owner approves or rejects |
   | Затверджено | rules in the decision log and requirements ([design before code](design-before-code.md) rule 4); board moved to its release page | the lead plans the PR |
   | У розробці | a PR builds it; the PR number is in the board note | the PR author |
   | Збудовано | PR merged; the page screenshot at 1280 px matches the board | the lead, after merge and a matching comparison |
   | Архів | replaced by another board | the lead |

6. Code is built only from boards in state «Затверджено» or later. Until R14 records states, a board named by the
   requirement or the card of a plan row of the current wave counts as «Затверджено»; a board of a release that
   `plan-release` has not prepared does not (rule 4).

## 4. Change flows

### 4.1. A rule for how an element looks

7. A new or changed element rule goes in this order:
   1. Prototype on «Пропозиції», composed from library parts, with the new look beside the old.
   2. Owner approval.
   3. Decision log entry, then `change-requirement` for the DS/CMP requirements.
   4. A PR that changes the component and `/gallery/` and regenerates the library and design-system cards.
   5. The lead publishes the library to the live canvas (§5).
   6. The prototype board goes to «Архів».

   Pages and boards are not edited one by one for an element rule.

### 4.2. A new screen or a change of what a screen shows

8. A new screen or a change of composition goes in this order:
   1. The board is composed from the library on «Пропозиції», with its «Тексти» block.
   2. After approval, it moves to its release page.
   3. The page is built from the components the board imports. What the library lacks becomes a component first
      (§4.1, steps 4–5).
9. The PR carries the screenshot of [screen-from-canvas](../skills/screen-from-canvas/SKILL.md) §6, taken against this
   board. Every difference is either fixed or listed in the PR body with its reason.

### 4.3. Development needs something the board does not have

10. **A missing state** (error, empty, loading): take the shared state from the library
    ([design before code](design-before-code.md) rule 11). The PR author adds it to the board in the `design/canvas/`
    snapshot in the same PR.
11. **A missing text** follows the UI texts rules in `docs/design/ARTIFACTS.md`: the author writes it and adds it to
    the «Тексти» block in the same PR.
12. **A layout that does not work** (does not fit, different amount of data): do not invent one. Ask the owner through
    the lead. The board stays «У розробці» until the question is closed.

### 4.4. Code and board differ

13. How the reviewer treats a difference between page and board is defined by [review-pr](../skills/review-pr/SKILL.md)
    §3 «UI screenshot»: a visible layout break blocks, any other difference is a non-blocking follow-up. Once the
    comparison script S1 exists, it runs in CI on PRs that touch pages.
14. A difference found later (by the owner or an audit) is a defect:
    - if the board is approved, fix the code;
    - if the owner prefers the look in code, change the board through §4.2.

## 5. Live canvas and snapshot

15. The library goes from the repository (generated) to the live canvas. Screen boards, «Тексти» blocks and proposals
    are edited in the live canvas or in the snapshot. Each change goes one way only and is carried over to the other
    side the same day.
16. **After an edit in the live canvas**, the agent with the Artifact tool, or the lead, opens a snapshot PR the same
    day:
    - read the changed files;
    - copy them under `design/canvas/`;
    - update the version in `docs/design/ARTIFACTS.md`.

    From R13, `tools/design/canvas-sync` lists the changed boards.
17. **After merging a PR that changed the snapshot** (library, a board state, a board or a text), the lead publishes
    the changed files to the live canvas:
    - read the live version first;
    - merge newer edits instead of overwriting them;
    - record the published version in `docs/design/ARTIFACTS.md`.

    Until `canvas-sync --publish-list` exists, the PR body lists the files to publish.
18. The weekly review checks that the live canvas version recorded in `docs/design/ARTIFACTS.md` matches the snapshot.
    A mismatch becomes a sync task.

## 6. Checks

19. These checks guard the rules. Each runs in CI once its row is built. Until then the reviewer checks by hand.

    | Check | Catches | Row |
    | --- | --- | --- |
    | Library drift | a component changed without regenerating the library and cards | R8, R12 |
    | Board linter | a board drawing its own markup for what the library has; a board without a state | R11, R14 |
    | Page vs board comparison | a page that differs from its board | S1 |
    | Texts | `uk.ts` differs from the chosen text in the «Тексти» block; a text in code with no row in the block | R15 |
    | Snapshot lag | the live canvas is newer than the snapshot, or the reverse | R13, weekly review |
    | UI guards | code bypassing components | R7 |

## 7. Who does what

20. Responsibilities:

    | Role | Responsible for |
    | --- | --- |
    | Owner | approves or rejects proposals; comments on the canvas; chooses between board and code when they differ |
    | Lead | moves boards between states; publishes to the live canvas and keeps the snapshot in step; prepares a release's boards in `plan-release` |
    | Design agent | composes proposals from the library; moves approved boards to the release page; moves later-release boards to the library |
    | PR author | builds from the board; adds missing states and texts to the snapshot; puts page and board screenshots in the PR |
    | Reviewer (from R11 in `review-pr`) | compares the page screenshot with the board; checks that no new element exists outside the library |
