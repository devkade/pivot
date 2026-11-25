# Console prototype v5: header, board, Main sidebar, one footer line

v5 builds the layout the lead proposed in the Discord thread "pivot ui" and the owner approved with "한번 만들어보자" ("let's build it and see", message 1575144838934953995). The aim stays the owner's: clean, not cluttered.

```
┌ Header ─────────────────────────────────────────────────────────────────┐
│ ◆Pivot [Dashboard][central▦][node▦][Needs you 2▦] + │ ●Mac mini ●MacBook │ Command ⌘K │ Main ▸ │
├─────────────────────────────────────────────────────┬───────────────────┤
│ Board: tiled panes, auto split to the right/bottom   │ Main chat sidebar │
├ Footer (one global line) ───────────────────────────┴───────────────────┤
│ focus T-101 · central · 29 min · 239k tok │ key hints │ ● connected 09:30 │
└──────────────────────────────────────────────────────────────────────────┘
```

Served at the root of the prototype folder (`/` redirects to `v5/`); `/v4/`, `/v3/`, `/v2/` and `/tile-board.html` stay as they were. ES modules, so it needs HTTP:

```
python3 -m http.server 8765 --directory .scratch/console/prototype
```

## What changed from v4, and why

| | v4 | v5 | Why |
| --- | --- | --- | --- |
| Main | A pane, always the first tile on every workspace | A right sidebar on every board: collapsible (`Main ▸`, `` ` s``), resizable by its left edge. Closed, the header keeps `◂ Main ● needs you 2`. Open cards are pinned at its top (`Needs you · T-102 question · T-101 review`), one click scrolls to the card | The proposal: "Main chat sidebar (one global talk)". The DreamCoder note ends with the same conclusion: in Pivot, Main is one global conversation, so it is a sidebar, not a pane |
| Workspaces | Three tabs `1 central · 2 node · 3 needs you` | Board tabs, each with a minimap of its pane layout in pane-type colours (DreamCoder's workspace thumbnail): Dashboard, central, node, Needs you (with the count), and `+` for a board of your own (empty, or a copy of the current one) | Header left in the proposal |
| Host boards | Started with only Main | Automatic: a Ticket's session joins its host's board when it starts; you close what you do not want | "Boards: automatic per host" (default ★) |
| Needs you | Main filtered to open cards | A board that tiles one card pane per open card, and leaves it when the card is answered anywhere | Same split, now as panes, since Main left the tiles |
| Dashboard | None | Needs you (answer in place), Running with a one-line "now", Hosts (load, memory, open, queued, done), Done today with tokens and cost. A row opens that Ticket's host board with its session pane. A card answered here closes in the sidebar and on the Needs you board too | Proposal, dashboard board |
| Header middle | Prototype player | Host dots (connected, a load bar, details on hover; click opens the host's board) and one command entry, `⌘K` or `Alt+X`: New Ticket, New board, boards, Tickets, Models, Skills, Settings, sidebar, keys | Proposal: "host status dots and one command entry" |
| Footer | None; prototype controls in the header | One global line: the focused pane (`T-101 · central · 29 min · 239k tok · needs you`), key hints, `● connected 09:30`. The prototype player moved to its right end, dashed | Proposal, global footer (default ★) |
| Pane header | Glyph, title, fullscreen, close | DreamCoder anatomy: close (red), float, pane menu on the left; a breadcrumb `T-101 / session` on the right; a colour band per pane type (session violet, diff orange, terminal teal, file yellow, image pink, diagram blue, review red-orange, needs-you red) | "Pane anatomy (from DreamCoder)" |
| Session transcript | Pivot's rows | Pivot's rows, each inside a block with a kind band and its time: `Main instruction`, `Tools`, `Thought`, `Executor`, `Report`, `Question`, `Review verdict`, `Stop`, `You · direct`. `view` folds a run or a reply; `review` opens the review pane | "Session transcript blocks with a kind band … and time" |
| Review | A card and a diff | Also a review pane: Pivot's criteria/verdict table for every round, newest first, with Close as done / Send back while the round is open. Opened from `review` on a verdict or a ready report, from the card, the diff, the pane menu or `` ` r`` | "'review' links to Pivot's criteria/verdict table" |
| Long transcripts | Scroll | `▤ timeline` in the session's footer (or `` ` o``): a strip of every block coloured by kind across the Ticket's time, the highlights (instructions, questions, reports, verdicts, stops), ▲ ▼ to step through them; a click scrolls to the block and flashes it | "Event TOC with a timeline strip" |
| Session pane footer | Direct-intervention link | Status, elapsed, tokens, review verdict summary (`review 3/3 met ⚠1 · waiting`) and the timeline. Direct intervention moved to the pane menu (still warns first, then opens a box above the footer) | "Session panes also keep a short pane footer" |
| Settings and lists | None | Floating form windows with one frame: title band, close and `?` (contextual help in its own window), breadcrumb steps `(New Ticket BRIEF → HOST → REVIEW)`, search with `1/N`, items with `Alt+1…9`, `BACK Alt+←`, `FORWARD Alt+→`, `NEXT FIELD ⌘+Enter`, a status line. Draggable and resizable. Used by the command entry, Models, Skills, Settings, New Ticket and New board | "Settings and lists open as floating form windows with one shared frame" |
| Floating panes | None | Float (or `` ` w``) lifts a pane out of the tiles, the rest re-tile, the minimap marks it; drag it by its header; float again to return it | DreamCoder's float / return |
| Phone | Main full screen, pills for panes | Tabs `Main · Dashboard · central · node · Needs you`; Main first with the open cards on top, then the conversation; a board shows one pane at a time with pills, `‹ Main` back | "Phone: Main chat first (needs-you on top), tabs for Dashboard and boards, panes one at a time behind taps" |

Kept from v4: the console's dark tokens, dwindle tiling (newest pane bottom-right), the 240 ms move/resize animation, the leader key, inform-then-judge cards with "Main answered for you" and Reconsider, panes opened from what is said (chips, `[diff](pane:…)` links), the renderer reuse below, the simulated clock and toasts. Winch-like mark mode (optional in the brief) is not built.

## Defaults chosen for the open decisions

Each one flips live in Settings (`⌘K` → Settings, `Alt+number` flips that row), so the owner can see the other choice without a new build.

| Decision | Default (★) | The other choice |
| --- | --- | --- |
| Footer | One global line, plus each session pane's own short footer | Pane footers only (the global line empties) |
| Board tabs | Automatic per host (central, node) plus Dashboard, Needs you and your own | Only Dashboard, Needs you and boards you make |
| Command key | `⌘K` and `Alt+X` | `Alt+X` only (leaves `⌘K` to the browser) |
| Send in Main | Enter (Shift+Enter new line) | ⌘+Enter |

## Renderer: reused and added

Unchanged from v4 (`renderer/`): `markdown.js`, `transcript.js`, `model.js`, `tools.js`, `transcript.css` are Pivot's own files copied from `packages/host/src/server/static/`; `rich.js` (prototype) adds GFM tables, Mermaid through Pele and pane links/Ticket chips. Pele is `vendor/pele/pele.js`, npm `pele@1.13.0`, MIT.

Added in v5, in `app.js` only: the session kind bands wrap the rows `transcript.js` draws (two new entry kinds, `verdict` and `stop`, pass through `buildRows` as plain rows and get their own body); the token counts use `model.js`'s `abbreviate`.

## Try it

- The clock starts at 09:00 and runs one simulated minute per second at 1×; the story is v4's (T-101, T-102, T-105, T-108; Main answers T-108 and T-105 itself; T-102 asks; T-101's review has one verdict that contradicts its evidence).
- Keys: `⌘K` / `Alt+X` command; leader `` ` `` then arrows (focus; `→` past the last pane focuses Main), ⇧ arrows (swap), `q` close, `f` fullscreen, `w` float, `=`/`-` size, `1…9` boards, `s` sidebar, `m` Main input, `n` next card, `e`/`d`/`t`/`r` session/diff/terminal/review, `o` timeline, `?` keys. `Alt 1…9` answers the sidebar's oldest open card (inside a form window it picks an item); `Alt D` opens the review card's diff.
- URL parameters: `at` (minutes to fast-forward), `pause=1`, `speed`, `board` (`dash`, `central`, `node`, `needs`), `open` (comma-separated panes such as `diff/T-101,review/T-101,image/bench-latency`), `focus`, `side=0`, `sidew`, `filter`, `toc` (a session pane id), `float` (a pane id), `win` (`cmd`, `models`, `skills`, `settings`, `ticket`, `board`), `view=phone`.

## Checks run

`/tmp/v5shots.mjs` (Playwright with the cached Chromium headless shell, not committed) took the screenshots below and asserted, 43 of 43 passing with no page errors, on the served URL `http://100.79.254.2:8765/v5/`:

- header: the four board tabs and `+`, a minimap per tab (central's shows its four panes), the Needs you count, both host dots; host boards fill themselves with their Tickets' sessions; the newest pane lands bottom-right;
- sidebar: Pivot's renderer with a table and a Pele SVG; two pinned open cards; closed, the header keeps "Main ● needs you 2"; reopening shrinks the board; dragging its edge resizes it;
- footers: the global line names the focused Ticket, host, minutes and tokens, then hints and `connected 09:30`; flipping Settings → Footer hides it; the session footer shows status, minutes, tokens and `review 3/3 met ⚠1 · waiting`;
- pane anatomy: close, float, menu and the `T-101 / session` breadcrumb; session blocks carry the bands `Main instruction`, `Tools`, `Executor`, `Report`, `Review verdict`; a done Ticket ends with `Stop`; `review` on a verdict opens the criteria table pane;
- dashboard: four sections, host meters and queue, cost; answering T-102 there closes it in the sidebar too and Main passes the answer; a row opens the Ticket's board with its session focused;
- timeline: ticks and highlights; a click scrolls to the block and flashes it;
- form windows: crumbs, `1/5` search, `Alt` numbers, BACK / FORWARD / NEXT FIELD, the status line and contextual help; `Alt+2` opens a model, `Alt+←` goes back; New Ticket by keyboard only (`⌘K`, type, Enter, type, `⌘Enter`, type, `⌘Enter`, `Alt+1`, `⌘Enter`) creates T-110, opens its session on central and Main reports it; `Alt+X` and `⌘K` both open the command entry, grouped Create / Boards / Tickets / Manage / View;
- `` ` w`` floats a pane (minimap marks it) and returns it; `+` makes a custom board as a copy of the current one;
- the Needs you board tiles two card panes; answering one closes it there and in the sidebar; `Alt+2`, Enter sends T-101 back and the board empties;
- phone (390×844): Main first with "Needs you · 2" on top and the five tabs; the Dashboard tab; a board shows one pane with three pills;
- a 6 s live run at 4× starts the Tickets and Main replies; WebKit loads the page and Pele draws.

Not checked: a physical phone, Firefox, a Korean keyboard layout (the leader is the backquote key), `⌘K` inside a browser that reserves it.

## Simulated vs real

Everything is simulated; nothing reaches Pivot. New in v5:

| Simulated here | What it stands for in Pivot | Exists today? |
| --- | --- | --- |
| Host dots, load, memory, queue | A host's connection and machine state | Connection yes; load and memory no |
| Dashboard cost and tokens | Usage per Ticket (`usage` on assistant entries) summed per day | Per entry yes; per day no |
| Board tabs, minimaps, custom boards | Saved console layouts | No |
| Review pane with every round | The review requests and verdicts a Ticket produced | Verdicts reach the person as reports, not as a table |
| Event timeline | An index over a Ticket's transcript entries | No |
| Form windows (Models, Skills, Settings, New Ticket) | Pi's models, the skill list, console settings, `create_ticket` | Models and Ticket creation yes, not as these forms |

## Open questions

1. A pane opens on the board in view, or on its Ticket's host board when the dashboard is in view. Should a session always go to its host board?
2. Host boards fill with every Ticket's session as it starts. With ten Tickets a day that is ten panes: should a done Ticket's session leave the board by itself?
3. The Needs you board and the sidebar's pinned cards show the same cards. Keep both, or drop the board now that the dashboard answers in place?
4. The global footer repeats the focused session's footer. Is one of them enough?
5. `Alt+1…9` still means the sidebar's oldest open card everywhere except inside a form window. Should it follow the focused card pane instead?
6. Should the command entry also search the Main conversation and Ticket transcripts?
7. Is mark mode (Winch-like letters on every clickable thing) worth building next?

## Screenshots

`screens/`, headless Chromium at 1440×900 (desktop) and 390×844 (phone), from `?at=30&pause=1` unless noted:

- `01-board-sidebar-open.png`: central with T-101, T-102, T-105 sessions and T-101's diff, the Main sidebar open (`&open=diff/T-101&focus=session/T-101`).
- `02-board-sidebar-closed.png`: the same with `&side=0`; the header shows `◂ Main ● needs you 2`.
- `03-dashboard.png`: the Dashboard board.
- `04-session-timeline.png`: T-101's session with its event timeline open, sidebar closed.
- `05-form-models.png`: the Models form window with contextual help; `05-form-new-ticket.png`: New Ticket, BRIEF step, typed by keyboard.
- `06-command-entry.png`: the command entry from `⌘K`.
- `07-float-pane.png`: T-101's diff floated over central, the others re-tiled.
- `08-needs-you-board.png`: the Needs you board with T-102's question and T-101's review as panes.
- `09-phone-main.png`, `09-phone-dashboard.png`, `09-phone-session.png`: the phone Main (open cards first), Dashboard, and central with one pane and pills.
