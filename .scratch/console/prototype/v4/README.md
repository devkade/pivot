# Console prototype v4: one window of panes around one Main conversation

v4 rebuilds the prototype around the owner's answers in the Discord thread "pivot ui" (messages 1575103098718785536 and 1575105094343720974), as relayed by the lead:

> - One window holding many kinds of panes, like DreamCoder: terminal, chat, session, images (png), rendered markdown, Mermaid rendered with Pele, diff, and so on.
> - One global Main conversation. Per-Ticket conversations are the Executors'.
> - What Main answered on a person's behalf shows in the Main conversation.
> - A person can talk to an Executor, but only as a last resort; then its screen shows, as in DreamCoder.
> - Executor conversation history must be viewable.
> - Chat must be rendered, not raw text. Pivot already has a renderer; use it.
> - Drop the folding of tiles.
> - Keep the Omarchy-style tiling and animation, inform-then-judge cards, the workspace split (central / node / needs you), and splits toward the bottom right.

Served at the root of the prototype folder (`/` redirects to `v4/`); `/v3/`, `/v2/` and `/tile-board.html` stay as they were. v4 is ES modules, so it needs HTTP (not `file://`):

```
python3 -m http.server 8765 --directory .scratch/console/prototype
```

## What changed from v3, and why

| | v3 | v4 | Why |
| --- | --- | --- | --- |
| What a tile is | One judgment tile per Ticket, plus its session tile on demand | A pane of one kind: Main chat, Executor session, diff, terminal, file (rendered markdown), image, Mermaid diagram | "One window holding many kinds of panes, like DreamCoder" |
| Main | A box on each Ticket tile, "the same Main" stated but not drawn | One Main pane, the same conversation on every workspace. It holds the person's messages, Main's replies and tool runs, the cards that need the person, and what Main answered in their place | "One global Main conversation" |
| Main's own answers | A badge on the Ticket's one-line tile | A "Main answered for you" card in the Main chat: the Executor's question, Main's answer, the reason with a link to its source (brief line, vault rule), and Reconsider | "What Main answered on a person's behalf shows in the Main conversation" |
| Needs-you cards | On the Ticket's tile | In the Main chat, inform first (what the Executor did, why Main could not answer, or the criteria table with evidence and the contradiction flag), then judge with numbered choices; the oldest open card takes `Alt 1…9` | Keep inform-then-judge; the owner's reference shows a completion-choice block with keyboard options inside the chat |
| Executor session | Report stream drawn by the prototype | Pivot's own transcript renderer over the Executor's whole history: folded runs (`7 steps · 6 tools · 1 thought`), tool cards with arguments and output, thoughts, reports with state chips. Scrollable from the brief on | "Executor conversation history must be viewable"; "use Pivot's renderer" |
| Talking to an Executor | Hidden behind a warning in the session tile | Same rule, and it lives only in the session pane, so the Executor's screen is what you see while you talk to it. A direct message is marked "you · direct"; Main says in its chat that it was bypassed | "Only as a last resort; then its screen shows" |
| Opening things | Keys and buttons per tile | Panes open from what is said: a Ticket chip opens its session, `diff +10 −3` opens the diff, `latency.png` the image, `lecture-09-summary.md` the file, a diagram's "open as pane" the Mermaid pane | "Panes open from what is said" (brief) |
| Folding tiles | One-line tiles in a shelf, expand/collapse | Gone. A pane is open or closed; the conversation's own folds (runs, tool cards, thoughts) are the renderer's | "Drop the folding of tiles" |
| needs you workspace | Derived columns of Ticket tiles | The Main pane filtered to the open cards, then "Main answered for you". Same conversation, `All` / `Needs you` switch in its header | Keep the workspace split |
| Phone | Judgment card, session behind a tap | Main chat first, full screen. A tap on a chip or link brings that pane full screen with "‹ Main"; a strip of pills switches between open panes | "Phone: Main chat first; other panes behind taps" |

Kept from v3: the console's dark tokens, dwindle tiling with the newest pane taking the bottom-right of the last one, the 240 ms move/resize animation, the leader key, workspaces `1 central · Mac mini`, `2 node · MacBook`, `3 needs you`, the simulated clock and toasts.

## Renderer: reused and added

