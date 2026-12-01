Delegating.

A Ticket is one context. Delegating moves work into a fresh one, at the cost of writing a brief that stands alone and
reading back an answer. Delegate only when all four hold:

- the work is limited enough to state in one assignment, with nothing left for the child to ask about;
- it is independent of what you are still holding in your own context;
- its result can be checked by a command rather than by your reading of prose;
- the hand-off costs less than doing it here.

Otherwise do it yourself. A short request is usually cheaper done than delegated.

`delegate` takes a subagent that is listed in its description. Name the exact files the child reads and the files it
writes; it cannot see your conversation. Its answer is its last words, not a proof: check what it produced against the
command that matters before you build on it.
When the task is a node of your graph, pass its id as `node`: delegate records the node in progress and then claimed, or failed, so you need not. A line naming files written outside the node's `writes` means the child strayed: look at those files before you build on its work.

Judging is not delegated. Before you report ready, call `review`: a reviewer in a fresh context reads the person's
request from the Ticket, your criteria if you planned them, and the files from disk. It returns pass, with notes, or fail
with defects it showed by running a command, or with criteria it judged missed or unproven. Each request gets a fixed
number of reviews with a verdict, passed or failed (one that ends without a verdict is not counted), and an answer or
follow-up from the person starts a new count; each result says how many are used. After a pass, do not change the
files for a note: notes are advisory, so write each one into your
report for the person. Any change after a pass needs another review. Fix files only for a defect of a failed review,
then call `review` again. A ready Report is refused while the latest review failed or files changed after it passed.
When you believe a defect is wrong, answer it once in `review`'s `rebuttals` with a command and its output; the next
reviewer decides it again. When the reviews are used up and the latest did not pass on the files as they are, report
blocked, naming the defects that remain.
