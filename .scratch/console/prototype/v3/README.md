# Console prototype v3.1: judgment first, Main in the middle, session on demand

v3 keeps everything from v2 (keys, workspaces, groups, scratchpad, minimap, phone view, simulated clock, animations) and changes what a tile shows and who a person talks to. All changes come from the owner's feedback in the Discord thread "pivot ui", as relayed by the lead:

- Message 1575093867282436098 (v3):
  > 1. "Showing everything is tiring": separate the judgment surface from the Executor session. […] Default workspaces should be calm: running tiles collapsed to one line; needs-you tiles expanded.
  > 2. Split direction: new tiles should split toward the bottom-right like the earlier tile-board (8fb400d), not take the top-left. The newest tile goes right/bottom; the existing focused tile keeps its place.
- Message 1575094129942200371 (v3.1): a person talks to Main by default; talking to the Executor directly is the last resort. The tile's input goes to Main (the same Main as the main conversation, with this Ticket attached). A direct Executor message hides inside the session as "direct intervention" and opens after a one-line warning. An Executor question goes to Main first; if Main can answer, the card shows "Main answered: … (reason)" and the person is not asked. Only what Main cannot answer becomes a question for the person. A small Reconsider button lets the person overturn Main's answer.
- Message 1575094572017778760 (keep): the Omarchy feel, the animations, cards that inform and let the person judge, and the separate workspaces (central, needs you, …) are good. v3.1 keeps all of them as they were.

One static file, `index.html`, no backend, no build. Served at the root of the prototype folder, so `/` opens v3.1, `/v2/` keeps v2 as it was, and `/tile-board.html` is v1:

```
python3 -m http.server 8765 --directory .scratch/console/prototype
```

## Who a person talks to (v3.1)

```mermaid
flowchart LR
  P[Person] -- tile box: to Main, Ticket attached --> M[Main]
  M -- relays --> E[Executor]
  E -- question --> M
  M -- answers when the brief, the repo or earlier choices settle it --> E
  M -. "Main answered: … (reason)" on the card .-> P
  M -- cannot answer --> Q[Question card: needs you]
  Q -- answer, through Main --> M
  P -. Reconsider .-> Q
  P -. "direct intervention (session, after a warning)" .-> E
```