Reused verbatim (copied from `packages/host/src/server/static/` into `renderer/`, unchanged):

| File | What it draws here |
| --- | --- |
| `markdown.js` | Every prose block: Main's replies, card text, files. Escape-first: headings, lists, quotes, code blocks with copy, https links |
| `transcript.js` | Main's and every Executor's rows: user bubbles with tags (`from Main`, `you · direct`), assistant prose with the model line, folded runs with counts, tool cards, thoughts, report rows with state chips |
| `model.js` | `buildRows` turns the fake entries (`user`, `assistant`, `thinking`, `tool_call`, `tool_result`, `report`) into rows, pairs calls with results, counts runs; `toggleFold` drives the run folds |
| `tools.js` | Tool summaries (`$ npm test …`, `~/src/…/follow.ts`), pretty arguments, long-output clipping |
| `transcript.css` | The host console's row, prose, run, card and thought rules (style.css lines 221-332 and two keyframes) |

Added in `renderer/rich.js` (prototype only):

- **Tables**: GFM pipe tables with a `|---|` separator and `:` alignment. Each cell is rendered by `markdown.js` itself, so the escape-first rule still holds.
- **Mermaid via Pele**: a ```` ```mermaid ```` fence becomes a diagram drawn by Pele `mount()` (zoom when it shrinks to fit, error shown by Pele as text). The source never goes through `innerHTML`. Themed with `--pele-*` variables mapped to the console tokens.
- **Pane links and Ticket chips**: `[label](pane:diff/T-101)` and `T-101` in text nodes become buttons. They are built as DOM nodes from text nodes after rendering, never by rewriting HTML, and skip code, links and diagrams.
- Assistant rows are drawn by `transcript.js`, then their `.prose` is re-rendered with `rich.js` so Main's replies get tables and diagrams. Math is not added (optional in the brief).

Pele: `vendor/pele/pele.js` is the npm package `pele@1.13.0` (`dist/pele.js`, the ESM build with every diagram type), from https://registry.npmjs.org/pele/-/pele-1.13.0.tgz, MIT (`vendor/pele/LICENSE`, © 2026 kepano). Vendored rather than loaded from a CDN so the page works without network.

## Try it

- The clock starts at 09:00 and runs one simulated minute per second at 1×. At 09:00 the person asks for three things; Main starts T-101, T-102 and T-108 with a table and a diagram. T-105 follows at 09:03.
- 09:04: T-108 asks about the bench load; Main answers from the brief and `results.csv` (card "Main answered for you"). T-102 asks about the summary format; Main cannot answer, so a needs-you card appears (`Alt 1…3`).
- 09:06: T-105 asks the caption style; Main answers from the vault rules.
- 09:07: T-101 asks for review: criteria table, one criterion flagged ("Marked met, but the evidence says otherwise"). `Alt 1` closes it, `Alt 2` sends it back with a suggested reason in the box (Enter sends); after a send back the Executor runs the restart journey and a second review arrives with every criterion backed.
- T-105 finishes at 09:10 with a captions table and `fig-3-2.png`; T-108 at 09:17 with a results table, a diagram and `latency.png`.
- Keys: leader `` ` `` then arrows (focus), ⇧ arrows (swap), `q` close, `f` fullscreen, `=`/`-` size, `1 2 3` workspaces, `m` Main, `n` next card that needs you, `e`/`d`/`t` session/diff/terminal of the focused Ticket, `?` the key sheet. `Alt 1…9` and `Alt D` work anywhere.
- URL parameters: `at` (minutes to fast-forward), `pause=1`, `speed`, `ws` (`central`, `node`, `needs`), `open` (comma-separated panes such as `session/T-101,diff/T-101,image/bench-latency`), `focus`, `filter` (`all`, `needs`), `view=phone`.

## Checks run

`/tmp/v4shots.mjs` (Playwright with the cached Chromium headless shell, not committed) took the screenshots below and asserted, all 35 passing with no page errors, on the served URL:

