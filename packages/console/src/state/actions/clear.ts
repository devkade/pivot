// /clear: Main starts its context over, instead of compaction summaries of summaries piling up. The request goes to
// POST /api/clear and nothing is sent to anyone; the page says whether the reset landed or waits for Main's next step, and
// the divider the core writes shows up in the transcript once it is placed (the page keeps every earlier row).

import type { View } from "../types.ts";
import { announce } from "./connection.ts";
import { type Context, message, setError } from "./context.ts";

// Main is the only session a person can start over (the command's `onlyIn` keeps it to Main's view): a Ticket's Executor
// conversation ends with its period, so there is nothing there to clear.
export async function clearSession(ctx: Context, view: View): Promise<void> {
  try {
    const answer = await ctx.client.post<{ result: "cleared" | "queued" }>("/api/clear", { requestId: ctx.randomId() });
    announce(ctx, answer.result === "cleared" ? "세션을 초기화했습니다" : "Main이 작업 중이라 다음 단계에서 세션을 초기화합니다");
  } catch (error) {
    setError(ctx, view, `세션을 초기화하지 못했습니다: ${message(error)}`);
  }
}
