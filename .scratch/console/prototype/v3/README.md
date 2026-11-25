# Console prototype v3: judgment first, session on demand

v3 keeps everything from v2 (keys, workspaces, groups, scratchpad, minimap, phone view, simulated clock) and changes two things, both from the owner's feedback in the Discord thread "pivot ui" (message 1575093867282436098), as summarised in the v3 brief:

> 1. "Showing everything is tiring": separate the judgment surface from the Executor session. […] Default workspaces should be calm: running tiles collapsed to one line; needs-you tiles expanded.
> 2. Split direction: new tiles should split toward the bottom-right like the earlier tile-board (8fb400d), not take the top-left. The newest tile goes right/bottom; the existing focused tile keeps its place.

One static file, `index.html`, no backend, no build. Served at the root of the prototype folder, so `/` opens v3, `/v2/` keeps v2 as it was, and `/tile-board.html` is v1:

```
python3 -m http.server 8765 --directory .scratch/console/prototype
```

## What changed and why

| Change | v2 | v3 | Why |
| --- | --- | --- | --- |
| Judgment tile | One card per Ticket with every block: attention, now line, criteria, files and editor, diff, brief, report stream, composer | The tile shows only what a person decides or should know: the now line, status, the question with its choices and a free-answer field, the review table (criterion, verdict, evidence, contradiction flag) with close as done / send back / undo, the waiting kind and its time, the done result. One row below it opens the session and counts its lines, tool lines and files. | "Showing everything is tiring." |
| Executor session | Inside the card | Its own tile, opened on demand with `` ` e`` or the ≡ button: report stream with tool lines, files with the editor, diff, brief, criteria progress, composer to the Executor. It splits its judgment tile to the right; the judgment tile keeps its place. `` ` e`` again focuses the composer, `` ` q`` on the session closes it and focus returns to the judgment tile. In the derived workspaces (needs you, running, done) an open session shows as the column right after its Ticket. | The session is for reading and steering the work; the judgment is for deciding. They no longer compete for one tile. |
| Calm workspaces | Every tile full size | A judgment tile is one line (dot, id, title, now line or waiting kind and time, badge) unless its Ticket needs a person (question, review, a pending close). One-line tiles sit in a shelf on top of the workspace in arrival order, up to three per row; expanded tiles share the rest. `` ` Space``, the + / – button or a double-click expands or collapses one; that choice holds until the Ticket's state changes. The `running as one line` box (or `?expand=all`) turns this off and shows every tile in full, as in v2. | Running work is mostly something to glance at. A tile grows when there is something to decide and shrinks back after the answer. |
| Split direction | A new tile split the focused tile, so with focus on the first tile a new Ticket landed in the top-left area | Tiles keep an arrival order. The newest tile splits the last (bottom-right) tile along its longer side, so dwindle grows toward the bottom right like the v1 tile board (8fb400d): 1 tile full, 2 side by side, 3 with the right half split, 4 with the bottom-right quarter split. The focused tile keeps its place and focus. Scrolling layout: new columns are appended at the right. | Owner feedback 2: new tiles must not take the top-left. |
| Phone | Full card per column | Judgment card first; "Open session ›" switches that card to the session (stream, files, diff, brief, composer); "‹ judgment" goes back. Order and dots as in v2. | Same split as the desktop; v2 open question 9 asked for this. |

