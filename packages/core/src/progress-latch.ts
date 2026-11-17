// P7's progress latch, not the newest Report's time: every accepted progress moves it forward and never back, so a
// repeated progress changes nothing and a stall judge reads "when the Executor last said something new".
export function recordProgress(state: { readonly lastProgressAt?: number }, at: number): number {
  return Math.max(state.lastProgressAt ?? 0, at);
}
