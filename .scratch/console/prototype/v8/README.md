# Console prototype v8: maximize and minimize

v8 is v7 with one change: every pane, and the Main sidebar, can be maximized and minimized. It answers the owner's request on v7 (Discord thread "pivot ui", message 1575164504986222775):

> 그리고 최대화 최소화도 넣어줘

In English: and add maximize and minimize too.

Served at the root of the prototype folder (`/` redirects to `v8/`); `/v7/`, `/v6/`, `/v5/`, `/v4/`, `/v3/`, `/v2/` and `/tile-board.html` stay as they were. ES modules, so it needs HTTP:

```
python3 -m http.server 8765 --directory .scratch/console/prototype
```

## What changed from v7

| | v7 | v8 |
| --- | --- | --- |
| Pane header buttons | close · float · menu | close · **minimize** (yellow) · **maximize** (green) · float · menu, in the DreamCoder window-button style; hovering shows `×` `–` `+` |
| Maximize a pane | ` f "fullscreen" from the pane menu or the key, with no mark in the header | The green button, ` f, or the pane menu. The pane fills the board area; the Main sidebar stays. The header shows a `maximized Esc` tag and the button stays lit; the global footer starts with `▣ pane maximized` and its hints become `Esc restore`, `` ` f restore``. The green button again, ` f, Esc or a click on the tag restores the tiling exactly as it was |
| Minimize a pane | none | The yellow button, ` z, or the pane menu. The pane leaves the tiling and becomes a chip in a strip under the board, above the global footer; the rest re-tile. Chips keep the order the panes left, with the pane type's colour band. A chip of a Ticket that waits for you (an open question or review) carries the pulsing needs-you dot. A click on a chip puts the pane back in its place in the tiling and focuses it (a session with an open question scrolls to it); `` ` ⇧Z `` brings back the last one. Opening a minimized pane from a link or a key also restores it. The footer counts `· n minimized`; the board tab's minimap shows only the tiled panes |
| The Main sidebar | `▸` in its header hides it | Its header gets minimize and maximize. Minimize is the existing collapse (` s, or ` z while Main has focus). Maximize (green button, or ` f while Main has focus) makes Main fill the window; the boards are hidden, the header shows `maximized Esc`, the footer `▣ Main maximized`. Esc, the green button again, or going to any board, pane or Ticket view restores it |
| Esc | closes help, the timeline, a reply box, then leaves the Ticket view | Same order, but a maximized Main or pane is restored before the Ticket view is left |
| Phone | one pane at a time | Unchanged: no window buttons, no strip |

Minimized panes belong to the board they were minimized on: a session minimized on central still shows in that Ticket's view. Maximize is per board in view and ends when you switch board, as v7's fullscreen did.

## Fixed: a Ticket that has no decision yet opens its Ticket view

The owner found (Discord pivot ui, message 1575165150502326303) that a click on a Running row of the Dashboard showed the Ticket's tab but an empty board. In v6 and v7 the Ticket view's header threw for a Ticket with no question or review yet (`renderTv` read `S.cardReply.mode` when both the open reply and the decision were absent), so the render stopped before any pane was drawn and the footer still said Dashboard. v8 guards it; v6 and v7 are left as they were and still have the bug.

A Ticket Main has announced but whose Executor has not started (T-102 at 09:01, a chip in Main's table) now opens its view too: the header says `queued`, the board says when its Executor starts, and its session pane joins the view the moment it starts. Before, that click did nothing.

## Fixed: three display faults the lead hit with the clock running (WebKit, 1440×900)

- **The first Esc did not restore a maximized pane.** Esc first left a focused field, and a focused checkbox (the diff's `viewed`) or Main's message box counted as one, so the first Esc only blurred it. Now only text entry counts as typing, and with a pane or Main maximized one Esc restores it (leaving the field too). Reproduced before the fix: Main's box focused, Esc, the pane stayed maximized.
- **The narrow diff pane drew its file header past its edge** (`viewed` on a white patch, headers overlapping). The file path did not shrink, so the header overflowed the pane and the body scrolled sideways: measured in WebKit on T-101's view at 09:13 (diff pane 246 px wide), `viewed` ended 86 px past the pane's edge and the body was 364 px wide in 244; after the fix it ends 13 px inside and the body does not scroll sideways. A click on a file name in the bar used `scrollIntoView`, which also scrolls the overflow-hidden pane around the body. Now the path ellipsizes (full path on hover), the diff body never scrolls sideways, and jumping to a file or to an event scrolls only the pane's body. Panes also contain their own painting (`contain: paint`), so nothing a pane draws can land outside it.
- **Minimize from the pane menu did nothing.** With the clock running, the pane menu was rebuilt on every frame, so the item under the pointer was replaced before the click landed and the board only redrew. The menu is now rebuilt only when it or its items change. The yellow header button worked; both are now checked inside the Ticket view.

The sidebar showing only `T-102 needs you` (no header, no composer) did not reproduce: in WebKit and Chromium, after maximize and Esc in every order above, the Main header and composer are drawn (checked on the screenshot's pixels, not only the DOM). The `contain: paint` on panes, which include Main, is the one change aimed at it; if it shows again, the steps that led to it are needed.

Everything else is v7.

## Keys

| Key | Does |
| --- | --- |
| ` f | maximize the focused pane (or Main, when it has focus); again to restore |
| ` z | minimize the focused pane to the strip; on Main, hide the sidebar |
| ` ⇧Z | restore the last minimized pane |
| Esc | restore a maximized pane or Main |

All are behind the backquote leader, so none collides with a browser shortcut. The help sheet (`` ` ?``) and the footer hints list them.

## Try it

- `?at=30&pause=1&open=diff/T-101` opens central at 09:30 with four panes; use the buttons or the keys.
- `&max=session/T-102` starts with T-102's session maximized; `&min=session/T-102,diff/T-101` starts with those two minimized; `&sidemax=1` starts with Main maximized.

## Screenshots

| File | Shows |
| --- | --- |
| `screens/01-header-buttons.png` | central at 09:30, four panes, the window buttons on every header and on Main (hovered on T-102) |
| `screens/01b-header-buttons-closeup.png` | T-102's header: close, minimize, maximize, float, menu |
| `screens/02-maximized-pane.png` | T-102's session maximized: the board area only, Main beside it, `maximized Esc` in the header, `▣ pane maximized` and `Esc restore` in the footer |
| `screens/03-minimized-chips.png` | T-102's session and T-101's diff minimized: two chips in the strip, both with the needs-you dot (T-102's question, T-101's review); T-101 and T-105 re-tiled |
| `screens/04-restored-layout.png` | both restored, the layout identical to before |
| `screens/05-main-maximized.png` | Main maximized: it fills the window, the boards hidden |
| `screens/06-tv-from-running-0903-webkit.png` | WebKit, 09:03: Dashboard → Running → T-101 opens its view with its session and notes (the reported bug) |
| `screens/07-tv-queued-ticket-0901.png` | 09:01: T-102's chip in Main before its Executor starts, the queued view |
| `screens/08-tv-from-running-0905.png` | 09:05: Running → T-101 |
| `screens/09-tv-from-done-today-0930.png` | 09:30: Done today → T-108 |
| `screens/10-tv-from-needs-you-card-0930.png` | 09:30: a Needs you card's title → T-102 |
| `screens/11-tv-from-header-badge-0930.png` | 09:30: the header's `needs you` badge → T-102 |
| `screens/12-tv-from-main-chip-0930.png` | 09:30: a Ticket chip in Main's chat → T-101 |
| `screens/13-tv-from-pane-crumb-0930.png` | 09:30: the Ticket chip in a pane's breadcrumb on central → T-101 |
| `screens/14-webkit-maximized-in-ticket-view.png` | WebKit, clock running: T-101's session maximized in its Ticket view with the diff's checkbox focused, Main drawn |
| `screens/15-webkit-esc-restored-main-drawn.png` | the same after one Esc: the view's panes back, Main drawn |
| `screens/16-webkit-diff-pane-narrow.png` | the diff pane after a jump and a `viewed` tick: headers inside the pane |
| `screens/17-webkit-ticket-view-minimized-chips.png` | the Ticket view with the diff (header button) and the terminal (pane menu) minimized to chips |

## Checks run

`/tmp/v8shots.mjs` (Playwright with the cached Chromium headless shell, not committed) took the screenshots and asserted, 29 of 29 passing with no page errors, on the served URL `http://100.79.254.2:8765/v8/`:

- every pane header has close, minimize, maximize, float, menu in that order; Main's header has minimize and maximize; the footer hints name ` f and ` z;
- maximize: the pane alone fills `#ws`, Main stays, the tag and the lit button show, the footer reads `▣ pane maximized` and `Esc restore`; Esc restores every pane's rectangle exactly; ` f maximizes and restores the same way;
- minimize by button and by ` z: the two panes leave, the other two fill the board, the strip shows two chips in order, both with the needs-you dot, the footer counts 2, the tab minimap draws two panes;
- a chip click restores its pane with focus; `` ` ⇧Z `` restores the other; the rectangles equal the original and the strip hides;
- Main maximized fills the window with the board hidden, tag and footer shown; Esc restores; Main minimize collapses the sidebar; ` f on a focused Main maximizes it; clicking a board tab restores it;
- the help sheet lists ` f, ` z, ` ⇧Z and Esc;
- a pane minimized on central still shows in its Ticket view;
- phone (390×844): no window buttons, no strip;
- WebKit draws a maximized pane with its tag and a chip in the strip.

`/tmp/v8tv.mjs` (same setup, not committed) clicks every Ticket entry point from a fresh page at 09:00, 09:01, 09:03, 09:05 and 09:30, in Chromium and WebKit, and asserts the Ticket view of that Ticket opened: the temporary tab, the view header, the footer naming the Ticket, and its session pane (for a queued Ticket: the queued header and note, then the session pane once the clock passes its start). Paths: Dashboard Running row title, Running row chip, Done today row, Needs you card title, the card's `open T-…` link, the header `needs you` badge, Main's `Needs you (n)` pins, every Ticket chip in Main's chat, Main's needs-you notices, and the breadcrumb chip of every pane on central. 132 of 132 clicks passed with no page errors. At 09:00 nothing is clickable (the first Ticket starts at 09:01), and paths whose list is empty at a time are reported as such, not counted. The Dashboard's Hosts cards have no Ticket list (only counts; a click opens the host's board), so there is no Hosts path.

`/tmp/v8fix.mjs` (same setup, not committed) replays the lead's run with the clock playing from 09:05, in WebKit and Chromium at 1440×900: Dashboard → Running → T-101; maximize its session three times (plain, with Main's box focused, with the diff's `viewed` checkbox focused) and assert one Esc restores the view's panes, with Main's header and composer drawn on the screenshot before and after; the diff's file headers and `viewed` inside the pane and no sideways scroll, also after a jump to a file and a `viewed` tick; the pane menu's Minimize item still attached 600 ms after it opens; diff minimized by its button and terminal by the pane menu inside the Ticket view, two chips, central's board untouched, a chip restores the diff. 34 of 34 passed, no page errors. After these fixes `/tmp/v8shots.mjs` still passes 29 of 29 and `/tmp/v8tv.mjs` 132 of 132.
