# Console requirements

The owner's requirements for the Pivot console, collected from the prototype rounds v1 to v8 (Discord pivot ui thread). Each line names the round where it first appeared. Any layout variant must keep all of them.

## Direction

- R1. Design the phone layout together with the desktop one, not afterwards. DreamCoder's tiling is the cleaner reference. (v1)
- R2. Calm, not cluttered: showing everything at once is tiring. (v3, v4)
- R3. Prototype the behaviour as well as the look: a simulated clock shows work flowing through the console. (v2)

## Windows and layout

- R4. One window holds panes of many kinds: terminal, chat, session, image, rendered markdown, Mermaid (rendered with Pele), diff. (v4)
- R5. Tiling rules from Omarchy (Hyprland): automatic split, keyboard control, animation. A new pane splits to the right or bottom; the existing pane keeps its place. (v2, v3)
- R6. Boards per host (central, node) and a Needs you board. (v2)
- R7. No folding of tiles. (v4)
- R8. Every pane can be maximized and minimized. (v8)

## Conversation and Main

- R9. One global Main conversation. Per-Ticket conversations belong to the Executors. (v4)
- R10. What Main answered on the person's behalf shows in the Main conversation. (v4)
- R11. A person can talk to an Executor directly, as a last resort; its screen then shows. (v4)
- R12. Executor conversation history is viewable. (v4)
- R13. Chat is rendered, not raw text, reusing Pivot's renderer. (v4)

## Decisions (questions and reviews)

- R14. The judgment surface is separate from the Executor session. (v3)
- R15. A review shows each criterion with its verdict and evidence side by side, flags a verdict its evidence contradicts, and closes with done or send back, with undo. (v2)
- R16. Choices are not funnelled into the Main chat: a chat grows downward and the person has to scroll up to find what still needs an answer. (v6)
- R17. A question is a block inside the session transcript at its point in time. The Needs you board and the Dashboard show it as a card. Answering in one place closes it everywhere. (v7)

## Dashboard and Ticket

- R18. The Dashboard keeps host load, what finished and what is running. (v6)
- R19. Clicking a Ticket opens a view of that Ticket alone; the Main sidebar stays as it was. (v6)

## Open

- Not checked on a real phone or in Firefox.
- Where the input for talking to an Executor directly lives (now hidden inside the session pane).
- What the custom board "+" is for.
