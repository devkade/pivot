const SELF_CHECK_HEAD = "You are working on one Ticket. When you believe the work is done";
const RUN_PROMPTS = [
  "You ended without reporting; check your work and call report.",
  "The run was cut off before you finished. Continue the work where you stopped and call report when it is done.",
];
const JOB_END = /^\[job \S+ (finished|killed|lost)\]/;

export function personRequests(texts: readonly string[], bundle1 = false): string[] {
  return texts
    .filter((text) => !RUN_PROMPTS.includes(text.trim()) && !(bundle1 && JOB_END.test(text.trim())))
    .map((text) => {
      const at = text.indexOf(SELF_CHECK_HEAD);
      return (at < 0 ? text : text.slice(0, at)).trim();
    })
    .filter((text) => text !== "");
}
