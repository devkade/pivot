// Main’s reminder after text went undelivered or the loop stop intervened.
import { defineReplyPolicy, type ReplyPolicy } from "@pivot/extension-api";

/** Suggest one reminder only when a new answer is owed. */
export const suggestReply: ReplyPolicy = ({ ending, unanswered }) => {
  if (unanswered === 0) return undefined;
  return ending === "loop"
    ? "Your last run repeated the same tool calls and ended without answering anyone in the threads below. Send your answer with the reply tool now. If no answer is needed, end your turn with no text."
    : "Your last message was not delivered: text you write in this conversation reaches no one. Send your answer with the reply tool now. If no answer is needed, end your turn with no text.";
};

/** Main only, with no tools or state. */
export const pivotExtension = defineReplyPolicy(suggestReply);
