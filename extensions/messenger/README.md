# @pivot/extension-messenger (deprecated)

The Discord messenger for Pivot: it reads a watched channel and its threads as Triggers and sends Pivot's answers back.

**Deprecated.** Pivot is used through its console, the page the host serves. This package still loads and works for a
deployment whose settings file has an entry for it (by convention `extensions.discord`), and it gets no new features.
Such a deployment logs one `is deprecated` line at every start, and `check-config` prints the same text on a `WARN`
line.

To run console-only, remove the entry from the settings file, together with any Watchdog entry whose `notify` names
it. The change applies through a new process (the supervisor swaps it by itself). Threads that came in through
Discord stay in the state; Pivot can no longer post into them.
