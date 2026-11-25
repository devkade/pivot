# Console prototype v2: tiles, attention, cards

A clickable, keyboard-driven prototype of the Pivot console. It shows how the board behaves while work flows: Tickets open on two hosts, run, stop for a person (question, review), wait (outside event, usage limit) and finish, and placement, groups, attention marks and the minimap follow them live.

One static file, `index.html`, with no backend and no build. Open it directly or serve the folder (`python3 -m http.server 8765 --directory .scratch/console/prototype/v2`). It follows the direction agreed in the Discord thread "pivot ui":

- Layout rules and controls from Omarchy (Hyprland, `default/hypr/bindings/tiling.lua`, `looknfeel.lua`).
- Overview and attention from DreamCoder: a minimap of every tile and "needs you" marks.
- Structure from Soulstream/kaleidoscope: a tile is the card of one Ticket, made of blocks.

## Try it

- Desktop: the clock starts at 09:00 and runs one simulated minute per second at 1×. Tickets T-101 … T-109 appear over the first 25 minutes.
- Phone: a viewport narrower than 720 px gets the phone view by itself. On a desktop, the `phone` button in the amber bar shows it in a frame.
- Keys: press the leader `` ` `` (backquote, left of 1), then a key; `?` opens the key sheet. The leader stays live for 2.5 s after each key so arrows repeat; Esc or `` ` `` ends it. No Cmd/Ctrl combination is taken, so browser shortcuts (Cmd/Ctrl+W/T/L/1-9, Cmd+F) keep working. Keys match the physical key (`KeyboardEvent.code`), so the Korean input method does not block them.
- URL parameters for repeatable states: `?at=30` fast-forwards to 09:30, `pause=1` stops the clock, `speed=4`, `ws=node|needs|…`, `layout=scrolling`, `view=phone`, `stack=0` turns off the done stack.

## What it shows

| Area | Behaviour |
| --- | --- |
| Workspaces | 1 central (Mac mini) and 2 node (MacBook) hold the tiles of their Tickets. 3 needs you, 4 running, 5 done are derived: they show the same Tickets filtered by state and ordered by attention (oldest wait first), and cannot be rearranged. |
| Layouts per workspace | `` ` l`` cycles dwindle → scrolling → floating (Omarchy's workspace layout toggle). Dwindle splits the focused tile along its longer side. Scrolling uses 49 % columns (Omarchy `column_width = 0.49`); wheel or focus moves scroll them. "needs you" starts in scrolling so review tables get width. |
| Placement | A new Ticket's tile lands next to the focused tile of its host workspace. Focus is not taken from the person; a notice says where it went. |
| Tiles | Focus and swap by direction, toggle split, grow/shrink, float one tile, fullscreen (whole console) and tiled fullscreen (the workspace area), pop out (floats and stays pinned over every workspace), scratchpad, close tile (the Ticket goes on and can be reopened from the minimap). |
| Groups | `` ` g`` makes the focused tile a tabbed group; `` ` ⌥+arrow`` moves the focused Ticket into the group in that direction; `` ` ⇧G`` takes the active tab out; `[` `]` switch tabs. Dragging a header onto a tile swaps; holding Alt while dropping joins it as a tab. |
| Done stack | When a Ticket finishes, its tile moves into one tabbed "done" group per host, so finished work leaves the working area. The `stack done tiles` box turns this off. |
| Attention | Needs-you tiles get a red border and badge, flash once when they start waiting, and count in the top bar and the tab title. `` ` n`` jumps to the next one, oldest first, switching workspace and tab as needed. |
| Minimap | Top right: every workspace drawn in its own layout at small scale, red pulsing for needs you, a number for a group's size, plus pinned, scratchpad and closed tiles. Click a tile to go there. `` ` m`` opens the large overview. |
| Card blocks | Attention block (question with 1-3 choices, review, waiting on an event until a time, usage limit until reset, done), now line, criteria with met / missed / unproven and evidence, files of the work dir with an editor, diff, brief, report stream, composer to the Executor. Tiles under 320 px tall keep only the attention block and the files. |
| Review | Every criterion with its verdict and evidence side by side. A criterion whose evidence contradicts its verdict is flagged ("met" with evidence saying "not run"; "missed" with evidence saying "passed"; "met" with no evidence). Close as done or send back with a required comment, then an 8 s undo bar; send back returns the Ticket to running with the comment in its stream, and the Executor asks for review again. |
| File block | Open a file from the Ticket's work dir, edit, save (button or Cmd/Ctrl+Enter): the stream shows "you edited path (+n −m) · delivered to the Executor" with the changed lines, and the Executor acknowledges a minute later. |
| Waiting kinds | Question and review are "needs you" (red). Waiting on an outside event (blue) shows what and until when, with Wake now. Usage limit (amber) shows the provider and the reset time, and offers no way around it. |
| Phone | Horizontal scroll-snap columns, one card per column, swipe between them. Order: needs you (oldest first), waiting, running, done (newest first). Coloured page dots and the "needs you" chip jump to a card. The card under the thumb stays put when the order changes. |

