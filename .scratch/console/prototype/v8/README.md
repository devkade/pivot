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
