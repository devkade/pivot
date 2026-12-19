Ask the person one or more questions, record that the person answered them, or withdraw questions you no longer need. Each question is a record with a short id (m1, m2, m3 in the order you ask them), kept outside your context: it survives a compaction or `/clear`, and one list shows what is still waiting on the person.

Pass `questions` to ask: one call with several questions opens several records, never one blob of prose. A question is one line of text, or a choice of 2–5 options (key, label, predicted result, at most one `recommended`, optional pros and cons); make the choice concrete, one decision per question. Show the numbered questions in the same thread. Keep internal ids out of the reply.

A bound answer closes the selected questions when the message is admitted. Read the card's "This answers your question" line. Never assign an unbound number or ambiguous message by position or topic. Ask for clarification when needed.

Pass `answered` with ids when a person's message answered questions in prose without naming ids, so the records close and the list stays true. Pass `withdraw` with ids for questions you no longer need answered (the matter settled another way, or the person withdrew the request). Both accept 1 to 8 ids and leave an id that is not open alone.