## Simulated vs real

Everything is simulated. Nothing reaches Pivot.

| Simulated here | What it stands for in Pivot | Exists today? |
| --- | --- | --- |
| The clock, the nine Tickets and their scripted steps | Tickets and their Executor Sessions | Tickets and Executors: yes |
| Hosts "central · Mac mini" and "node · MacBook" | Per-host workspaces for central + nodes | No: Pivot runs on one host |
| Report stream lines (Main, tool, Executor, you, pivot) | The Executor transcript the console follows (`chat.follow`) and Reports | Transcript and Reports: yes |
| `now`, `brief`, `criteria[]` with verdict and evidence, `question` with 1-3 choices | The Ticket fields proposed in the Soulstream/kaleidoscope research note | No: proposed fields |
| Contradiction flags | A keyword check over the evidence text (`flagOf` in `index.html`) | No |
| Composer and file save "delivered to the Executor" | `chat.deliver` (`POST /api/deliver` in the console) | Deliver: yes. File edit in the work dir: no |
| Waiting on an outside event until a time; usage limit until reset | Ticket waiting states | No: the Ticket has no such states yet |
| Undo window on close / send back | A pending close the console holds before it writes | No |

## Open design questions

1. Home of a tile: today a Ticket's tile lives on its host workspace and the attention workspaces are derived views. Should a person be able to move a tile to any workspace (Omarchy's move-to-workspace), and what does that mean when the Ticket's host does not change?
2. Focus on new Tickets: the prototype never steals focus. Should a question that needs an answer within minutes (a waiting Executor) take focus, or only flash?
3. Done stack: moving a finished tile into the done group under the person's hands can surprise. Keep it automatic, ask once, or leave tiles until closed?
4. Contradiction check: a keyword heuristic misreads evidence (an intended red test reads as "fails"; the scenario was reworded to avoid it). Should the Executor report a flag per criterion, should a model judge it at review time, or should the console only show verdict and evidence without judging?
5. Undo window: 8 s real time. Long enough on a phone? Should send back be undoable at all once the Executor has read the comment?
6. In Pivot a delivery to a finished Ticket resumes it (`../../spec.md` proof: `pivot.deliver result: resumed`). The prototype only acknowledges it. Should the card warn that a send reopens the Ticket?
7. Node down: what does a node's workspace show when the node is unreachable (greyed tiles, a banner, tiles moved to central)?
8. Leader key: backquote takes no browser shortcut. With a Korean input method the same key may type ₩; the prototype reads the physical key, so it still works (not tried on a physical Korean keyboard). Is a held modifier (Alt as Omarchy's Super) also wanted, at the cost of Alt+letter collisions in Windows and Linux browsers?
9. Phone actions: the phone keeps the full card. Should it show only the attention block first, with the rest behind a tap?

## Screenshots

`screens/`, taken in headless Chromium at 1440×900 (desktop) and 390×844 (phone) from `?at=30&pause=1` unless noted:

- `01-desktop-dwindle.png`: central at 09:14, dwindle, needs-you marks and minimap.
- `02-desktop-scrolling.png`: central in scrolling (49 % columns).
- `03-desktop-group.png`: node with T-104 and T-109 in one tabbed group.
- `04-needs-you-workspace.png`: the derived "needs you" workspace in scrolling columns.
- `05-overview-minimap.png`: the overview of every workspace (`` ` m``).
- `06-review-undo.png`: T-101 in tiled fullscreen, closed as done with the undo bar running; the flagged criterion.
- `07-help-keys.png`: the key sheet.
- `08-file-edit.png`, `09-file-delivered.png`: editing `notes/adl-09.md` and the delivery in the stream.
- `10-phone-needs-first.png`, `11-phone-review.png`, `12-phone-usage-limit.png`: phone columns.

The previous prototype (v1, `../tile-board.html`) stays as it was.
