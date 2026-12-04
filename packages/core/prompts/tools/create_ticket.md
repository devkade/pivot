Hand a piece of work to an Executor Session. Pass the triggerRef of the message that asked for it and a self-contained brief. Repeating the call for the same triggerRef never creates a second ticket.

Creating a ticket posts nothing. Follow the result's next step to announce a new ticket in the same turn. Do not announce an existing ticket again.

`title` names the ticket's thread, which is what the person reads: write it in the language the person wrote in, in their own words and short enough to read at a glance. `slug` is the same name in English, two keywords such as `login bug`, and it is what the ticket's id shows: translate the title into it when the person did not write English, and leave it out when the title is already English. A ticket with no English title and no slug shows only its id.

When the work is in a git repository, pass `workspace.path`: the repository's absolute path, taken from evidence in the request. If the request could mean more than one repository, ask the person one question first. Never reuse the last ticket's repository by default. The ticket then gets its own worktree on a new branch and its Executor starts there, so leave `branch` and `base` out unless the person names them.