How the layout is computed now: each workspace keeps `order` (arrival order) and, per tile, an optional split target (`at`, set for a session tile), direction and ratio (set by toggle split `` ` j`` and resize `` ` = -``). The dwindle tree is rebuilt from the expanded tiles on every layout, so collapsing a tile gives its space back and expanding it puts it where its arrival order says. Swap (`` ` ⇧arrows`` or drag) trades two places in the order.

## Try it

- Desktop: the clock starts at 09:00 and runs one simulated minute per second at 1×. Tickets T-101 … T-109 appear over the first 25 minutes as one-line tiles; they expand when they ask a question or request review.
- Phone: a viewport narrower than 720 px gets the phone view by itself; on a desktop the `phone` button shows it in a frame.
- Keys: leader `` ` `` (backquote) then a key; `?` opens the key sheet. New: `` ` Space`` expand / collapse, `` ` e`` open the session (again: write to the Executor). `` ` q`` on a session tile closes only the session.
- URL parameters: v2's `at`, `pause`, `speed`, `ws`, `layout`, `view`, `stack`, plus `expand=all` (every tile full) and `session=T-101,T-105` (open those sessions at start).

## Checks run

`/tmp/v3shots.mjs` (Playwright with the cached Chromium headless shell 1234, not committed) took the screenshots below and asserted, all passing, with no page errors:

- calm at 09:30: only the three needs-you Tickets of central are expanded; judgment tiles contain no stream, files or composer;
- `` ` e`` opens the session to the right of T-101 on the same row, T-101 keeps its top-left rect, the session holds stream, files and composer; `` ` q`` closes it and focus returns to T-101;
- `` ` Space`` collapses T-101 to one line and expands it again; a free answer to T-102's question sends it back to one line; close as done shows the undo bar while the tile stays expanded;
- split sequence at 1, 2, 3, 4 tiles (`expand=all`): T-101 stays focused at the top-left, each newest tile is right of and below the earlier ones;
- needs-you workspace: an open session is the column right after its judgment column;
- running workspace: every tile one line;
- phone: the first card is a needs-you judgment card without a stream; the tap opens the session with the composer; back returns;
- 10 s live run at 4× with swap, layout cycling, session, group, needs-you jump and overview keys; WebKit loads `?at=30&session=T-101` without errors.

Not checked: a physical phone, a Korean keyboard, Firefox.

## Simulated vs real

Unchanged from v2 (`../v2/README.md`): everything is simulated and nothing reaches Pivot. The split adds no new Pivot concept: the judgment tile reads proposed Ticket fields (`now`, `question`, `criteria[]` with verdict and evidence, waiting kind and time), and the session tile reads what the console already follows (the Executor transcript via `chat.follow`, Reports, `chat.deliver`) plus the proposed work-dir file editing.

## Open design questions

1. Auto-expand moves the layout under the person: when a running Ticket asks a question its tile grows and the others shrink. Should a tile that starts needing you expand only when the person is not focused on that workspace, or stay a red line until `` ` n``?
2. The shelf of one-line tiles sits on top. With many running Tickets it eats height (three per row at 1440 px, 34 px per row). Should the shelf move to the bottom, become one scrolling row, or collapse to a count past some number?
3. A person's expand/collapse resets when the Ticket changes state (e.g. an expanded running tile collapses when it starts waiting). Should it stick until the person changes it again?
4. Waiting on an outside event and usage limit are one-line by default (only question and review count as "needs you"). Is that calm enough, or should a usage limit expand once so it is seen?
5. The session tile splits its judgment tile, so later tiles split the session. Should a session instead always take a fixed side (a right-hand drawer per workspace) so tiles never move when it opens?
6. Done Tickets: the done stack is one line per host. Is the result line ("done 09:31 · Uploaded as private: …") enough, or should a done tile expand once to show its result and then collapse?
7. Phone: the session replaces the judgment card in place. Should the session be its own column right after the card instead, so a swipe reaches it?
8. v2 questions 1-8 still stand (tile home, focus on new Tickets, done stack, contradiction check, undo window, deliver to a finished Ticket, node down, leader key).

## Screenshots

`screens/`, headless Chromium at 1440×900 (desktop) and 390×844 (phone), from `?at=30&pause=1` unless noted:

- `01-judgment-desktop.png`: central in the calm default: T-103 (usage limit) and the done stack as one line, the three needs-you judgment tiles expanded.
- `02-session-beside-judgment.png`: `` ` e`` on T-101: its session to the right, T-101 in place.
- `03-session-file-editor.png`: the session with `packages/console/src/follow.ts` open in the editor.
- `04-split-1.png` … `04-split-4.png`: `?expand=all` at 09:00:30, 09:01:30, 09:02:30, 09:07:30: 1, 2, 3, 4 tiles on central; each new tile lands bottom-right, T-101 keeps the top-left and the focus.
- `05-needs-you-with-session.png`: the derived needs-you workspace with T-105's session open as the next column (`&ws=needs&session=T-105`).
- `06-running-calm.png`: the running workspace at 09:12, every tile one line.
- `07-phone-judgment.png`, `08-phone-session.png`: the phone judgment card (T-102's question, oldest first) and the same card switched to its session.
