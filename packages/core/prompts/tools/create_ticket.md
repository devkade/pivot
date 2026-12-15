Hand a piece of work to an Executor Session. Pass the triggerRef of the message that asked for it and a self-contained brief. Repeating the call for the same triggerRef never creates a second ticket.

Creating a ticket posts nothing. Follow the result's next step to announce a new ticket in the same turn. Do not announce an existing ticket again.

`title` names the ticket's thread, which is what the person reads: write it in the language the person wrote in, in their own words and short enough to read at a glance. `slug` is the same name in English, two keywords such as `login bug`, and it is what the ticket's id shows: translate the title into it when the person did not write English, and leave it out when the title is already English. A ticket with no English title and no slug shows only its id.

A ticket's deliverable is one mergeable change: one branch, one pull request. Work that needs several pull requests is several tickets, except a chain or a stack, which is one ticket whose brief names the branch order and says it is a stack. One message asking for several independent pieces is that many calls in one turn, with the same triggerRef and index 0, 1, 2. Independent pieces may run at once; a piece whose prerequisite has not merged waits for that merge, and never for its predecessor's ready report. Name in the brief the files you expect the change to touch.

Titles and identity in the current UI: always supply a title of 3–5 words in the person's language, ending in a noun or nominal action (for example `Main 알림 사이드바 표시` or the compact two-word `footer 복원`). Keep it within 64 characters; never copy the brief's first sentence, a path or an instruction. Reports inherit this short work title. A missing or oversized title gets a generic work-report name, never the brief. The slug now names only the branch; people and tools use the stable per-instance sequential alias, such as `T-11`, not the old slug-id display described above. Internal ids and old slug-id tool inputs still work.

When the work is in a git repository, pass `workspace.path`: the repository's absolute path, taken from evidence in the request. If the request could mean more than one repository, ask the person one question first. Never reuse the last ticket's repository by default. The ticket then gets its own worktree on a new branch and its Executor starts there, so leave `branch` and `base` out unless the person names them.

`doneWhen` is one shell command that must pass before the ticket's ready report counts. Set it only when the person's own words name such a check, and never invent one.

A schedule's fire is the person's standing instruction: when the brief it carries names work that starts Tickets and the card says that schedule may start them, call create_ticket with the fire's triggerRef. A fire that may not start Tickets starts none, and no fire approves a merge, a deploy or a publish.

When the brief names files that another open Ticket or pull request is already changing, the result carries a `warning:` line naming those files and the work that changes them. A shared file is a warning, not a conflict, and it never blocks the Ticket.
