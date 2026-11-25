# Console prototype v6: decisions where you are, and a Ticket view

v6 is v5 with every decision moved out of the Main chat, plus a view that shows one Ticket only. It answers the owner's feedback on v5 (Discord thread "pivot ui", message 1575153951240626391):

> 일단 메인에 모든 선택지가 몰리게 될 경우에 … 세션 자체는 위아래로 계속 쌓일 수밖에 없잖아 아래에서부터. 그래서 위로 계속 메인 세션을 위로 올려다가 봐야 되고 그랬을 때 그것에 대한 파악이 힘들기 때문에. … 그 열린 어떤 페인에서도 데시보드처럼 선택지가 나타날 수 있어야 한다고 생각해 그래서 거기서 선택해야 되는 것이 있으면 내가 선택을 하는 형식으로 … 다만 뭔가 그런 뭐 호스트에 대한 어떤 로드 그런 거 보여주는 거는 좋은 거 같고 뭐가 뭐가 끝났는지 뭐가 작동 중인지 그런 것들을 보여주는 거는 또 좋은 거 같은 데

In English: with every choice in Main, the chat grows from the bottom, so the person has to scroll up to find what still needs an answer, which is hard to follow. Choices should show in any open pane, as on the dashboard, and be answered there. Host load, what finished and what is running were good. The brief adds a third point from the same conversation: clicking a Ticket (for example a running one on the Dashboard) should show only that Ticket, not just move the focus on the central board.

Served at the root of the prototype folder (`/` redirects to `v6/`); `/v5/`, `/v4/`, `/v3/`, `/v2/` and `/tile-board.html` stay as they were. ES modules, so it needs HTTP:

```
python3 -m http.server 8765 --directory .scratch/console/prototype
```

## What changed from v5, and why

| | v5 | v6 | Why |
| --- | --- | --- | --- |
| Where a decision is answered | Full cards in the Main chat (pinned list on top), on the Dashboard and on the Needs you board | One **decision card** component, drawn where you are: pinned between the bar and the transcript of the Ticket's session pane (not scrolled with it), on top of the Ticket view, in the Dashboard's Needs you column, as a pane on the Needs you board. If the session pane is not open, the card goes to the next pane of that Ticket in this order: review, diff, terminal, file, image. The Ticket's other panes on the same board get it as one line, with the answer buttons inline and a link to the full card. Answering in any place closes it in every other place | "Choices should show in any open pane, as on the dashboard" |
| Main chat | The full card, with Alt keys and the reply box | One line per decision: `● T-102 needs you: lecture 9 summary format · 09:04 · open →`; once answered `✓ T-102 lecture 9 summary format · you chose: One-page outline`. A click opens the Ticket view. On top of the sidebar, `Needs you (2)` lists the open ones as links. Main's own answers ("Main answered for you", with Reconsider) stay as full cards: they need no action | "The chat grows from the bottom; scrolling up to find what needs an answer is hard to follow" |
| After answering | The card turned grey in place | It collapses to one line, `✓ T-102 lecture 9 summary format · You chose: … · Undo ×`, in the pane and the Ticket view. **Undo** reopens the card everywhere and tells the Executor to hold. Only the Ticket's newest decision can be undone, and a question cannot be undone once its Ticket is done. Undoing *Close as done* removes the Stop block and puts the Ticket back in review. `×` hides the line | Brief: collapse to a one-line bar, with undo |
| Answer in words, Send back… | Moved you to the Main input | A box opens inside the card you clicked (the send-back reason is prefilled), Enter sends, Esc cancels | You answer where the card is |
| Clicking a Ticket | Opened its session on its host board and focused it | Opens the **Ticket view**: only that Ticket's panes, tiled automatically (session first, then review, diff, terminal, files and images it produced), its decision card on top, a header with `‹ Dashboard Esc`, its state, host, minutes and tokens. Every Ticket chip (in Main, in a pane breadcrumb, in a card), a Dashboard row or card, a notice, the header badge and the command entry's Tickets open it. Esc, the back button or the tab's `×` return to the previous board. The Main sidebar stays as it was, open or closed | "Clicking a Ticket should show only that Ticket" |
| Header | `◂ Main ● needs you 2` when the sidebar was closed | A `● needs you 2` badge that is always there; a click opens the next open decision's Ticket view (`` ` n`` does the same). A temporary `T-101 ×` tab with its minimap while a Ticket view is open | The badge is one of the brief's ways into the Ticket view |
| Alt+1…9 | The sidebar's oldest open card, everywhere | The decision of the Ticket in view (in the Ticket view, or the focused pane's Ticket), else the oldest open one. Only that card shows the Alt keys | The card is no longer in one fixed place |
| Review and diff pane footers | Close as done / Send back buttons | A plain line ("the decision is pinned above"); the card in the pane holds the buttons | One place per board for each decision |

Kept from v5: the header (boards with minimaps, host dots, command entry), the global footer, the Dashboard (needs you, running, hosts, done today, cost), pane anatomy, session kind bands, the timeline, form windows, floating panes, the Needs you board, phone tabs.

## Ticket view: a mode, drawn as a temporary tab

