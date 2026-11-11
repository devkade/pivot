# Pick which Pivot a command talks to, and fail with the next step

Status: needs-triage
Type: task
Blocked by: 01

## What

Every command that needs a Pivot resolves it the same way: an explicit flag, then an environment variable, then the single default home. The home is `PIVOT_HOME` (ADR 0012: one home moves a whole instance, so prod, dev and lab never share state). When the target cannot be reached, the message says what to do.

## Why

ADR 0012 makes `PIVOT_HOME` the only thing that separates prod, dev and lab. A CLI that guesses wrong would read or write prod from a lab shell. Pots resolves with `--bot`, then `$POTS_BOT`, then "the only bot", and its errors name the fix ("the bot is not running; start it with pots service install or pots start").

## Acceptance

- One resolver used by all subcommands; `pivot status` prints which home it used on its first line.
- With `PIVOT_HOME` set, no command touches `~/.pivot`. Test with a temp home and a recorded file listing of the real one, as `verify-environments` does.
- Socket not reachable: message names the home, whether a host process is running there, and the command that starts it.
- A missing capability or extension is shown as a state, not an exception (ADR 0011).