| Path | On screen | Simulated with |
| --- | --- | --- |
| Person → Main | Every expanded judgment tile ends in a box `to Main · T-101` (`` ` i`` focuses it). The message lands in the Ticket stream as "to Main (T-101): …"; Main relays it with the Ticket as context and the Executor acknowledges "Got it from Main". On a question card the same box answers through Main. The tile shows Main's last line ("Main · 09:16 …"). | Any message typed on a tile |
| Executor question → Main answers | Not raised to the person: the Ticket keeps running or waiting; its one-line tile gets a "Main answered" badge and the line reads "Main answered: …" for a few minutes. Expanded, the card shows "↳ Main answered for you · not sent to you": the question, Main's answer and its reason, and a Reconsider button. | T-107 (09:17, CHANGELOG history: Main answers "leave release history" from the brief) and T-108 (09:16, bench load: Main answers "same as bench-6" from the brief and `bench/results.csv`) |
| Executor question → Main cannot answer | The usual needs-you question card, now headed "Main could not answer", with Main's reason ("it is a study-format preference; …") above the choices. | T-102, T-104, T-109 |
| Reconsider | Turns Main's answer back into a person question ("you reopened Main's answer", Main's answer and reason shown). The person's answer replaces Main's ("You reconsidered: …"), the Executor is told "Switching to your answer …", and the Ticket returns to the state it was in (T-108 goes back to waiting with its original wait time). Not offered once the Ticket is done. | Reconsider on T-108 |
| Direct intervention | The session tile has no Executor input. Its footer says "Talk to Main from the tile" with a dashed "Direct intervention…" button; it first shows "⚠ Last resort: this skips Main, so Main neither weighs nor remembers it" with Open anyway / Cancel; only then the `direct to Executor` box appears. A sent message is marked "Main bypassed" and Main notes it. | Any session |

The scratchpad in this prototype holds tiles, not a Main conversation; "the same Main as the main conversation" is stated, not drawn.

## What changed in v3 and why

| Change | v2 | v3 | Why |
| --- | --- | --- | --- |
| Judgment tile | One card per Ticket with every block: attention, now line, criteria, files and editor, diff, brief, report stream, composer | The tile shows only what a person decides or should know: the now line, status, the question with its choices, the review table (criterion, verdict, evidence, contradiction flag) with close as done / send back / undo, the waiting kind and its time, the done result, and (v3.1) what Main answered for the person and the box to Main. One row below opens the session and counts its lines, tool lines and files. | "Showing everything is tiring." |
| Executor session | Inside the card | Its own tile, opened on demand with `` ` e`` or the ≡ button: report stream with tool lines, files with the editor, diff, brief, criteria progress, and (v3.1) the hidden direct intervention. It splits its judgment tile to the right; the judgment tile keeps its place. `` ` q`` on the session closes it and focus returns to the judgment tile. In the derived workspaces (needs you, running, done) an open session shows as the column right after its Ticket. | The session is for reading the work; the judgment is for deciding. |
| Calm workspaces | Every tile full size | A judgment tile is one line (dot, id, title, now line or waiting kind and time, badges) unless its Ticket needs a person (question, review, a pending close). One-line tiles sit in a shelf on top of the workspace in arrival order, up to three per row; expanded tiles share the rest. `` ` Space``, the + / – button or a double-click expands or collapses one; that choice holds until the Ticket's state changes. The `running as one line` box (or `?expand=all`) shows every tile in full, as in v2. | Running work is something to glance at. |
| Split direction | A new tile split the focused tile, so with focus on the first tile a new Ticket landed in the top-left area | Tiles keep an arrival order. The newest tile splits the last (bottom-right) tile along its longer side, so dwindle grows toward the bottom right like the v1 tile board (8fb400d). The focused tile keeps its place and focus. Scrolling layout: new columns are appended at the right. | New tiles must not take the top-left. |
| Phone | Full card per column | Judgment card first, with the box to Main at the bottom; "Open session ›" switches that card to the session; "‹ judgment" goes back. | Same split as the desktop. |

Layout: each workspace keeps `order` (arrival order) and, per tile, an optional split target (`at`, set for a session tile), direction and ratio (set by `` ` j`` and `` ` = -``). The dwindle tree is rebuilt from the expanded tiles on every layout, so collapsing a tile gives its space back and expanding it puts it where its arrival order says. Swap (`` ` ⇧arrows`` or drag) trades two places in the order.

## Try it

- Desktop: the clock starts at 09:00 and runs one simulated minute per second at 1×. Tickets T-101 … T-109 appear over the first 25 minutes as one-line tiles; they expand when they ask the person a question or request review. Watch the toasts at 09:16 and 09:17: Main answers T-108's and T-107's questions and neither tile expands.
- Phone: a viewport narrower than 720 px gets the phone view by itself; on a desktop the `phone` button shows it in a frame.
- Keys: leader `` ` `` (backquote) then a key; `?` opens the key sheet. `` ` i`` write to Main about the focused Ticket, `` ` e`` open its session, `` ` Space`` expand / collapse, `` ` q`` on a session closes only the session.
- URL parameters: v2's `at`, `pause`, `speed`, `ws`, `layout`, `view`, `stack`, plus `expand=all` (every tile full) and `session=T-101,T-105` (open those sessions at start).

## Checks run

`/tmp/v3shots.mjs` (Playwright with the cached Chromium headless shell 1234, not committed) took the screenshots below and asserted, all passing (35), with no page errors, on `file://` and on the served URL:

- calm at 09:30: only the three needs-you Tickets of central are expanded; judgment tiles hold no stream, files or Executor input, and every judgment box is addressed to Main;
- `` ` e`` opens the session right of T-101 on the same row, T-101 keeps its rect; the session holds stream and files and no direct input; `` ` q`` closes it and focus returns to T-101; `` ` Space`` collapses and expands;
- T-102's question says "Main could not answer"; typing in its Main box answers through Main ("Passed your answer to the Executor") and the tile goes back to one line;
- at 09:30 Main has answered T-107 and T-108 and neither became a person question; T-102, T-104, T-109 are person questions; T-108's line has the "Main answered" badge; expanded, it shows Main's answer, the reason and Reconsider; Reconsider makes T-108 a question; answering "Double the load" puts it back to waiting with its original wait start and the Executor says "Switching to your answer";
- Direct intervention shows the warning first and the direct box only after Open anyway;
- a message in T-101's Main box gives "to Main (T-101)", then Main "Relayed to the Executor with T-101 context", then the Executor "Got it from Main";
- split sequence 1-4 tiles: T-101 stays focused at the top-left, each newest tile right of and below the others; needs-you workspace: a session is the column after its judgment; running workspace: all one line;
- phone: the first card is a needs-you judgment card without a stream; the tap opens the session; back returns;
- 10 s live run at 4× with swap, layout, session, group, needs-you jump and overview keys; WebKit loads `?at=30&session=T-101` without errors.

Not checked: a physical phone, a Korean keyboard, Firefox.

## Simulated vs real

Everything is simulated and nothing reaches Pivot (see `../v2/README.md`). New in v3.1:

| Simulated here | What it stands for in Pivot | Exists today? |
| --- | --- | --- |
| The tile box "to Main · T-101" | A message to Main with the Ticket attached as context | Main conversation: yes. Ticket-scoped message to Main from the console: no |
| Executor question → Main answers or asks the person | The Executor's question routed to Main first | No: an Executor question reaches the person today |
| "Main answered … (reason)" and Reconsider | A record of answers Main gave in the person's place, and a way to overturn one | No |
| Direct intervention | `chat.deliver` to the Executor (`POST /api/deliver`) | Deliver: yes |

## Open design questions

1. Main answering in the person's place: what may Main settle alone (only what the brief, repo or an earlier answer decides, as simulated)? Should each Main answer carry a source link (brief line, file, earlier message)?
2. Reconsider after the Executor already acted on Main's answer: the prototype only tells the Executor to switch. Should the card warn that work may be redone, and is Reconsider still offered on a done Ticket (it is hidden there now)?
3. How long does "Main answered" stay visible on a one-line tile (6 simulated minutes in the line text; the badge until reconsidered)? Should Main's answers also collect in one place (a "Main decided for you" list)?
4. The file editor in the session still saves straight to the Executor's work dir. Is a file edit a direct intervention too (warning first), or a normal action?
5. Auto-expand moves the layout under the person when a Ticket starts needing them. Expand only when the person is on another workspace, or stay a red line until `` ` n``?
6. The shelf of one-line tiles eats height with many running Tickets (three per row at 1440 px). Bottom, one scrolling row, or a count past some number?
7. A person's expand/collapse resets when the Ticket changes state. Should it stick?
8. Session placement: it splits its judgment tile, so later tiles split the session. Should it be a fixed right-hand drawer instead?
9. Phone: the session replaces the judgment card in place. Should it be its own column after the card?
10. v2 questions 1-8 still stand (tile home, focus on new Tickets, done stack, contradiction check, undo window, deliver to a finished Ticket, node down, leader key).

## Screenshots

`screens/`, headless Chromium at 1440×900 (desktop) and 390×844 (phone), from `?at=30&pause=1` unless noted:

- `01-judgment-desktop.png`: central in the calm default: T-103 (usage limit) and the done stack as one line, the three needs-you judgment tiles expanded, each with its box to Main.
- `02-session-beside-judgment.png`: `` ` e`` on T-101: its session to the right, T-101 in place, no Executor input in the session.
- `03-session-file-editor.png`: the session with `packages/console/src/follow.ts` open in the editor.
- `04-split-1.png` … `04-split-4.png`: `?expand=all` at 09:00:30, 09:01:30, 09:02:30, 09:07:30: 1, 2, 3, 4 tiles on central; each new tile lands bottom-right, T-101 keeps the top-left and the focus.
- `05-needs-you-with-session.png`: the needs-you workspace with T-105's session as the next column (`&ws=needs&session=T-105`).
- `06-running-calm.png`: the running workspace at 09:12, every tile one line.
- `07-phone-judgment.png`, `08-phone-session.png`: the phone judgment card (T-102's question, "Main could not answer", box to Main) and the same card switched to its session.
- `09-main-answered.png`: node (`&ws=node`) with T-108 expanded: waiting, plus "Main answered for you · not sent to you" with the reason and Reconsider; T-104 and T-109 are questions Main could not answer.
- `10-reconsider-question.png`: after Reconsider, T-108 is a person question ("you reopened Main's answer").
- `11-reconsidered.png`: T-108 back to waiting; the card reads "You reconsidered: Double the load replaces Main's answer".
- `12-direct-intervention-warning.png`: T-101's session with the direct intervention warning (Open anyway / Cancel).
