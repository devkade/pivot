# Console: watch Main and the Executors, and talk to either, from a browser

Status: resolved

## Why

Pivot posted only results in Discord. What the Main Session decided and what each Executor Session ran (tool calls, results, Reports) was invisible.

## What exists

`packages/console` (`npm run console`, `npm run console:dev`): a separate process that reaches Pivot only through the operator socket (`chat.history`, `chat.follow`, `chat.say`, `chat.deliver`, `agent.settings`, `agent.configure`, `agent.catalogue`, `tickets.*`, `health.read`) and serves a no-build web page on 127.0.0.1 behind a loopback Host check and an Origin check on each of its three writes (`POST /api/say`, `POST /api/deliver`, `POST /api/agent`; no token). `check:deps` B3 keeps it off Durable, the core and `node:sqlite`. A Ticket view's composer defaults to `POST /api/deliver`, straight into that Ticket's Executor; a target chip switches it to Main, `POST /api/say`, prefixed `[re: ticket <id>]` as before, and Main decides whether to deliver it. A toolbar above the composer reads and sets the shown conversation's model and thinking level (`GET /api/agents`, `POST /api/agent`).

## Proof

`verify-pivot` run `~/.pivot-dev/verify/20261110-152448/evidence`: a Discord request, its Ticket's Executor transcript live in the browser, a web question answered by Main, a web follow-up from the Discord Ticket's view delivered by Main (`pivot.deliver result: resumed`, `work/d855a81edaf25dcd/bye2.txt`), and a SIGKILL plus restart of the host under an open page that recovered with no reload (`console-*.png`). That run predates the composer's target chip and the model toolbar: `issues/05` says which unit and socket tests stand behind them and that the matching journey is still to run.

## Issues

See `issues/`.
