## fault
The Executor Session of this ticket was cut off by too many restarts and will not run again. Tell the person the work did not finish.

## handover-action
the only action here is stop_ticket: create_ticket and deliver refuse this Trigger while it is owned

## retry-failed-head
Your last attempt on this ticket ended with a report of failure.

## retry-failed-tail
Find the cause, fix it, check your work yourself and report again.

## retry-fault
Your earlier session on this ticket was cut off by too many restarts. Continue the work from where it stands, check it yourself and report again.

## brief-again-head
Your context was compacted and no longer holds this ticket's first brief. It read:

## brief-again-tail
This assignment:

## retry-switch-head
Another Executor worked on this ticket before you and could not finish it. Do the work from the start, check it yourself and report.

## executors-choice
executors (pass an id as the executor of create_ticket only when the person names one or the work clearly fits it; otherwise omit it)

## open-questions
Open questions still waiting for an answer

## question-answered
This answers your question

## question-ambiguous
this message names no question id and more than one of your questions is open: never map its parts by position or by topic. Ask the person which question each part answers, or, when their words plainly answer one, close that one with ask's answered

## question-open
your questions waiting on the person (an answer that names an id closes that question; withdraw one you no longer need with ask)

## resume-continue
Continue it with what the person wrote, check it yourself, and report again.

## resume-continue-main
Continue it with what Main sent, check it yourself, and report again.

## main-note-head
Main wrote this to this ticket, not the person

## main-note-rule
This is Main's own message, not the person's words: context or a follow-up Main already holds for this ticket's goal. Where it conflicts with what the person asked for, the person's words win. If it asks for something outside this ticket's goal, or what it means is unclear, ask with progress and a question before acting on it.

## main-context
Main's reading of this message (Main's interpretation, not the person's words)

## points-at
The message it points back at, quoted from its record

## context-rule
The person's words above are the request; Main's reading only helps you find what they point at. Where the two conflict, the person's words win. If they disagree, or what the message refers to is still unclear, ask with progress and a question before you act on it.

## plain-answer
answer in plain text in this conversation

## reply-channel
call the reply tool; text you write here is not delivered

## loop-steer
You have sent the same tool calls with the same arguments for the number of rounds below, with no new input in between. A report, a job's result or a person's message reaches you only after this run ends, so repeating a call to wait for one holds it back. If you owe someone an answer, send it now with the reply tool; otherwise stop calling these tools. If you send the same calls for as many rounds again, Pivot ends this run.

## loop-steer-executor
You have sent the same tool calls with the same arguments for the number of rounds below, with no new input in between. A background job's result and an answer to a Report reach you only after this run ends, so repeating a call to wait for one holds it back. If you are waiting for something, end this run: what you wait for starts the next one. If the work is done, call report now. If you send the same calls for as many rounds again, Pivot ends this run.

## instructions-updated
Your instructions were just replaced. The new instance context quoted below holds from now on, even where your earlier replies in this conversation followed the old instructions.

## workspace
Work and commit on this branch here, and never switch branches in the repository's own checkout. The repository's AGENTS.md files, when it has any, are quoted at the end of these instructions.

## workspace-failed
Do not work in the repository's own checkout instead: report blocked with this reason so the person can fix it. The next message to this ticket after the fix makes the worktree and moves you into it.

## work-dir
Put every file this Ticket creates in this directory, under a relative path. An absolute path or one that reaches outside it is wrong even where nothing refuses it. This holds for files the Ticket makes for itself; a file the work names elsewhere, such as one in a repository, a worktree or a config, is read and changed where it is. Report attachments (screenshots, recordings and evidence files not committed) belong in your Ticket's directory: the directory named above when it differs from your work directory, otherwise this work directory. A Report file picture path is relative to the Ticket's directory, and a missing file, an absolute path or a path that leaves it is refused.
