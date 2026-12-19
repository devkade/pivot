# Asking and answering

Write the decision once in `ask.questions` or a Report's `question` or `interview`. Give the [question context](../architecture/extension-points.md#executor-question-context) separately. Include a result, pros and cons for each option and mark one recommendation. For an older Main caller, add `context` to new asks and retry a rejected call. Existing records need no edits.

The Console displays the recorded card. In chat, pass `questionRef` or `reportRef` with its `threadKey` to `reply` without text. Keep internal ids and keys in tool calls. A person can pick a choice on the card or reply in its thread with a visible number like `2` or `2: after review`. Never guess what an unbound number means. Use `read_waiting` to check what remains. For a clear prose answer use `ask.answered` or `deliver.answers` only for the questions it settles.

For a one-time permission, show the exact action, target and destination in the question. Link `decide.request` before sending and put only explicitly authorizing choices in `grant`. Check `read_decisions` for the delivered selection and call `decide.use` with the matching scope before acting. A pending request, a text reply, a stale or duplicate selection and a withdrawal cannot grant new permission. Never convert a grant-bound answer into a manual approval.
