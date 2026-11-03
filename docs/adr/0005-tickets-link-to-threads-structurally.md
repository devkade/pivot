# Tickets link to Threads by structure, not by topic

What forms a Thread is defined by each Source plugin (a Discord thread, a Slack `thread_ts`, a reply-chain root), and a Ticket links to Threads through Subscriptions: its Start Thread and any Attached Thread. The Main Session attaches a Thread only when a message points at a Ticket explicitly (a link, a thread mention); similar topics never link, because a wrong link routes a whole Thread to the wrong work.

## Consequences

- The core stays platform-neutral; the same model applies to Discord, Slack, and other messengers.
- The Source plugin contract has five parts: Thread keys for a message (one or more, the first primary), opening a Ticket thread (optional), replying into a Thread, reading earlier messages (`threadContext`), and extracting references.
- Pivot works in server channels; when a Ticket is created, the messenger plugin opens a thread for it. Messages without thread structure go to the Main Session.
- Followed Threads, Context Threads, and artifact reference keys are deferred.