- the Main pane is drawn by Pivot's renderer (user bubble, run line, assistant prose), with a table and a Pele SVG;
- at 09:30 Main has answered T-108 and T-105 itself, each with a reason and a source link that opens a pane; T-102 and T-101 are the two open cards;
- `Alt 3` answers T-102, Main says it passed the answer, T-102 finishes and Main links the summary file; `Alt 2` fills the send-back reason, Enter sends it, the Executor runs the journey and a second review arrives with no flag; `Alt 1` closes T-101;
- a Ticket chip opens its session; the run opens to tool cards; there is no Executor input until Direct intervention, which warns first; a direct message lands in the session and Main notes it was bypassed;
- the review card's diff link opens the diff pane with review actions; the Main link opens the Mermaid pane (Pele SVG); a file pane renders a table and a diagram; the terminal streams; both images load;
- phone (390×844): Main first and full width; a tap on a chip brings the session full screen with "‹ Main"; back returns;
- the needs-you workspace shows only open cards, then what Main answered; Reconsider turns a Main answer into a question (or is hidden once the Ticket is done);
- dwindle puts the newest pane bottom-right; `` ` → `` focuses, `` ` ⇧← `` swaps, `` ` q `` closes and Main stays;
- a 6 s live run at 4× starts the Tickets and Main replies; WebKit loads the page and draws Pele without errors.

Not checked: a physical phone, Firefox, a Korean keyboard (the leader is the backquote key).

## Simulated vs real

Everything is simulated; nothing reaches Pivot.

| Simulated here | What it stands for in Pivot | Exists today? |
| --- | --- | --- |
| One Main pane on every workspace | The Main conversation | Yes (the host console's Main view) |
| "Main answered for you" cards with a source link | An Executor question routed to Main first, and a record of answers Main gave in the person's place | No |
| Needs-you cards in the Main chat with `Alt` choices | Questions and review requests from Executors | Questions and reports reach the person today, not as choice cards |
| Executor session pane | The Executor's transcript (`buildRows` over its entries) | Yes, in the host console's Ticket view |
| Direct intervention | `chat.deliver` to the Executor | Yes |
| Diff, terminal, file and image panes | A Ticket's work dir: diff against its base, its commands' output, its files and images | No pane for these today |
| Mermaid via Pele, tables | The renderer drawing them in any prose | No: `markdown.js` has neither |

## Open questions

1. Where does a pane open: in the current workspace (as now), or on the workspace of its Ticket's host?
2. The Main pane is the same conversation on every workspace. Should `node` filter Main to node Tickets, as `needs you` filters to open cards?
3. `Alt 1…9` answers the oldest open card. Should it be the newest, or the one in view?
4. Main's answer cards stay in the conversation. Should old ones collapse to one line after the Ticket is done?
5. Should Main's source links point to an exact line (brief line 4) and open the file pane scrolled there?
6. Is a diff pane's "Close as done" the same action as the card's (as now), or should review only happen in the card?
7. Terminal panes are read-only output of a Ticket's commands. Should a person ever type there, and would that count as direct intervention?
8. Images: only PNG files a Ticket produced. Should a person's pasted image open as a pane too?
9. Should math (`$…$`) be added to the renderer as well, as in the owner's reference?

## Screenshots

`screens/`, headless Chromium at 1440×900 (desktop) and 390×844 (phone), from `?at=30&pause=1` unless noted:

- `01-overview-desktop.png`: Main, T-101's session, its diff, T-108's terminal and `latency.png` (`&open=session/T-101,diff/T-101,term/T-108,image/bench-latency`).
- `02-main-self-answer-and-choice.png`: the Main chat with "Main answered for you" (T-108, T-105) around T-102's needs-you question with `Alt 1…3`.
- `03-executor-session.png`: T-101's session opened from its chip: the brief from Main, the run opened to tool cards, one bash card open with arguments and output.
- `04-diff-pane.png`: T-101's review card with the flagged criterion, and the diff pane opened from its link, with Close as done / Send back.
- `05-mermaid-pele.png`: Main's inline diagram, the file pane `lecture-09-summary.md`, and the Mermaid pane opened from Main's link.
- `06-terminal-image.png`: the node workspace at 09:14: T-108's terminal while the bench runs, `latency.png` and `fig-3-2.png` (`?at=14&ws=node&open=…`).
- `07-phone-main.png`, `07-phone-session.png`: the phone Main chat at a needs-you card, and T-102's session after a tap on its chip.
- `08-direct-intervention-warning.png`: T-101's session with the last-resort warning.
- `09-needs-you-workspace.png`: the needs-you workspace: open cards only.