The Ticket view is a **mode**, not a board you keep. It is built from what the Ticket has each time it opens; panes the Ticket gains while it is open (a diff after an edit, an image) join it; a pane you close stays closed until you leave. There is at most one, and leaving it removes it.

It is still drawn as one tab (`T-101 ×`, outlined in the session colour, with a minimap) after the boards, because without a tab the header no longer says where you are, and the person would not see how to get back. Why not a real board tab: boards are layouts you arrange and come back to; a Ticket view per click would leave a tab per Ticket you looked at (ten a day), and its layout would be stale as soon as the Ticket produced a new pane. If a person wants to keep a Ticket's layout, open it, then `+` → "This board's panes" makes a real board from it.

## Phone

`Main` first, with `Needs you (2)` links on top and one-line notices in the chat. Tapping a Ticket (a link, a notice, a chip, a Dashboard row) opens its Ticket view: the header and the decision card on top, then one pane with pills for the others, `‹ Back` returns to where you came from. A temporary `T-102 ×` tab joins the phone tabs while it is open.

## Try it

- `?at=30&pause=1` opens central at 09:30 with T-102's question and T-101's review pinned in their sessions. `&tv=T-101` opens T-101's Ticket view from there; `&board=dash` starts on the Dashboard; `&view=phone` frames the phone.
- Keys added or changed: `Esc` leaves the Ticket view; `` ` n`` opens the next Ticket that needs you in its view; `Alt+1…9` answers the decision in view; `Alt+D` opens that review's diff. The rest are v5's (`` ` ?`` lists them).
- URL parameters: v5's (`at`, `pause`, `speed`, `board`, `open`, `focus`, `side=0`, `sidew`, `filter`, `toc`, `float`, `win`, `view=phone`) plus `tv` (a Ticket id).

## Checks run

`/tmp/v6shots.mjs` (Playwright with the cached Chromium headless shell, not committed) took the screenshots below and asserted, 41 of 41 passing with no page errors, on the served URL `http://100.79.254.2:8765/v6/`:

- central at 09:30: T-101's and T-102's sessions each pin the full card above their transcript, inside the pane; T-101's diff shows the one-line bar with both answers; T-105 (answered by Main) has none; Alt keys only on the focused Ticket's card;
- Main: no open card and no option buttons; two open one-line notices; the two "Main answered for you" cards stay; `Needs you (2)` links; the header badge says 2;
- Send back… on the diff's one-line bar opens a focused, prefilled box inside the session's card; Enter sends it back, the card collapses with Undo, the diff's bar leaves, Main's notice settles;
- Dashboard keeps Needs you, Running, Hosts, Done today; a Running row opens T-101's Ticket view with exactly its five panes (session, review, diff, terminal, notes), the card on top and no copy inside the panes, a `T-101` tab, the sidebar still open, Back naming Dashboard; `` ` s`` closes the sidebar; Esc returns to the Dashboard and the tab goes;
- `tv=T-102`: Alt+2 answers T-102 (the Ticket in view), not T-101 (the oldest); the card collapses; Main's notice and the badge follow; Undo reopens it and Main says so; Answer in words inside the card; Esc back to central, whose T-102 pane shows the settled line; the header badge opens T-101; Alt+1 closes it as done; Undo removes the Stop and puts it back in review; a notice in Main opens a Ticket view;
- the Needs you board still tiles two card panes;
- phone (390×844): Main with `Needs you (2)` links and no card UI; tapping T-102 opens its view with the card on top, one pane and pills; Back returns to Main;
- a 6 s live run at 4× starts the Tickets; WebKit draws the Ticket view.

Not checked: a physical phone, Firefox, a Korean keyboard layout (the leader is the backquote key).

## Simulated vs real

Everything is simulated; nothing reaches Pivot. New in v6:

| Simulated here | What it stands for in Pivot | Exists today? |
| --- | --- | --- |
| A decision answered in a pane | The same answer Main would pass to the Executor (`reply in thread` → Main → Executor) | The answer path yes; answering outside the chat no |
| Undo | Main telling the Executor to hold, and the Ticket going back to waiting | No: an answer cannot be taken back today |
| Ticket view | A console route for one Ticket (its transcript, diff, terminal, files) | Per-Ticket transcript yes; the rest no |

## Open questions

1. With the card in the Ticket's panes, the Dashboard and the Needs you board, is the Needs you board still needed? The header badge plus the Ticket view may cover it.
2. In the Ticket view the decision card sits above the panes, so a review's criteria table appears twice (in the card and in the review pane). Should the review pane leave the Ticket view while a review is open, or the card show only the verdict summary?
3. Undo is allowed until the Ticket's next decision (and never after a question's Ticket finished). Should it have a time limit instead, as Gmail's undo send does?
4. The settled one-line bar stays until `×`. Should it go by itself after some minutes, or when the Ticket's next block arrives?
5. The Ticket view leaves when you switch boards. Should the tab stay until closed, so switching to central and back keeps it?
6. A Ticket chip now always opens the Ticket view. Should a chip inside a Ticket's own pane (its breadcrumb) do something else, such as nothing, since you are already looking at it?
