# Console prototype v7: the question sits in the session conversation

v7 is v6 with one change: in a session pane, a Ticket's question or review is a block in the session transcript, not a card pinned above it. It answers the owner's feedback on v6 (Discord thread "pivot ui", message 1575161031209123991):

> question 이 그냥 세션 대화 안에 두면 안되나? central 에서. need you 나 dashboard 에서는 그냥 카드형식으로 주고

In English: can't the question just stay inside the session conversation, on central? On Needs you and the Dashboard, give it as a card.

Served at the root of the prototype folder (`/` redirects to `v7/`); `/v6/`, `/v5/`, `/v4/`, `/v3/`, `/v2/` and `/tile-board.html` stay as they were. ES modules, so it needs HTTP:

```
python3 -m http.server 8765 --directory .scratch/console/prototype
```

## What changed from v6

| | v6 | v7 |
| --- | --- | --- |
| A decision in a session pane (central, node, the Ticket view) | A full card pinned between the pane's bar and its transcript, never scrolled | A block in the transcript at its place in time: a question replaces the Executor's "Question" report row, a review replaces its "Review verdict" row. The context, the criteria, the choices, *Answer in words* and the reply box are inside the block. A Ticket that waits has done nothing since, so the block is normally the last one, where the transcript ends |
| A session pane scrolled up | The card stayed in view | A `needs you ↓` chip in the pane footer while the block's answers are out of view (`needs you ↑` if they are above); a click scrolls to the block and flashes it. A pane that follows the bottom keeps following it, so a question that arrives while you watch is in view |
| After answering, in the session | A one-line bar above the transcript (`✓ … · Undo ×`) | The block stays in the transcript, shrunk to the question (or the verdict's criteria) and `✓ You chose: … · 09:30 · Undo`. It is a transcript entry, so there is no `×`; the Executor's "The person answered" follows it. Undo works as in v6 and reopens the block in place |
| The Ticket view | The card on top of the view, above the panes | No card on top: the decision is inline in the view's session pane, scrolled into view when the view opens. Only when that session pane is closed (or on the phone, when another pane is in front) does the card come back on top |
| The Ticket's other panes on the same board (review, diff, terminal) | A one-line bar with the answers and `full card in session ↖` | Unchanged bar, now `answer in the session ↖`, which focuses the session and scrolls to the block. Without a session pane on the board, the v6 pinned card in the next pane (review, diff, …) still applies |
| Dashboard, Needs you board | Cards | Cards, unchanged. Answering a card closes the inline block, and answering inline closes the cards and Main's notice |
| Main chat | One-line notices, `Needs you (n)` links, Main's own answers as cards | Unchanged |

Everything else is v6: the header, the boards, the Dashboard, the Ticket view as a temporary tab, Alt+1…9 (now on the inline block of the Ticket in view), undo rules, the phone tabs.

## Try it

- `?at=30&pause=1` opens central at 09:30 with T-102's question and T-101's review inline at the bottom of their sessions. Scroll T-102's session up to see the chip.
- `&tv=T-101` opens T-101's Ticket view; `&board=dash` starts on the Dashboard; `&board=needs` on the Needs you board; `&view=phone` frames the phone.
- Keys and URL parameters are v6's (`` ` ?`` lists the keys).

## Screenshots

| File | Shows |
| --- | --- |
| `screens/01-central-inline-question.png` | central at 09:30: T-102's question and T-101's review inline at the bottom of their sessions; T-101's diff with the one-line bar |
| `screens/02-session-inline-question.png` | T-102's session alone |
| `screens/03-scrolled-up-needs-you-chip.png` | T-102's session scrolled up, `needs you ↓` in the footer |
| `screens/04-answered-inline.png` | the answered block with Undo, the Executor's next entry below it |
| `screens/05-dashboard-cards.png` | the Dashboard, its Needs you column still cards |
| `screens/06-needs-you-board-cards.png` | the Needs you board, still card panes |
| `screens/07-ticket-view.png` | T-101's Ticket view: no card on top, the review inline in its session |
| `screens/08-phone-ticket-view.png` | the phone Ticket view on the session, the question inline |

## Checks run

`/tmp/v7shots.mjs` (Playwright with the cached Chromium headless shell, not committed) took the screenshots and asserted, 29 of 29 passing with no page errors, on the served URL `http://100.79.254.2:8765/v7/`:

- central at 09:30: no pinned card in any session pane; T-102's question and T-101's review are inline, open, with their options; the question is the transcript's last block and replaces the Question report row (no duplicate); the pane is scrolled to it and the chip is hidden; T-101's diff keeps the one-line bar pointing to the session; T-105 (answered by Main) has nothing inline; Main has no choice UI; Alt keys only on the focused Ticket's block;
- scrolled to the top: the chip shows `needs you ↓`, survives a re-render with the scroll position kept, and a click brings the answers into view and hides it;
- answering inline: the block shows `You chose: One-page outline` with Undo, T-102 runs, Main's notice settles, the badge drops to 1; Undo reopens the block in place;
- Send back… on the diff's bar opens a focused, prefilled box inside the session's inline review; Enter sends it back and the bar leaves;
- the Dashboard and the Needs you board still draw cards; answering on the Needs you board closes the inline block on central;
- Dashboard → T-101's Ticket view: its five panes, no card on top, the review inline with its answers in view; Alt+1 closes it as done and the block shows Undo; Undo removes the Stop and reopens it inline; with the session pane closed the card returns on top;
- phone (390×844): a Ticket view opens on its session with the question inline and no card on top;
- a 6 s live run at 4× starts the Tickets; WebKit draws the inline review in the Ticket view.

Not checked: a physical phone, Firefox, a Korean keyboard layout.

## Simulated vs real

Everything is simulated; nothing reaches Pivot. v7 adds nothing new to simulate: the inline block is the same decision v6 pinned, drawn at the row of the Executor's report or review verdict that raised it.

## Open questions

1. A review's inline block carries the full criteria table, so in a short pane it is taller than the pane: at the bottom the answers show and its summary scrolls off the top. Should the inline review show only the verdict summary, with the table one click away in the review pane?
2. The chip only looks for the Ticket's open decision. Should it also count other blocks that arrived while scrolled up (a new report), as chat apps do?
3. On the phone the Ticket view still opens on the session; if the person switches to the diff, the card returns on top. Is that the right fallback, or should the diff get the one-line bar instead?
4. v6's questions 1, 3, 5 and 6 (is the Needs you board still needed, Undo's limit, whether the Ticket view tab stays, what a chip in a Ticket's own breadcrumb does) stand.
